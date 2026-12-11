import type { Messenger } from '@hk/core/comms/application';
import type { Channel } from '@hk/core/comms/domain';
import {
  IDENTITY_ERRORS,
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
  type User,
} from '@hk/core/identity/domain';
import type { Clock, DomainError } from '@hk/platform/universal';
import type { Authenticators } from './authenticators';
import {
  KEEP_CODE,
  createOtpFlow,
  expiredCode as expired,
  identityFailure as fail,
  type CodeSent,
} from './otp-flow';
import type {
  AccountAudit,
  IdentityUnitOfWork,
  OtpCodec,
  OtpRepository,
  PasswordAttemptsRepository,
  PasswordHasher,
  SessionRepository,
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
  requestPasswordCode: {
    name: 'core.identity.request_password_code',
    offline: false,
  },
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

export interface VerifyCodeResult {
  userId: string;
  /** True when nothing is left to verify. */
  complete: boolean;
  /** The next code, when another identifier still needs verifying. */
  codeSent: CodeSent | null;
}

export interface AccountsOptions {
  users: UserRepository;
  otps: OtpRepository;
  /** Sessions are ended when a password is reset or changed. */
  sessions: SessionRepository;
  /** The count of wrong passwords is forgotten when a password is reset. */
  passwordAttempts: PasswordAttemptsRepository;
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
   * Changes the password of a signed-in user. Every other session of the
   * user is ended; the one named by `keepSessionId` stays.
   *
   * An account with a password proves it knows the current one. An account
   * with none (codes only) proves it with a code from requestPasswordCode:
   * a session alone does not let anyone add a password to it.
   */
  changePassword(input: {
    userId: string;
    currentPassword: string | null;
    newPassword: string;
    /** For an account with no password: the code sent to it. */
    code?: string | null;
    keepSessionId?: string | null;
  }): Promise<void>;
  /**
   * Sends a signed-in user the code that lets them set a password: a
   * password-reset code, to their verified phone number, else their email.
   */
  requestPasswordCode(input: {
    userId: string;
    channel?: Channel | null;
  }): Promise<CodeSent>;
}

export const createAccounts = (options: AccountsOptions): Accounts => {
  const {
    users,
    sessions,
    passwordAttempts,
    unitOfWork,
    passwordHasher,
    clock,
    newId,
    audit,
    authenticators,
  } = options;
  const { issueCode, pretendSend, redeemCode } = createOtpFlow(options);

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
      },
    );

    const next = nextToVerify(verified);
    if (!next) {
      return { userId: verified.id, complete: true, codeSent: null };
    }
    const codeSent = await issueCode(verified, next, 'verify_identifier', null);
    return { userId: verified.id, complete: false, codeSent };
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

  /** Where a signed-in person's password code goes: the verified phone, else the email. */
  const codeIdentifierOf = (user: User): Identifier => {
    const verified = user.identifiers.filter((item) => item.verifiedAt);
    const chosen =
      verified.find((item) => item.kind === 'phone') ?? verified[0];
    if (!chosen) {
      throw fail(
        IDENTITY_ERRORS.USER_NOT_FOUND,
        'The account was not found.',
        undefined,
        'not-found',
      );
    }
    return { kind: chosen.kind, value: chosen.value };
  };

  const changePassword = async (input: {
    userId: string;
    currentPassword: string | null;
    newPassword: string;
    code?: string | null;
    keepSessionId?: string | null;
  }): Promise<void> => {
    const { user, currentHash } = await activeUser(input.userId);
    // An account with a password must prove it knows the old one.
    if (currentHash !== null) {
      const matches =
        typeof input.currentPassword === 'string' &&
        (await passwordHasher.verify(input.currentPassword, currentHash));
      if (!matches) {
        throw fail(
          IDENTITY_ERRORS.CREDENTIALS_INVALID,
          'The current password is not right.',
        );
      }
    } else if (!input.code) {
      // An account with none (codes only) proves it with a code.
      throw fail(
        IDENTITY_ERRORS.OTP_INVALID,
        'Ask for a code, and give it with the new password.',
      );
    }
    // Checked and hashed before a code is used, so a weak password does not
    // waste the code.
    const password = checkPassword(input.newPassword, {
      identity: [user.name, ...user.identifiers.map((item) => item.value)],
    });
    if (!password.ok) throw password.error;
    const hash = await passwordHasher.hash(password.value);

    const save = async (): Promise<void> => {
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
    };

    if (currentHash !== null) {
      await unitOfWork.run(save);
      return;
    }
    await redeemCode(
      user,
      codeIdentifierOf(user),
      'password_reset',
      input.code as string,
      save,
    );
  };

  const requestPasswordCode = async (input: {
    userId: string;
    channel?: Channel | null;
  }): Promise<CodeSent> => {
    const { user } = await activeUser(input.userId);
    return issueCode(
      user,
      codeIdentifierOf(user),
      'password_reset',
      input.channel,
    );
  };

  return {
    signUp,
    verifyCode,
    resendCode,
    requestPasswordReset,
    resetPassword,
    changePassword,
    requestPasswordCode,
  };
};
