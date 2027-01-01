import type { Messenger } from '@hk/core/comms/application';
import type { Channel } from '@hk/core/comms/domain';
import {
  IDENTITY_ERRORS,
  canSignIn,
  checkPassword,
  judgePasswordAttempt,
  passwordAttemptsLeft,
  nextToVerify,
  parseEmailIdentifier,
  parseIdentifier,
  parsePhoneIdentifier,
  parseUserLocale,
  parseUserName,
  type Identifier,
} from '@hk/core/identity/domain';
import type { Clock, DomainError } from '@hk/platform/universal';
import type { Authenticators } from './authenticators';
import { createSessionStarter, type SessionTokens } from './session-starter';
import type { StrongFactors } from './strong-factors';
import {
  KEEP_CODE,
  createOtpFlow,
  expiredCode as expired,
  identityFailure as fail,
  type CodeSent,
} from './otp-flow';
import type {
  AccountAudit,
  IdentifierChangeRepository,
  IdentityUnitOfWork,
  OtpCodec,
  OtpRepository,
  PasswordAttemptsRepository,
  PasswordHasher,
  SessionRepository,
  TokenCodec,
  UserRepository,
} from './ports';

/**
 * Accounts: signing up, proving a phone number or email, and passwords.
 *
 * None of these runs offline: each needs the server to send or check a code,
 * or to check a password.
 */
export const ACCOUNT_USE_CASES = {
  signUp: { name: 'core.identity.sign_up', offline: false },
  verifyCode: { name: 'core.identity.verify_code', offline: false },
  resendCode: { name: 'core.identity.resend_code', offline: false },
  requestPasswordReset: {
    name: 'core.identity.request_password_reset',
    offline: false,
  },
  resetPassword: { name: 'core.identity.reset_password', offline: false },
  changePassword: { name: 'core.identity.change_password', offline: false },
} as const;

export interface SignUpInput {
  name: string;
  /** At least one of phone and email. */
  phone?: string | null;
  email?: string | null;
  /** Optional: a person may sign in with codes only. */
  password?: string | null;
  locale?: string | null;
  /** How the person would like to get codes on their phone. */
  preferredChannel?: Channel | null;
}

export interface SignUpResult {
  userId: string;
  codeSent: CodeSent;
}

/**
 * What verifying a sign-up code answers (ADR 0133). Once nothing is left to
 * verify, the person is signed in: the code just proved they hold the phone
 * number or email, as a sign-in code would.
 */
export type VerifyCodeResult =
  /** Another phone number or email still needs verifying: its code is sent. */
  | {
      outcome: 'next_code';
      userId: string;
      complete: false;
      codeSent: CodeSent;
    }
  /** Verified and signed in; setup_required as a sign-in says it (ADR 0094). */
  | (SessionTokens & {
      outcome: 'signed_in' | 'setup_required';
      complete: true;
      codeSent: null;
    })
  /**
   * Verified, with no session: the person signs in as usual. For a person
   * with an authenticator, whose sign-in has a second step (ADR 0088), or an
   * account that may not sign in.
   */
  | {
      outcome: 'verified';
      userId: string;
      complete: true;
      codeSent: null;
    };

/** What verifying needs to start the session it ends with (ADR 0133). */
export interface VerifySignIn {
  tokenCodec: TokenCodec;
  strongFactors: Pick<StrongFactors, 'isSetupOnly'>;
}

export interface AccountsOptions {
  users: UserRepository;
  otps: OtpRepository;
  /** Sessions are ended when a password is reset or changed. */
  sessions: SessionRepository;
  /** The count of wrong passwords is forgotten when a password is reset. */
  passwordAttempts: PasswordAttemptsRepository;
  /**
   * A phone number or email someone changed away from is held for them for
   * seven days: nobody else can sign up with it (ADR 0092).
   */
  identifierChanges: Pick<IdentifierChangeRepository, 'findUnsettledFrom'>;
  unitOfWork: IdentityUnitOfWork;
  passwordHasher: PasswordHasher;
  otpCodec: OtpCodec;
  messenger: Messenger;
  clock: Clock;
  /** Makes ids. A UUID v7 generator in production. */
  newId: () => string;
  /** The product's name as it appears in messages. */
  appName: string;
  /** Optional: where changes to an account are recorded. */
  audit?: AccountAudit;
  /**
   * Who has an authenticator, and checking its codes: a reset needs one of
   * its codes too (ADR 0087). Null only where the authenticator is not built in.
   */
  authenticators: Pick<Authenticators, 'hasAuthenticator' | 'prove'> | null;
  /**
   * Starts the session a completed sign-up ends with (ADR 0133). Without it,
   * verifying answers `verified` and the person signs in as usual.
   */
  verifySignIn?: VerifySignIn | null;
}

