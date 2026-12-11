import type { Channel } from '@hk/core/comms/domain';
import {
  IDENTITY_ERRORS,
  identifierChangeSettlesAt,
  isUnsettled,
  parseIdentifier,
  sameIdentifier,
  type Identifier,
  type IdentifierChange,
  type IdentifierKind,
  type User,
} from '@hk/core/identity/domain';
import type { Clock } from '@hk/platform/universal';
import {
  createOtpFlow,
  identityFailure as fail,
  type CodeSent,
  type OtpFlowOptions,
} from './otp-flow';
import type {
  AccountAudit,
  IdentifierChangeNotice,
  IdentifierChangeNotices,
  IdentifierChangeRepository,
  IdentityUnitOfWork,
  SecurityAlerts,
  SessionRepository,
  TokenCodec,
  UserRepository,
} from './ports';

/**
 * Adding or changing a phone number or email (ADR 0087, ADR 0092).
 *
 *   1. requestIdentifierCode sends a code to the new one: the person proves
 *      they hold it.
 *   2. changeIdentifier takes the code and puts it in place. It is a step-up
 *      action, checked before it is called: a stolen session alone cannot
 *      move where the codes go. The one it replaced and the person's other
 *      one are told, with a link that cancels the change for seven days.
 *   3. cancelIdentifierChangeByLink gives the old one back, removes the new
 *      one and ends every session: whoever made the change had one.
 *
 * None of these runs offline: each needs the server to send or check a code.
 */
export const IDENTIFIER_CHANGE_USE_CASES = {
  requestIdentifierCode: {
    name: 'core.identity.request_identifier_code',
    offline: false,
  },
  changeIdentifier: { name: 'core.identity.change_identifier', offline: false },
  cancelIdentifierChangeByLink: {
    name: 'core.identity.cancel_identifier_change_by_link',
    offline: false,
  },
} as const;

export interface IdentifierChangesOptions extends OtpFlowOptions {
  users: UserRepository;
  changes: IdentifierChangeRepository;
  sessions: SessionRepository;
  unitOfWork: IdentityUnitOfWork;
  tokenCodec: TokenCodec;
  notices: IdentifierChangeNotices;
  alerts: SecurityAlerts;
  clock: Clock;
  newId: () => string;
  audit?: AccountAudit;
}

/** A change as its person sees it. */
export interface IdentifierChangeView {
  changeId: string;
  kind: IdentifierKind;
  /** The person had none of its kind before. */
  added: boolean;
  /** Until when it can be cancelled from the old one. */
  settlesAt: string;
}

export interface IdentifierChanges {
  /** Sends a code to the phone number or email the person wants to add or change to. */
  requestIdentifierCode(input: {
    userId: string;
    identifier: string;
    channel?: Channel | null;
  }): Promise<CodeSent>;
  /** Puts it in place with the code. Call only after the step-up. */
  changeIdentifier(input: {
    userId: string;
    identifier: string;
    code: string;
  }): Promise<IdentifierChangeView>;
  /**
   * Cancels with the token from a notice's link. Cancelling one already
   * cancelled answers the same, so a second tap is harmless.
   */
  cancelIdentifierChangeByLink(input: { token: string }): Promise<void>;
}

const viewOf = (change: IdentifierChange): IdentifierChangeView => ({
  changeId: change.id,
  kind: change.kind,
  added: change.oldValue === null,
  settlesAt: change.settlesAt,
});

