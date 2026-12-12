import type { Messenger } from '@hk/core/comms/application';
import type { Channel } from '@hk/core/comms/domain';
import {
  IDENTITY_ERRORS,
  PASSWORD_RULES,
  PENDING_SIGN_IN_RULES,
  SECOND_STEP_METHODS,
  canSignIn,
  isAccessLive,
  judgePasswordAttempt,
  judgePendingSignIn,
  judgeRefresh,
  parseDeviceName,
  parseIdentifier,
  pendingSignInExpiry,
  sameIdentifier,
  secondStepMethodOf,
  type Identifier,
  type PendingSignInMethod,
  type SecondStepMethod,
  type SignInMethod,
  type User,
} from '@hk/core/identity/domain';
import type { Clock, DomainError } from '@hk/platform/universal';
import {
  createOtpFlow,
  expiredCode,
  identityFailure,
  type CodeSent,
} from './otp-flow';
import type { Authenticators } from './authenticators';
import { createSessionStarter, type SessionTokens } from './session-starter';
import type {
  AccountAudit,
  IdentityUnitOfWork,
  OtpCodec,
  OtpRepository,
  PasswordAttemptsRepository,
  PasswordHasher,
  PendingSignInRepository,
  SessionRepository,
  TokenCodec,
  UserRepository,
} from './ports';
import type { StrongFactors } from './strong-factors';

/**
 * Sessions: signing in, staying signed in, and signing out.
 *
 * None of these runs offline: a device that is offline keeps working with
 * what it already holds, and talks to the server when it is back.
 */
export const SESSION_USE_CASES = {
  signInWithPassword: {
    name: 'core.identity.sign_in_with_password',
    offline: false,
  },
  requestSignInCode: {
    name: 'core.identity.request_sign_in_code',
    offline: false,
  },
  signInWithCode: { name: 'core.identity.sign_in_with_code', offline: false },
  finishSignIn: { name: 'core.identity.finish_sign_in', offline: false },
  refresh: { name: 'core.identity.refresh_session', offline: false },
  authenticate: { name: 'core.identity.authenticate', offline: false },
  signOut: { name: 'core.identity.sign_out', offline: false },
  signOutEverywhere: {
    name: 'core.identity.sign_out_everywhere',
    offline: false,
  },
  listSessions: { name: 'core.identity.list_sessions', offline: false },
} as const;

/**
 * A sign-in waiting for its second step (ADR 0087, ADR 0088). The token is a
 * secret: it is returned once, here, and never stored or logged.
 */
export interface PendingSecondStep {
  token: string;
  /** ISO 8601 instant after which the token no longer works. */
  expiresAt: string;
  /** What the second step may be given with. */
  methods: SecondStepMethod[];
}

/**
 * What a sign-in answers: a session, or, for a person with an
 * authenticator, the second step to take first.
 */
export type SignInResult =
  | ({ outcome: 'signed_in' } & SessionTokens)
  /**
   * Signed in, but the session can only set up a passkey or the
   * authenticator app, or sign out, until one is set up (ADR 0094).
   */
  | ({ outcome: 'setup_required' } & SessionTokens)
  | { outcome: 'second_step'; secondStep: PendingSecondStep };

/** A sign-in that needed no second step. */
export const signedIn = (tokens: SessionTokens): SignInResult => ({
  outcome: 'signed_in',
  ...tokens,
});

/** Who a request is from, as established from its access token. */
export interface AuthenticatedSession {
  userId: string;
  sessionId: string;
  method: SignInMethod;
  /** ISO 8601 instant of the sign-in that started the session. */
  signedInAt: string;
  accessExpiresAt: string;
  /**
   * The person must set up a passkey or the authenticator app first: the
   * session may do nothing else, but sign out (ADR 0094). Asked anew on
   * every request.
   */
  setupOnly: boolean;
}

/** A session as shown to its owner in a list of devices. */
export interface SessionSummary {
  id: string;
  method: SignInMethod;
  /** The second step the sign-in finished with, or null (ADR 0088). */
  secondStep: SecondStepMethod | null;
  deviceName: string | null;
  createdAt: string;
  lastUsedAt: string;
  /** True for the session the request came from. */
  current: boolean;
}

