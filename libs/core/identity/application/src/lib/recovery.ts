import type { Messenger } from '@hk/core/comms/application';
import type { Channel } from '@hk/core/comms/domain';
import {
  IDENTITY_ERRORS,
  judgeRecovery,
  judgeRecoveryStart,
  parseIdentifier,
  recoveryRepeatSince,
  recoveryTimes,
  type Identifier,
  type RecoveryCanceller,
  type RecoveryRequest,
  type User,
} from '@hk/core/identity/domain';
import type { Clock } from '@hk/platform/universal';
import {
  createOtpFlow,
  expiredCode,
  identityFailure as fail,
  type CodeSent,
} from './otp-flow';
import type {
  AccountAudit,
  AuthenticatorRepository,
  BackupCodeRepository,
  BusinessOwnership,
  IdentifierChangeRepository,
  IdentityUnitOfWork,
  OtpCodec,
  OtpRepository,
  PasskeyRepository,
  PasswordAttemptsRepository,
  RecoveryNotice,
  RecoveryNotices,
  RecoveryRepository,
  SecurityAlerts,
  SessionRepository,
  TokenCodec,
  UserRepository,
} from './ports';

/**
 * Tier 2 recovery (ADR 0087, ADR 0090): for a person who lost every strong
 * factor (passkeys, the authenticator app and its backup codes) but still
 * holds a verified phone number or email.
 *
 *   1. requestRecoveryCode sends a code to that phone number or email.
 *   2. startRecovery takes the code and starts the wait: 72 hours, or seven
 *      days for the owner of an open business. Every phone number and email
 *      is told, with a link to cancel.
 *   3. After the wait, requestRecoveryCode again, then completeRecovery with
 *      the new code: the authenticator, backup codes and passkeys are
 *      removed, every session ends and the password lockout is lifted.
 *
 * Until then the person, or anyone holding a notice, can cancel; so does
 * signing in with a strong factor, which shows the person still has one.
 *
 * None of these runs offline: each needs the server to send or check a code.
 */
export const RECOVERY_USE_CASES = {
  requestRecoveryCode: {
    name: 'core.identity.request_recovery_code',
    offline: false,
  },
  startRecovery: { name: 'core.identity.start_recovery', offline: false },
  completeRecovery: { name: 'core.identity.complete_recovery', offline: false },
  cancelRecoveryByLink: {
    name: 'core.identity.cancel_recovery_by_link',
    offline: false,
  },
  cancelRecovery: { name: 'core.identity.cancel_recovery', offline: false },
  cancelRecoveryOnSignIn: {
    name: 'core.identity.cancel_recovery_on_sign_in',
    offline: false,
  },
} as const;

export interface RecoveryOptions {
  users: UserRepository;
  otps: OtpRepository;
  recoveries: RecoveryRepository;
  /**
   * A phone number or email put in place less than seven days ago cannot
   * start a recovery (ADR 0087, ADR 0092).
   */
  identifierChanges: IdentifierChangeRepository;
  authenticators: AuthenticatorRepository;
  backupCodes: BackupCodeRepository;
  passkeys: PasskeyRepository;
  sessions: SessionRepository;
  /** The lockout after wrong passwords is lifted when a recovery completes. */
  passwordAttempts: PasswordAttemptsRepository;
  unitOfWork: IdentityUnitOfWork;
  otpCodec: OtpCodec;
  tokenCodec: TokenCodec;
  messenger: Messenger;
  ownership: BusinessOwnership;
  notices: RecoveryNotices;
  alerts: SecurityAlerts;
  clock: Clock;
  newId: () => string;
  appName: string;
  audit?: AccountAudit;
}

/** A recovery as its person sees it. */
export interface RecoveryView {
  recoveryId: string;
  /** When it can be completed. */
  readyAt: string;
  /** When it can no longer be completed. */
  expiresAt: string;
}