export const createIdentifierChanges = (
  options: IdentifierChangesOptions,
): IdentifierChanges => {
  const {
    users,
    changes,
    sessions,
    unitOfWork,
    tokenCodec,
    notices,
    alerts,
    clock,
    newId,
    audit,
  } = options;
  const { issueCode, redeemCode } = createOtpFlow(options);

  const parse = (input: string): Identifier => {
    const identifier = parseIdentifier(input);
    if (!identifier.ok) throw identifier.error;
    return identifier.value;
  };

  const taken = (kind: IdentifierKind) =>
    fail(
      IDENTITY_ERRORS.IDENTIFIER_TAKEN,
      'An account with this phone number or email already exists.',
      { kind },
      'conflict',
    );

  const notFound = () =>
    fail(
      IDENTITY_ERRORS.USER_NOT_FOUND,
      'The account was not found.',
      undefined,
      'not-found',
    );

  /** The person's verified phone number and email, as they stand. */
  const verifiedOf = (user: User): Identifier[] =>
    user.identifiers
      .filter((item) => item.verifiedAt)
      .map((item) => ({ kind: item.kind, value: item.value }));

  /**
   * Refuses what may not be changed to, inside a unit of work. Run when the
   * code is asked for, so nobody is sent a code they cannot use, and again
   * when it is used, because things may have moved in between.
   */
  const check = async (
    userId: string,
    identifier: Identifier,
    now: Date,
  ): Promise<User> => {
    const user = await users.findById(userId);
    if (!user || user.status !== 'active') throw notFound();
    const current = user.identifiers.find(
      (item) => item.kind === identifier.kind,
    );
    if (current?.verifiedAt && current.value === identifier.value) {
      throw fail(
        IDENTITY_ERRORS.IDENTIFIER_UNCHANGED,
        'This is already your phone number or email.',
        { kind: identifier.kind },
        'conflict',
      );
    }
    const at = now.toISOString();
    const recent = await changes.findUnsettledFor(user.id, identifier.kind, at);
    if (recent) {
      throw fail(
        IDENTITY_ERRORS.IDENTIFIER_CHANGE_TOO_SOON,
        'This was changed a short while ago. It can be changed again later.',
        { kind: identifier.kind, settlesAt: recent.settlesAt },
        'conflict',
      );
    }
    // Another account's, once verified, is theirs. One nobody verified is
    // released when the change is made, as at sign-up.
    const holder = await users.findByIdentifier(identifier);
    const held = holder?.identifiers.find((item) =>
      sameIdentifier(item, identifier),
    );
    if (holder && holder.id !== user.id && held?.verifiedAt) {
      throw taken(identifier.kind);
    }
    // One another account changed away from is held for it, so a cancel can
    // give it back. Answered as taken: it is, for now.
    const replaced = await changes.findUnsettledFrom(identifier, at);
    if (replaced && replaced.userId !== user.id) throw taken(identifier.kind);
    return user;
  };

  const requestIdentifierCode: IdentifierChanges['requestIdentifierCode'] =
    async (input) => {
      const identifier = parse(input.identifier);
      const user = await unitOfWork.run(() =>
        check(input.userId, identifier, clock.now()),
      );
      return issueCode(user, identifier, 'identifier_change', input.channel);
    };

  const changeIdentifier: IdentifierChanges['changeIdentifier'] = async (
    input,
  ) => {
    const identifier = parse(input.identifier);
    const before = await unitOfWork.run(() => users.findById(input.userId));
    if (!before || before.status !== 'active') throw notFound();
    const cancelToken = tokenCodec.generate('identifier_change_cancel');
    // Filled in by the unit of work: what to announce once it commits.
    const made: { change?: IdentifierChange; notice?: IdentifierChangeNotice } =
      {};

    await redeemCode(
      before,
      identifier,
      'identifier_change',
      input.code,
      async () => {
        const now = clock.now();
        const at = now.toISOString();
        const user = await check(before.id, identifier, now);
        const holder = await users.findByIdentifier(identifier);
        if (holder && holder.id !== user.id) {
          if (holder.status === 'pending') {
            await users.discardPending(holder.id);
          } else {
            await users.releaseUnverifiedIdentifier(holder.id, identifier);
          }
        }
        const current = user.identifiers.find(
          (item) => item.kind === identifier.kind,
        );
        // One never verified is not the person's to be told or given back.
        const old: Identifier | null = current?.verifiedAt
          ? { kind: current.kind, value: current.value }
          : null;
        await users.putIdentifier(user.id, identifier, at);
        const change: IdentifierChange = {
          id: newId(),
          userId: user.id,
          kind: identifier.kind,
          oldValue: old?.value ?? null,
          newValue: identifier.value,
          cancelTokenHash: tokenCodec.hash(cancelToken),
          status: 'made',
          madeAt: at,
          settlesAt: identifierChangeSettlesAt(now),
          cancelledAt: null,
        };
        await changes.create(change);
        await audit?.record(user.id, {
          actorUserId: user.id,
          action: 'update',
          entityType: 'core.user',
          entityId: user.id,
          details: {
            change: old ? 'identifier_changed' : 'identifier_added',
            // Which kind, never the phone number or email itself.
            kind: identifier.kind,
            changeId: change.id,
          },
        });
        made.change = change;
        made.notice = {
          changeId: change.id,
          userId: user.id,
          oldIdentifier: old,
          newIdentifier: identifier,
          // The old one, and the other kind if verified: never the new one.
          to: verifiedOf(user).filter(
            (item) => !sameIdentifier(item, identifier),
          ),
          locale: user.locale,
          settlesAt: change.settlesAt,
        };
      },
    );

    const change = made.change as IdentifierChange;
    alerts.raise({
      event: 'identifier_changed',
      userId: change.userId,
      changeId: change.id,
      kind: change.kind,
      added: change.oldValue === null,
    });
    await notices.made({
      ...(made.notice as IdentifierChangeNotice),
      cancelToken,
    });
    return viewOf(change);
  };

  const cancelIdentifierChangeByLink: IdentifierChanges['cancelIdentifierChangeByLink'] =
    async (input) => {
      const hash = tokenCodec.hash(input.token);
      const outcome = await unitOfWork.run(async () => {
        const change = await changes.findByCancelTokenHash(hash);
        if (!change) {
          throw fail(
            IDENTITY_ERRORS.IDENTIFIER_CHANGE_NOT_FOUND,
            'No change was made with this link.',
            undefined,
            'not-found',
          );
        }
        if (change.status === 'cancelled')
          return { result: 'already' as const };
        const now = clock.now();
        if (!isUnsettled(change, now)) {
          throw fail(
            IDENTITY_ERRORS.IDENTIFIER_CHANGE_SETTLED,
            'This change was made more than seven days ago and can no longer be cancelled.',
            undefined,
            'conflict',
          );
        }
        const at = now.toISOString();
        if (change.oldValue === null) {
          await users.removeIdentifier(change.userId, change.kind);
        } else {
          // Held for the person since the change: nobody else can have it.
          await users.putIdentifier(
            change.userId,
            { kind: change.kind, value: change.oldValue },
            at,
          );
        }
        const sessionsEnded = await sessions.revokeAllForUser(
          change.userId,
          at,
          'identifier_change_cancelled',
        );
        await changes.cancel(change.id, at);
        await audit?.record(change.userId, {
          // Whoever holds the message: not known to be the person.
          actorUserId: null,
          action: 'update',
          entityType: 'core.user',
          entityId: change.userId,
          details: {
            change: 'identifier_change_cancelled',
            kind: change.kind,
            changeId: change.id,
            sessionsEnded,
          },
        });
        const user = await users.findById(change.userId);
        return { result: 'cancelled' as const, change, user, sessionsEnded };
      });
      if (outcome.result !== 'cancelled') return;

      const { change, user, sessionsEnded } = outcome;
      alerts.raise({
        event: 'identifier_change_cancelled',
        userId: change.userId,
        changeId: change.id,
        kind: change.kind,
        sessionsEnded,
      });
      if (!user) return;
      await notices.cancelled({
        changeId: change.id,
        userId: change.userId,
        oldIdentifier:
          change.oldValue === null
            ? null
            : { kind: change.kind, value: change.oldValue },
        newIdentifier: { kind: change.kind, value: change.newValue },
        // The old one is back: it and the other kind are told.
        to: verifiedOf(user),
        locale: user.locale,
        settlesAt: change.settlesAt,
      });
    };

  return {
    requestIdentifierCode,
    changeIdentifier,
    cancelIdentifierChangeByLink,
  };
};