export interface SessionsOptions {
  users: UserRepository;
  otps: OtpRepository;
  sessions: SessionRepository;
  passwordAttempts: PasswordAttemptsRepository;
  unitOfWork: IdentityUnitOfWork;
  passwordHasher: PasswordHasher;
  otpCodec: OtpCodec;
  tokenCodec: TokenCodec;
  messenger: Messenger;
  clock: Clock;
  /** Makes ids. A UUID v7 generator in production. */
  newId: () => string;
  /** The product's name as it appears in messages. */
  appName: string;
  /** Optional: where sign-ins and sign-outs are recorded. */
  audit?: AccountAudit;
  /** Sign-ins waiting for their second step. */
  pendingSignIns: PendingSignInRepository;
  /**
   * Who has an authenticator, and checking its codes. Null only where the
   * authenticator is not built in; then nobody is asked for a second step.
   */
  authenticators: Pick<Authenticators, 'hasAuthenticator' | 'prove'> | null;
  /**
   * Optional: called once a sign-in with a strong factor has committed,
   * with the person's id. Their open recovery is cancelled there: they
   * evidently still have their factors (ADR 0087, ADR 0090). It must not
   * throw: the session has started either way.
   */
  afterStrongSignIn?: (userId: string) => Promise<void>;
  /**
   * Whether a person may only set up a passkey or the authenticator, and
   * sign out (ADR 0094). Asked after a sign-in, and on every request.
   */
  strongFactors: Pick<StrongFactors, 'isSetupOnly'>;
}

export interface Sessions {
  /**
   * Signs in with a phone number or email and a password. A wrong password,
   * an unknown identifier and an unverified identifier all get the same
   * answer. After ten wrong passwords, password sign-in is locked for an
   * hour; signing in with a code still works.
   *
   * A person with an authenticator gets the second step to take, not a
   * session (ADR 0087). The count of wrong passwords is kept until the
   * second step is done, because wrong codes there count in it too.
   */
  signInWithPassword(input: {
    identifier: string;
    password: string;
    deviceName?: string | null;
  }): Promise<SignInResult>;
  /**
   * Sends a sign-in code. It always answers the same way, whether or not
   * the identifier has an account, and sends a code only when it does.
   */
  requestSignInCode(input: {
    identifier: string;
    channel?: Channel | null;
  }): Promise<CodeSent>;
  /**
   * Signs in with the code sent by requestSignInCode. A person with an
   * authenticator gets the second step to take, not a session.
   */
  signInWithCode(input: {
    identifier: string;
    code: string;
    deviceName?: string | null;
  }): Promise<SignInResult>;
  /**
   * Takes a sign-in's second step: a code from the authenticator app or a
   * backup code, with the token the first step gave. Wrong codes count in
   * the lockout of wrong passwords (ADR 0017); five wrong on one token end
   * it, and the person signs in again.
   */
  finishSignIn(input: { token: string; code: string }): Promise<SessionTokens>;
  /**
   * Exchanges a refresh token for a new pair. The old pair stops working.
   * Presenting a refresh token that was already used ends the session,
   * because it may have been stolen.
   */
  refresh(input: { refreshToken: string }): Promise<SessionTokens>;
  /** Establishes who an access token belongs to. The gateway calls this for each request. */
  authenticate(input: { accessToken: string }): Promise<AuthenticatedSession>;
  /** Ends one of the user's own sessions. Does nothing for any other session. */
  signOut(input: { userId: string; sessionId: string }): Promise<void>;
  /**
   * Ends every session of the user, except `exceptSessionId` when given.
   * Returns how many were ended.
   */
  signOutEverywhere(input: {
    userId: string;
    exceptSessionId?: string | null;
  }): Promise<{ ended: number }>;
  /** The user's live sessions, most recently used first. */
  listSessions(input: {
    userId: string;
    currentSessionId?: string | null;
  }): Promise<SessionSummary[]>;
}