export interface Recovery {
  /**
   * Sends a recovery code to a verified phone number or email. For one that
   * has no account, or is not verified, it answers the same way and sends
   * nothing.
   */
  requestRecoveryCode(input: {
    identifier: string;
    channel?: Channel | null;
  }): Promise<CodeSent>;
  /** Starts a recovery with the code. */
  startRecovery(input: {
    identifier: string;
    code: string;
  }): Promise<RecoveryView>;
  /** Completes a recovery whose wait is over, with a fresh code. */
  completeRecovery(input: {
    identifier: string;
    code: string;
  }): Promise<{ userId: string; removedPasskeys: number }>;
  /**
   * Cancels with the token from a notice's link. Cancelling one already
   * cancelled or expired answers the same, so a second tap is harmless.
   */
  cancelRecoveryByLink(input: { token: string }): Promise<void>;
  /** Cancels the person's open recovery, from one of their sessions. */
  cancelRecovery(input: { userId: string }): Promise<void>;
  /**
   * Cancels the person's open recovery, if any, because they just signed in
   * with a strong factor. True when one was cancelled. Never throws for
   * "none open": a sign-in must not fail because of it.
   */
  cancelRecoveryOnSignIn(input: { userId: string }): Promise<boolean>;
  /** The person's open recovery, or null: for their account page. */
  openRecovery(input: { userId: string }): Promise<RecoveryView | null>;
}

const viewOf = (recovery: RecoveryRequest): RecoveryView => ({
  recoveryId: recovery.id,
  readyAt: recovery.readyAt,
  expiresAt: recovery.expiresAt,
});

const sameIdentifier = (a: Identifier, b: Identifier): boolean =>
  a.kind === b.kind && a.value === b.value;