export interface Accounts {
  /**
   * Creates an account and sends a code to its phone number, or to its email
   * when it has no phone. The account cannot sign in until a code is
   * verified.
   */
  signUp(input: SignUpInput): Promise<SignUpResult>;
  /** Verifies the code sent to a phone number or email at sign-up. */
  verifyCode(input: {
    identifier: string;
    code: string;
    /** What the person calls this device, for the session it starts. */
    deviceName?: string | null;
  }): Promise<VerifyCodeResult>;
  /**
   * Sends a new verification code. For an identifier that has no account, or
   * is already verified, it answers the same way and sends nothing.
   */
  resendCode(input: {
    identifier: string;
    channel?: Channel | null;
  }): Promise<CodeSent>;
  /**
   * Starts a password reset. It always answers the same way, whether or not
   * the identifier has an account, and sends a code only when it does.
   */
  requestPasswordReset(input: {
    identifier: string;
    channel?: Channel | null;
  }): Promise<CodeSent>;
  /**
   * Sets a new password, given the reset code. Returns the user's id.
   * Every session of the user is ended: whoever knew the old password, or
   * held a session, is out.
   *
   * A person with an authenticator also gives a code from the app or a
   * backup code (ADR 0087): a reset code alone does not get past it. Without
   * one, the answer is IDENTITY_SECOND_STEP_REQUIRED, given only once the
   * reset code is right. A wrong one is counted in the lockout of wrong
   * passwords, and the reset code still works for another try.
   */
  resetPassword(input: {
    identifier: string;
    code: string;
    newPassword: string;
    secondStepCode?: string | null;
  }): Promise<{ userId: string }>;
  /**
   * Sets or changes the password of a signed-in user. Every other session
   * of the user is ended; the one named by `keepSessionId` stays.
   *
   * It asks for no proof of its own: its route is the step-up action
   * `core.password.change` (ADR 0088), which has the person prove it is
   * them with their strongest factor first. Nothing else may call it.
   */
  changePassword(input: {
    userId: string;
    newPassword: string;
    keepSessionId?: string | null;
  }): Promise<void>;
}