const credentialsInvalid = (): DomainError =>
  identityFailure(
    IDENTITY_ERRORS.CREDENTIALS_INVALID,
    'The phone number, email or password is not right.',
  );

const accountLocked = (retryAfterSeconds: number): DomainError =>
  identityFailure(
    IDENTITY_ERRORS.ACCOUNT_LOCKED,
    'Too many wrong passwords or codes. Try again later.',
    { retryAfterSeconds },
    'forbidden',
  );

const secondStepExpired = (): DomainError =>
  identityFailure(
    IDENTITY_ERRORS.SECOND_STEP_EXPIRED,
    'This sign-in has expired. Sign in again.',
  );

const sessionInvalid = (): DomainError =>
  identityFailure(
    IDENTITY_ERRORS.SESSION_INVALID,
    'The session is no longer valid. Sign in again.',
    undefined,
    'forbidden',
  );

/** A token is a string of a plausible length. Anything else is not looked up. */
const looksLikeToken = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= 20 && value.length <= 200;

/** The verified identifier a person may sign in with, or undefined. */
const verifiedHolding = (user: User | null, identifier: Identifier) =>
  user?.identifiers.find(
    (item) => sameIdentifier(item, identifier) && item.verifiedAt !== null,
  );

export const createSessions = (options: SessionsOptions): Sessions => {
  const {
    users,
    sessions,
    passwordAttempts,
    unitOfWork,
    passwordHasher,
    tokenCodec,
    clock,
    audit,
    pendingSignIns,
    authenticators,
    strongFactors,
    newId,
  } = options;

  /**
   * A sign-in that started a session says whether the session is
   * setup-only (ADR 0094). Asked once its unit of work has committed.
   */
  const withSetup = async (result: SignInResult): Promise<SignInResult> =>
    result.outcome === 'signed_in' &&
    (await strongFactors.isSetupOnly(result.userId))
      ? { ...result, outcome: 'setup_required' }
      : result;
  const { issueCode, pretendSend, redeemCode } = createOtpFlow(options);

  /**
   * A hash of nothing in particular, checked when there is no account or no
   * password to check against. Without it, "no such account" would answer
   * faster than "wrong password", and the difference in time would say
   * which phone numbers have accounts.
   */
  let decoyHash: Promise<string> | undefined;
  const checkAgainstDecoy = async (password: string): Promise<void> => {
    decoyHash ??= passwordHasher.hash('decoy-for-timing-not-a-password');
    await passwordHasher.verify(password, await decoyHash);
  };

  const { mintPair, startSession } = createSessionStarter(options);

  /** Whether the person must take a second step. Inside a unit of work. */
  const needsSecondStep = async (userId: string): Promise<boolean> =>
    authenticators !== null &&
    (await authenticators.hasAuthenticator({ userId }));

  /** Starts the second step in place of a session. Inside a unit of work. */
  const beginSecondStep = async (
    userId: string,
    method: PendingSignInMethod,
    deviceName: unknown,
  ): Promise<SignInResult> => {
    const now = clock.now();
    const token = tokenCodec.generate('sign_in');
    const expiresAt = pendingSignInExpiry(now);
    await pendingSignIns.create({
      id: newId(),
      tokenHash: tokenCodec.hash(token),
      userId,
      method,
      deviceName: parseDeviceName(deviceName),
      checks: 0,
      createdAt: now.toISOString(),
      expiresAt,
    });
    return {
      outcome: 'second_step',
      secondStep: { token, expiresAt, methods: [...SECOND_STEP_METHODS] },
    };
  };

  const signInWithPassword: Sessions['signInWithPassword'] = async (input) => {
    const identifier = parseIdentifier(input.identifier);
    if (!identifier.ok) throw identifier.error;
    // Nothing longer than the longest allowed password can be right, and
    // hashing something huge is work an attacker could ask for at will.
    if (
      typeof input.password !== 'string' ||
      input.password.length > PASSWORD_RULES.maxLength
    ) {
      throw credentialsInvalid();
    }

    const [user, storedHash] = await unitOfWork.run(async () => {
      const found = await users.findByIdentifier(identifier.value);
      return [
        found,
        found ? await users.passwordHashOf(found.id) : null,
      ] as const;
    });
    if (
      !user ||
      !verifiedHolding(user, identifier.value) ||
      storedHash === null
    ) {
      await checkAgainstDecoy(input.password);
      throw credentialsInvalid();
    }

    // The attempt takes its place in the count BEFORE the password is
    // checked, in a unit of work of its own that commits. So ten guesses
    // sent at once are still ten, and the count survives the error below.
    const place = await unitOfWork.run(async () => {
      const verdict = judgePasswordAttempt(
        await passwordAttempts.read(user.id),
        clock.now(),
      );
      if (verdict.allowed) await passwordAttempts.save(user.id, verdict.next);
      return verdict;
    });
    if (!place.allowed) {
      throw identityFailure(
        IDENTITY_ERRORS.ACCOUNT_LOCKED,
        'Too many wrong passwords. Try again later, or sign in with a code.',
        { retryAfterSeconds: place.retryAfterSeconds },
        'forbidden',
      );
    }

    if (!(await passwordHasher.verify(input.password, storedHash))) {
      // Recorded in a unit of work of its own, which commits before the
      // error is raised. Only attempts that were counted reach here, so at
      // most ten an hour are written for one account.
      if (audit) {
        await unitOfWork.run(() =>
          audit.record(user.id, {
            actorUserId: null,
            action: 'login_failed',
            entityType: 'core.user',
            entityId: user.id,
            details: {
              method: 'password',
              locked: place.next.lockedUntil !== null,
            },
          }),
        );
      }
      throw credentialsInvalid();
    }
    // From here the person has proved they know the password, so the
    // answer may say more.
    if (user.status !== 'active') {
      await unitOfWork.run(() => passwordAttempts.clear(user.id));
      throw identityFailure(
        IDENTITY_ERRORS.ACCOUNT_UNAVAILABLE,
        'This account cannot be used. Contact support.',
        undefined,
        'forbidden',
      );
    }

    // The only moment the server holds the password is now, so this is when
    // a hash made with older, weaker settings is replaced.
    const strongerHash = passwordHasher.needsRehash(storedHash)
      ? await passwordHasher.hash(input.password)
      : null;

    return withSetup(
      await unitOfWork.run(async (): Promise<SignInResult> => {
        if (strongerHash !== null) {
          await users.setPasswordHash(
            user.id,
            strongerHash,
            clock.now().toISOString(),
          );
        }
        if (await needsSecondStep(user.id)) {
          // The count is NOT cleared: were it cleared here, each right
          // password would give five more guesses at the second step.
          return beginSecondStep(user.id, 'password', input.deviceName);
        }
        await passwordAttempts.clear(user.id);
        return signedIn(
          await startSession(user.id, 'password', input.deviceName),
        );
      }),
    );
  };

  const requestSignInCode: Sessions['requestSignInCode'] = async (input) => {
    const identifier = parseIdentifier(input.identifier);
    if (!identifier.ok) throw identifier.error;
    const user = await unitOfWork.run(() =>
      users.findByIdentifier(identifier.value),
    );
    if (!user || !canSignIn(user) || !verifiedHolding(user, identifier.value)) {
      return pretendSend(identifier.value, input.channel);
    }
    return issueCode(user, identifier.value, 'login', input.channel);
  };

  const signInWithCode: Sessions['signInWithCode'] = async (input) => {
    const identifier = parseIdentifier(input.identifier);
    if (!identifier.ok) throw identifier.error;
    const user = await unitOfWork.run(() =>
      users.findByIdentifier(identifier.value),
    );
    if (!user || !canSignIn(user) || !verifiedHolding(user, identifier.value)) {
      throw expiredCode();
    }
    let result: SignInResult | undefined;
    // The session, or the second step, starts in the same unit of work that
    // uses the code up: a code can never be spent for nothing, nor twice.
    await redeemCode(user, identifier.value, 'login', input.code, async () => {
      result = (await needsSecondStep(user.id))
        ? await beginSecondStep(user.id, 'otp', input.deviceName)
        : signedIn(await startSession(user.id, 'otp', input.deviceName));
    });
    if (!result) throw expiredCode();
    return withSetup(result);
  };

  type SecondStepOutcome =
    | { kind: 'signed_in'; tokens: SessionTokens }
    | { kind: 'expired' }
    | { kind: 'locked'; retryAfterSeconds: number }
    | { kind: 'wrong'; attemptsLeft: number };

  const finishSignIn: Sessions['finishSignIn'] = async (input) => {
    if (!looksLikeToken(input.token)) throw secondStepExpired();
    if (typeof input.code !== 'string') {
      throw identityFailure(
        IDENTITY_ERRORS.SECOND_STEP_INVALID,
        'Give a code from the authenticator app, or a backup code.',
      );
    }
    const tokenHash = tokenCodec.hash(input.token);
    const code = input.code;

    // One unit of work that raises nothing, so the count of a wrong code is
    // kept. The pending sign-in's row is locked first: two answers to one
    // second step are judged one after the other.
    const outcome = await unitOfWork.run(
      async (): Promise<SecondStepOutcome> => {
        const pending = await pendingSignIns.findByTokenHash(tokenHash);
        if (!pending) return { kind: 'expired' };
        const now = clock.now();
        const user = await users.findById(pending.userId);
        if (
          judgePendingSignIn(pending, now) !== 'live' ||
          !user ||
          !canSignIn(user) ||
          authenticators === null
        ) {
          await pendingSignIns.remove(pending.id);
          return { kind: 'expired' };
        }

        // Counted before the code is checked, as a password is.
        const place = judgePasswordAttempt(
          await passwordAttempts.read(user.id),
          now,
        );
        if (!place.allowed) {
          return { kind: 'locked', retryAfterSeconds: place.retryAfterSeconds };
        }
        await passwordAttempts.save(user.id, place.next);

        const secondStep = secondStepMethodOf(code);
        if (!(await authenticators.prove({ userId: user.id, code }))) {
          await pendingSignIns.recordCheck(pending.id);
          await audit?.record(user.id, {
            actorUserId: null,
            action: 'login_failed',
            entityType: 'core.user',
            entityId: user.id,
            details: {
              method: pending.method,
              secondStep,
              locked: place.next.lockedUntil !== null,
            },
          });
          return {
            kind: 'wrong',
            attemptsLeft: Math.max(
              0,
              PENDING_SIGN_IN_RULES.maxChecks - pending.checks - 1,
            ),
          };
        }

        await pendingSignIns.remove(pending.id);
        await passwordAttempts.clear(user.id);
        return {
          kind: 'signed_in',
          tokens: await startSession(
            user.id,
            pending.method,
            pending.deviceName,
            secondStep,
          ),
        };
      },
    );

    switch (outcome.kind) {
      case 'signed_in':
        // A code from the app or a backup code is a strong factor.
        await options.afterStrongSignIn?.(outcome.tokens.userId);
        return outcome.tokens;
      case 'locked':
        throw accountLocked(outcome.retryAfterSeconds);
      case 'wrong':
        throw identityFailure(
          IDENTITY_ERRORS.SECOND_STEP_INVALID,
          'That code is not right.',
          { attemptsLeft: outcome.attemptsLeft },
        );
      default:
        throw secondStepExpired();
    }
  };

  const refresh: Sessions['refresh'] = async (input) => {
    if (!looksLikeToken(input.refreshToken)) throw sessionInvalid();
    const refreshHash = tokenCodec.hash(input.refreshToken);

    // The unit of work returns what happened and the error is raised after
    // it commits. Ending a session on reuse must not be rolled back by the
    // very error that reports it.
    const result = await unitOfWork.run(
      async (): Promise<SessionTokens | null> => {
        const found = await sessions.findByRefreshHash(refreshHash);
        if (!found) return null;
        const { pair, session } = found;
        const successor =
          pair.rotatedAt === null
            ? null
            : await sessions.findSuccessor(pair.id);
        const now = clock.now();
        const verdict = judgeRefresh(pair, session, successor, now);

        if (verdict.outcome === 'invalid') return null;
        if (verdict.outcome === 'reuse') {
          const ended = await sessions.revoke(
            session.id,
            now.toISOString(),
            'reuse_detected',
          );
          if (ended) {
            await audit?.record(session.userId, {
              actorUserId: null,
              action: 'logout',
              entityType: 'core.session',
              entityId: session.id,
              details: { reason: 'reuse_detected' },
            });
          }
          return null;
        }
        // A suspended or deleted person does not get a new pair.
        const user = await users.findById(session.userId);
        if (!user || !canSignIn(user)) return null;

        await sessions.retirePair(
          verdict.outcome === 'retry' ? verdict.replaceId : pair.id,
          now.toISOString(),
        );
        const next = mintPair(session, pair.id, now);
        await sessions.addPair(next.pair);
        await sessions.touch(session.id, now.toISOString());
        return next.tokens;
      },
    );
    if (!result) throw sessionInvalid();
    return result;
  };

  const authenticate: Sessions['authenticate'] = async (input) => {
    if (!looksLikeToken(input.accessToken)) throw sessionInvalid();
    const accessHash = tokenCodec.hash(input.accessToken);
    const result = await unitOfWork.run(async () => {
      const found = await sessions.findByAccessHash(accessHash);
      if (!found) return null;
      if (!isAccessLive(found.pair, found.session, clock.now().toISOString())) {
        return null;
      }
      const user = await users.findById(found.session.userId);
      return user && canSignIn(user) ? found : null;
    });
    if (!result) throw sessionInvalid();
    return {
      userId: result.session.userId,
      sessionId: result.session.id,
      method: result.session.method,
      signedInAt: result.session.createdAt,
      accessExpiresAt: result.pair.accessExpiresAt,
      setupOnly: await strongFactors.isSetupOnly(result.session.userId),
    };
  };

  const signOut: Sessions['signOut'] = async (input) => {
    await unitOfWork.run(async () => {
      const session = await sessions.findById(input.sessionId);
      // Someone else's session is treated like one that does not exist.
      if (!session || session.userId !== input.userId) return;
      const ended = await sessions.revoke(
        session.id,
        clock.now().toISOString(),
        'signed_out',
      );
      if (ended) {
        await audit?.record(session.userId, {
          actorUserId: session.userId,
          action: 'logout',
          entityType: 'core.session',
          entityId: session.id,
          details: { reason: 'signed_out' },
        });
      }
    });
  };

  const signOutEverywhere: Sessions['signOutEverywhere'] = async (input) => ({
    ended: await unitOfWork.run(async () => {
      const ended = await sessions.revokeAllForUser(
        input.userId,
        clock.now().toISOString(),
        'signed_out_everywhere',
        input.exceptSessionId ?? null,
      );
      if (ended > 0) {
        await audit?.record(input.userId, {
          actorUserId: input.userId,
          action: 'logout',
          entityType: 'core.user',
          entityId: input.userId,
          details: { reason: 'signed_out_everywhere', sessionsEnded: ended },
        });
      }
      return ended;
    }),
  });

  const listSessions: Sessions['listSessions'] = async (input) => {
    const live = await unitOfWork.run(() =>
      sessions.listLiveForUser(input.userId, clock.now().toISOString()),
    );
    return live.map((session) => ({
      id: session.id,
      method: session.method,
      secondStep: session.secondStep,
      deviceName: session.deviceName,
      createdAt: session.createdAt,
      lastUsedAt: session.lastUsedAt,
      current: session.id === (input.currentSessionId ?? null),
    }));
  };

  return {
    signInWithPassword,
    requestSignInCode,
    signInWithCode,
    finishSignIn,
    refresh,
    authenticate,
    signOut,
    signOutEverywhere,
    listSessions,
  };
};