export const createRecovery = (options: RecoveryOptions): Recovery => {
  const {
    users,
    recoveries,
    identifierChanges,
    authenticators,
    backupCodes,
    passkeys,
    sessions,
    passwordAttempts,
    unitOfWork,
    tokenCodec,
    ownership,
    notices,
    alerts,
    clock,
    newId,
    audit,
  } = options;
  const { issueCode, pretendSend, redeemCode } = createOtpFlow(options);

  const verifiedOf = (user: User): Identifier[] =>
    user.identifiers
      .filter((item) => item.verifiedAt)
      .map((item) => ({ kind: item.kind, value: item.value }));

  const noticeOf = (user: User, recovery: RecoveryRequest): RecoveryNotice => ({
    recoveryId: recovery.id,
    userId: user.id,
    identifiers: verifiedOf(user),
    locale: user.locale,
    readyAt: recovery.readyAt,
  });

  /** The active account holding this verified phone number or email, or null. */
  const holderOf = async (identifier: Identifier): Promise<User | null> => {
    const user = await unitOfWork.run(() => users.findByIdentifier(identifier));
    const held = user?.identifiers.find((item) =>
      sameIdentifier(item, identifier),
    );
    return user && held?.verifiedAt && user.status === 'active' ? user : null;
  };

  const parse = (input: string): Identifier => {
    const identifier = parseIdentifier(input);
    if (!identifier.ok) throw identifier.error;
    return identifier.value;
  };

  const notFound = () =>
    fail(
      IDENTITY_ERRORS.RECOVERY_NOT_FOUND,
      'No recovery is open for this account.',
      undefined,
      'not-found',
    );

  const requestRecoveryCode: Recovery['requestRecoveryCode'] = async (
    input,
  ) => {
    const identifier = parse(input.identifier);
    const user = await holderOf(identifier);
    if (!user) return pretendSend(identifier, input.channel);
    return issueCode(user, identifier, 'recovery', input.channel);
  };

  const startRecovery: Recovery['startRecovery'] = async (input) => {
    const identifier = parse(input.identifier);
    const user = await holderOf(identifier);
    // As for an expired code: nothing tells a stranger the account exists.
    if (!user) {
      throw expiredCode();
    }
    // Asked before the unit of work: tenancy is another module's tables.
    const owner = await ownership.ownsOpenBusiness(user.id);
    const cancelToken = tokenCodec.generate('recovery_cancel');
    // Filled in by the unit of work: what to announce once it commits.
    const started: { recovery?: RecoveryRequest; repeat?: boolean } = {};

    await redeemCode(user, identifier, 'recovery', input.code, async () => {
      const now = clock.now();
      const at = now.toISOString();
      const strong =
        (await authenticators.find(user.id))?.status === 'active' ||
        (await passkeys.listForUser(user.id)).length > 0;
      if (!strong) {
        throw fail(
          IDENTITY_ERRORS.RECOVERY_NOT_NEEDED,
          'This account has no passkey or authenticator to recover from. Sign in with a code.',
          undefined,
          'conflict',
        );
      }
      // A SIM swap's usual first move is to change where the codes go: the
      // new one waits seven days before it can do this.
      const recent = await identifierChanges.findUnsettledTo(identifier, at);
      if (recent && recent.userId === user.id) {
        throw fail(
          IDENTITY_ERRORS.RECOVERY_IDENTIFIER_NEW,
          'This phone number or email was added a short while ago and cannot start a recovery yet.',
          { usableFrom: recent.settlesAt },
          'conflict',
        );
      }
      const open = await recoveries.findOpen(user.id);
      const verdict = judgeRecoveryStart({
        open,
        lastCancelledAt: await recoveries.lastCancelledAt(user.id),
        now,
      });
      if (!verdict.allowed) {
        throw verdict.reason === 'open'
          ? fail(
              IDENTITY_ERRORS.RECOVERY_OPEN,
              'A recovery is already under way for this account.',
              { readyAt: verdict.readyAt },
              'conflict',
            )
          : fail(
              IDENTITY_ERRORS.RECOVERY_BLOCKED,
              'A recovery was cancelled a short while ago. Try again later.',
              { retryAfterSeconds: verdict.retryAfterSeconds },
              'conflict',
            );
      }
      // One left open past its end is closed first: one open per person.
      if (open) {
        await recoveries.end(open.id, {
          status: 'expired',
          at,
          cancelledBy: null,
        });
      }
      const repeat =
        (await recoveries.countStartedSince(
          user.id,
          recoveryRepeatSince(now),
        )) > 0;
      const recovery: RecoveryRequest = {
        id: newId(),
        userId: user.id,
        identifier,
        cancelTokenHash: tokenCodec.hash(cancelToken),
        status: 'open',
        startedAt: at,
        ...recoveryTimes(now, owner),
        endedAt: null,
        cancelledBy: null,
      };
      await recoveries.create(recovery);
      await audit?.record(user.id, {
        actorUserId: user.id,
        action: 'create',
        entityType: 'core.recovery',
        entityId: recovery.id,
        details: {
          // Which kind, never the phone number or email itself.
          kind: identifier.kind,
          readyAt: recovery.readyAt,
          owner,
          repeat,
        },
      });
      started.recovery = recovery;
      started.repeat = repeat;
    });

    const recovery = started.recovery as RecoveryRequest;
    const repeat = started.repeat === true;
    alerts.raise({
      event: 'recovery_started',
      userId: user.id,
      recoveryId: recovery.id,
      repeat,
    });
    await notices.started({ ...noticeOf(user, recovery), cancelToken });
    return viewOf(recovery);
  };

  const completeRecovery: Recovery['completeRecovery'] = async (input) => {
    const identifier = parse(input.identifier);
    const user = await holderOf(identifier);
    if (!user) {
      throw expiredCode();
    }
    // Filled in by the unit of work: what to announce once it commits.
    const done: { recovery?: RecoveryRequest; removed: string[] } = {
      removed: [],
    };

    await redeemCode(user, identifier, 'recovery', input.code, async () => {
      const now = clock.now();
      const at = now.toISOString();
      const recovery = await recoveries.findOpen(user.id);
      // Only the phone number or email it was started with completes it.
      if (!recovery || !sameIdentifier(recovery.identifier, identifier)) {
        throw notFound();
      }
      const verdict = judgeRecovery(recovery, now);
      if (verdict === 'waiting') {
        throw fail(
          IDENTITY_ERRORS.RECOVERY_WAITING,
          'This recovery cannot be completed yet.',
          { readyAt: recovery.readyAt },
          'conflict',
        );
      }
      if (verdict !== 'ready') throw notFound();

      const removed = done.removed;
      for (const passkey of await passkeys.listForUser(user.id)) {
        await passkeys.remove(user.id, passkey.id);
        removed.push(passkey.name);
      }
      const authenticatorRemoved = await authenticators.remove(user.id);
      await backupCodes.removeAll(user.id);
      // The person signs in afresh: no lockout is left in the way.
      await passwordAttempts.clear(user.id);
      const sessionsEnded = await sessions.revokeAllForUser(
        user.id,
        at,
        'recovered',
      );
      await recoveries.end(recovery.id, {
        status: 'completed',
        at,
        cancelledBy: null,
      });
      await audit?.record(user.id, {
        actorUserId: user.id,
        action: 'update',
        entityType: 'core.recovery',
        entityId: recovery.id,
        details: {
          status: 'completed',
          passkeysRemoved: removed.length,
          authenticatorRemoved,
          sessionsEnded,
        },
      });
      done.recovery = recovery;
    });

    const recovery = done.recovery as RecoveryRequest;
    const removed = done.removed;
    alerts.raise({
      event: 'recovery_completed',
      userId: user.id,
      recoveryId: recovery.id,
    });
    await notices.completed({
      ...noticeOf(user, recovery),
      removedPasskeys: removed,
    });
    return { userId: user.id, removedPasskeys: removed.length };
  };

  /** Cancels one open recovery, records it, and tells the person. */
  const cancel = async (
    find: () => Promise<RecoveryRequest | null>,
    by: RecoveryCanceller,
    actorUserId: string | null,
  ): Promise<'cancelled' | 'none' | 'ended' | 'completed'> => {
    const outcome = await unitOfWork.run(async () => {
      const recovery = await find();
      if (!recovery) return { result: 'none' as const };
      if (recovery.status === 'completed') {
        return { result: 'completed' as const };
      }
      const at = clock.now().toISOString();
      // An open one past its end is not cancelled: it is marked expired.
      if (judgeRecovery(recovery, clock.now()) === 'expired') {
        await recoveries.end(recovery.id, {
          status: 'expired',
          at,
          cancelledBy: null,
        });
        return { result: 'ended' as const };
      }
      if (recovery.status !== 'open') return { result: 'ended' as const };
      await recoveries.end(recovery.id, {
        status: 'cancelled',
        at,
        cancelledBy: by,
      });
      await audit?.record(recovery.userId, {
        actorUserId,
        action: 'update',
        entityType: 'core.recovery',
        entityId: recovery.id,
        details: { status: 'cancelled', by },
      });
      return { result: 'cancelled' as const, recovery };
    });
    if (outcome.result !== 'cancelled') return outcome.result;

    const { recovery } = outcome;
    alerts.raise({
      event: 'recovery_cancelled',
      userId: recovery.userId,
      recoveryId: recovery.id,
      by,
    });
    const user = await unitOfWork.run(() => users.findById(recovery.userId));
    if (user) await notices.cancelled(noticeOf(user, recovery));
    return 'cancelled';
  };

  const cancelRecoveryByLink: Recovery['cancelRecoveryByLink'] = async (
    input,
  ) => {
    const hash = tokenCodec.hash(input.token);
    const result = await cancel(
      () => recoveries.findByCancelTokenHash(hash),
      'link',
      // Whoever holds the message: not known to be the person.
      null,
    );
    if (result === 'none') throw notFound();
    if (result === 'completed') {
      throw fail(
        IDENTITY_ERRORS.RECOVERY_COMPLETED,
        'This recovery was already completed and can no longer be cancelled.',
        undefined,
        'conflict',
      );
    }
  };

  const cancelRecovery: Recovery['cancelRecovery'] = async (input) => {
    const result = await cancel(
      () => recoveries.findOpen(input.userId),
      'session',
      input.userId,
    );
    if (result !== 'cancelled') throw notFound();
  };

  const cancelRecoveryOnSignIn: Recovery['cancelRecoveryOnSignIn'] = async (
    input,
  ) =>
    (await cancel(
      () => recoveries.findOpen(input.userId),
      'sign_in',
      input.userId,
    )) === 'cancelled';

  const openRecovery: Recovery['openRecovery'] = async (input) => {
    const recovery = await unitOfWork.run(() =>
      recoveries.findOpen(input.userId),
    );
    if (!recovery) return null;
    const verdict = judgeRecovery(recovery, clock.now());
    return verdict === 'waiting' || verdict === 'ready'
      ? viewOf(recovery)
      : null;
  };

  return {
    requestRecoveryCode,
    startRecovery,
    completeRecovery,
    cancelRecoveryByLink,
    cancelRecovery,
    cancelRecoveryOnSignIn,
    openRecovery,
  };
};