export const createAccounts = (options: AccountsOptions): Accounts => {
  const {
    users,
    sessions,
    passwordAttempts,
    identifierChanges,
    unitOfWork,
    passwordHasher,
    clock,
    newId,
    audit,
    authenticators,
  } = options;
  const { issueCode, pretendSend, redeemCode } = createOtpFlow(options);
  const { verifySignIn } = options;
  const sessionStarter =
    verifySignIn == null
      ? null
      : createSessionStarter({
          ...options,
          tokenCodec: verifySignIn.tokenCodec,
        });

  const nowIso = (): string => clock.now().toISOString();

  const signUp = async (input: SignUpInput): Promise<SignUpResult> => {
    const name = parseUserName(input.name);
    if (!name.ok) throw name.error;

    const identifiers: Identifier[] = [];
    if (input.phone) {
      const phone = parsePhoneIdentifier(input.phone);
      if (!phone.ok) throw phone.error;
      identifiers.push(phone.value);
    }
    if (input.email) {
      const email = parseEmailIdentifier(input.email);
      if (!email.ok) throw email.error;
      identifiers.push(email.value);
    }
    if (identifiers.length === 0) {
      throw fail(
        IDENTITY_ERRORS.IDENTIFIER_REQUIRED,
        'Give a phone number or an email address.',
      );
    }

    let passwordHash: string | null = null;
    if (input.password) {
      const password = checkPassword(input.password, {
        identity: [name.value, ...identifiers.map((item) => item.value)],
      });
      if (!password.ok) throw password.error;
      // Hashing is slow on purpose, so it happens before the transaction.
      passwordHash = await passwordHasher.hash(password.value);
    }

    const user = await unitOfWork.run(async () => {
      for (const identifier of identifiers) {
        // Held for the account that changed away from it, so a cancel can
        // give it back: taken, for now.
        if (await identifierChanges.findUnsettledFrom(identifier, nowIso())) {
          throw fail(
            IDENTITY_ERRORS.IDENTIFIER_TAKEN,
            'An account with this phone number or email already exists.',
            { kind: identifier.kind },
            'conflict',
          );
        }
        const holder = await users.findByIdentifier(identifier);
        if (!holder) continue;
        const held = holder.identifiers.find(
          (item) =>
            item.kind === identifier.kind && item.value === identifier.value,
        );
        if (held?.verifiedAt) {
          throw fail(
            IDENTITY_ERRORS.IDENTIFIER_TAKEN,
            'An account with this phone number or email already exists.',
            { kind: identifier.kind },
            'conflict',
          );
        }
        // Nobody proved they hold it. An abandoned sign-up is cleared away,
        // and an unverified extra on a live account is released: a phone
        // number or email is reserved by verifying it, not by typing it.
        if (holder.status === 'pending') {
          await users.discardPending(holder.id);
        } else {
          await users.releaseUnverifiedIdentifier(holder.id, identifier);
        }
      }
      return users.create({
        id: newId(),
        name: name.value,
        locale: parseUserLocale(input.locale),
        identifiers,
        passwordHash,
        createdAt: nowIso(),
      });
    });

    const first = nextToVerify(user) as Identifier;
    const codeSent = await issueCode(
      user,
      first,
      'verify_identifier',
      input.preferredChannel,
    );
    return { userId: user.id, codeSent };
  };

  const verifyCode = async (input: {
    identifier: string;
    code: string;
    deviceName?: string | null;
  }): Promise<VerifyCodeResult> => {
    const identifier = parseIdentifier(input.identifier);
    if (!identifier.ok) throw identifier.error;
    const user = await unitOfWork.run(() =>
      users.findByIdentifier(identifier.value),
    );
    // No account: answered like a dead code, so the reply does not say
    // whether the identifier is known.
    if (!user) throw expired();

    let verified = user;
    // Set inside the unit of work; an object, so TypeScript reads it after.
    const session: { tokens: SessionTokens | null } = { tokens: null };
    await redeemCode(
      user,
      identifier.value,
      'verify_identifier',
      input.code,
      async () => {
        verified = await users.markIdentifierVerified(
          user.id,
          identifier.value,
          nowIso(),
        );
        // An account's trail starts here, not at sign-up: until something is
        // verified, nobody has shown the account is theirs.
        await audit?.record(user.id, {
          actorUserId: user.id,
          action: 'update',
          entityType: 'core.user',
          entityId: user.id,
          details: {
            change: 'identifier_verified',
            // Which kind, never the phone number or email itself.
            kind: identifier.value.kind,
            activated:
              user.status === 'pending' && verified.status === 'active',
          },
        });
        // The session starts in the unit of work that uses the code up, as
        // a sign-in's does: the code can never be spent for nothing, nor
        // twice. Never past a second step: a person with an authenticator
        // signs in with it.
        if (
          sessionStarter !== null &&
          nextToVerify(verified) === undefined &&
          canSignIn(verified) &&
          !(
            authenticators !== null &&
            (await authenticators.hasAuthenticator({ userId: verified.id }))
          )
        )
          session.tokens = await sessionStarter.startSession(
            verified.id,
            'otp',
            input.deviceName ?? null,
          );
      },
    );

    const next = nextToVerify(verified);
    if (next) {
      const codeSent = await issueCode(
        verified,
        next,
        'verify_identifier',
        null,
      );
      return {
        outcome: 'next_code',
        userId: verified.id,
        complete: false,
        codeSent,
      };
    }
    const started = session.tokens;
    if (started === null || verifySignIn == null)
      return {
        outcome: 'verified',
        userId: verified.id,
        complete: true,
        codeSent: null,
      };
    // Asked once the unit of work has committed, as a sign-in asks it.
    const setupOnly = await verifySignIn.strongFactors.isSetupOnly(
      started.userId,
    );
    return {
      ...started,
      outcome: setupOnly ? 'setup_required' : 'signed_in',
      complete: true,
      codeSent: null,
    };
  };

  const resendCode = async (input: {
    identifier: string;
    channel?: Channel | null;
  }): Promise<CodeSent> => {
    const identifier = parseIdentifier(input.identifier);
    if (!identifier.ok) throw identifier.error;
    const user = await unitOfWork.run(() =>
      users.findByIdentifier(identifier.value),
    );
    const held = user?.identifiers.find(
      (item) =>
        item.kind === identifier.value.kind &&
        item.value === identifier.value.value,
    );
    if (!user || !held || held.verifiedAt !== null) {
      return pretendSend(identifier.value, input.channel);
    }
    return issueCode(
      user,
      identifier.value,
      'verify_identifier',
      input.channel,
    );
  };

  const requestPasswordReset = async (input: {
    identifier: string;
    channel?: Channel | null;
  }): Promise<CodeSent> => {
    const identifier = parseIdentifier(input.identifier);
    if (!identifier.ok) throw identifier.error;
    const user = await unitOfWork.run(() =>
      users.findByIdentifier(identifier.value),
    );
    const held = user?.identifiers.find(
      (item) =>
        item.kind === identifier.value.kind &&
        item.value === identifier.value.value,
    );
    // A code goes only to an identifier the person has proved they hold, on
    // an account that may sign in.
    if (!user || !held?.verifiedAt || user.status !== 'active') {
      return pretendSend(identifier.value, input.channel);
    }
    return issueCode(user, identifier.value, 'password_reset', input.channel);
  };

  const resetPassword = async (input: {
    identifier: string;
    code: string;
    newPassword: string;
    secondStepCode?: string | null;
  }): Promise<{ userId: string }> => {
    const identifier = parseIdentifier(input.identifier);
    if (!identifier.ok) throw identifier.error;
    const user = await unitOfWork.run(() =>
      users.findByIdentifier(identifier.value),
    );
    if (!user || user.status !== 'active') throw expired();

    // The password is checked and hashed before the code is used, so a weak
    // password does not waste the code.
    const password = checkPassword(input.newPassword, {
      identity: [user.name, ...user.identifiers.map((item) => item.value)],
    });
    if (!password.ok) throw password.error;
    const hash = await passwordHasher.hash(password.value);
    const secondStepCode =
      typeof input.secondStepCode === 'string' && input.secondStepCode !== ''
        ? input.secondStepCode
        : null;

    // Set when the second step is wrong. The error is raised after the unit
    // of work commits, so the wrong code stays counted.
    let refusal = null as DomainError | null;
    await redeemCode(
      user,
      identifier.value,
      'password_reset',
      input.code,
      async () => {
        // Asked only once the reset code is right: a stranger with a phone
        // number learns nothing, and cannot run up the count.
        if (
          authenticators !== null &&
          (await authenticators.hasAuthenticator({ userId: user.id }))
        ) {
          if (secondStepCode === null) {
            throw fail(
              IDENTITY_ERRORS.SECOND_STEP_REQUIRED,
              'Give a code from the authenticator app, or a backup code.',
            );
          }
          const place = judgePasswordAttempt(
            await passwordAttempts.read(user.id),
            clock.now(),
          );
          if (!place.allowed) {
            throw fail(
              IDENTITY_ERRORS.ACCOUNT_LOCKED,
              'Too many wrong passwords or codes. Try again later.',
              { retryAfterSeconds: place.retryAfterSeconds },
              'forbidden',
            );
          }
          await passwordAttempts.save(user.id, place.next);
          if (
            !(await authenticators.prove({
              userId: user.id,
              code: secondStepCode,
            }))
          ) {
            await audit?.record(user.id, {
              actorUserId: null,
              action: 'login_failed',
              entityType: 'core.user',
              entityId: user.id,
              details: {
                method: 'password_reset',
                locked: place.next.lockedUntil !== null,
              },
            });
            refusal = fail(
              IDENTITY_ERRORS.SECOND_STEP_INVALID,
              'That code is not right.',
              { attemptsLeft: passwordAttemptsLeft(place.next) },
            );
            return KEEP_CODE;
          }
        }
        const at = nowIso();
        await users.setPasswordHash(user.id, hash, at);
        const ended = await sessions.revokeAllForUser(
          user.id,
          at,
          'password_changed',
        );
        await passwordAttempts.clear(user.id);
        await audit?.record(user.id, {
          actorUserId: user.id,
          action: 'update',
          entityType: 'core.user',
          entityId: user.id,
          details: { change: 'password_reset', sessionsEnded: ended },
        });
        return undefined;
      },
    );
    if (refusal) throw refusal;
    return { userId: user.id };
  };

  /** An active account, or USER_NOT_FOUND. */
  const activeUser = async (userId: string) => {
    const [user, currentHash] = await unitOfWork.run(
      async () =>
        [
          await users.findById(userId),
          await users.passwordHashOf(userId),
        ] as const,
    );
    if (!user || user.status !== 'active') {
      throw fail(
        IDENTITY_ERRORS.USER_NOT_FOUND,
        'The account was not found.',
        undefined,
        'not-found',
      );
    }
    return { user, currentHash };
  };

  const changePassword = async (input: {
    userId: string;
    newPassword: string;
    keepSessionId?: string | null;
  }): Promise<void> => {
    const { user, currentHash } = await activeUser(input.userId);
    const password = checkPassword(input.newPassword, {
      identity: [user.name, ...user.identifiers.map((item) => item.value)],
    });
    if (!password.ok) throw password.error;
    const hash = await passwordHasher.hash(password.value);

    await unitOfWork.run(async () => {
      const at = nowIso();
      await users.setPasswordHash(user.id, hash, at);
      const ended = await sessions.revokeAllForUser(
        user.id,
        at,
        'password_changed',
        input.keepSessionId ?? null,
      );
      await audit?.record(user.id, {
        actorUserId: user.id,
        action: 'update',
        entityType: 'core.user',
        entityId: user.id,
        details: {
          change: currentHash === null ? 'password_set' : 'password_changed',
          sessionsEnded: ended,
        },
      });
    });
  };

  return {
    signUp,
    verifyCode,
    resendCode,
    requestPasswordReset,
    resetPassword,
    changePassword,
  };
};
