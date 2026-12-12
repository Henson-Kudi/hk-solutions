import type { Messenger } from '@hk/core/comms/application';
import {
  ACTION_STEP_UP_RULES,
  IDENTITY_ERRORS,
  OTP_RULES,
  STEP_UP_LOCKOUT_RULES,
  canSignIn,
  channelsFor,
  constantTimeEqual,
  isOtpCode,
  isStepUpStartUsable,
  judgeAttempt,
  maskIdentifier,
  stepUpStartExpiry,
  strongestFactor,
  type StepUpFactor,
  type StepUpStart,
  type User,
} from '@hk/core/identity/domain';
import type { Clock } from '@hk/platform/universal';
import {
  stepUpCodeMessage,
  type StepUpRequest,
  type StepUpSummarizer,
} from './action-step-up-messages';
import { identityFailure, type CodeSent } from './otp-flow';
import type { Authenticators } from './authenticators';
import type { Passkeys } from './passkeys';
import type {
  AccountAudit,
  BusinessStepUpTrail,
  IdentityUnitOfWork,
  OtpCodec,
  PasswordHasher,
  RequestFingerprint,
  StepUpAuditEvent,
  StepUpLockoutRepository,
  StepUpStartRepository,
  StepUpTokenIssuer,
  UserRepository,
} from './ports';

/**
 * Step-up for sensitive actions (ADR 0086).
 *
 * `start` checks the action and its request, takes the request's
 * fingerprint, writes what will happen in the person's words, and opens the
 * strongest proof the person has. `verify` checks the proof and signs a token
 * for exactly that request, in that session.
 */
export const ACTION_STEP_UP_USE_CASES = {
  start: { name: 'core.identity.start_step_up', offline: false },
  verify: { name: 'core.identity.verify_step_up', offline: false },
} as const;

/** An action that needs a step-up, as core knows it. */
export interface StepUpActionRule {
  readonly action: string;
  readonly service: string;
  readonly method: string;
  readonly route: string;
  /** Whether the action is on the person's account or in a business. */
  readonly scope: 'account' | 'business';
  /** For a business action: the permission its route requires. */
  readonly permission: string | null;
  /** Whether the request fits the action. */
  accepts(request: StepUpRequest): boolean;
  summarize: StepUpSummarizer;
}

/** What a person may do in a business now, or null when they are no member. */
export type BusinessPermissions = (input: {
  userId: string;
  businessId: string;
}) => Promise<readonly string[] | null>;

export interface ActionStepUpOptions {
  users: UserRepository;
  starts: StepUpStartRepository;
  lockouts: StepUpLockoutRepository;
  unitOfWork: IdentityUnitOfWork;
  /** Null when passkeys are off (ADR 0085): nobody can have one then. */
  passkeys: Passkeys | null;
  /** The authenticator app (ADR 0087); null where it is not built in. */
  authenticators: Pick<Authenticators, 'hasAuthenticator' | 'prove'> | null;
  passwordHasher: PasswordHasher;
  otpCodec: OtpCodec;
  messenger: Messenger;
  clock: Clock;
  newId: () => string;
  appName: string;
  fingerprint: RequestFingerprint;
  tokens: StepUpTokenIssuer;
  rules: readonly StepUpActionRule[];
  /** Needed once a business action is registered. */
  permissionsIn?: BusinessPermissions;
  audit?: AccountAudit;
  /** Needed once a business action is registered, as permissionsIn is. */
  businessTrail?: BusinessStepUpTrail;
}

export interface StepUpBegun {
  stepUpId: string;
  action: string;
  summary: string;
  factor: StepUpFactor;
  /** For a passkey: the options for the device. */
  passkey: Readonly<Record<string, unknown>> | null;
  /** For a code: where it went. */
  codeSent: CodeSent | null;
  expiresAt: string;
}

export type StepUpProof =
  | { factor: 'passkey'; response: unknown }
  /** A code from the authenticator app, or a backup code (ADR 0087). */
  | { factor: 'authenticator'; code: string }
  | { factor: 'password_and_code'; password: string; code: string }
  | { factor: 'code'; code: string };

export interface ActionStepUp {
  start(input: {
    userId: string;
    sessionId: string;
    action: string;
    businessId: string | null;
    idempotencyKey: string;
    request: StepUpRequest;
  }): Promise<StepUpBegun>;
  verify(input: {
    userId: string;
    sessionId: string;
    stepUpId: string;
    proof: StepUpProof;
  }): Promise<{ token: string; expiresAt: string }>;
}

const unknownAction = () =>
  identityFailure(
    IDENTITY_ERRORS.STEP_UP_ACTION_UNKNOWN,
    'No action of that name needs a confirmation.',
  );
const requestInvalid = () =>
  identityFailure(
    IDENTITY_ERRORS.STEP_UP_REQUEST_INVALID,
    'This request cannot be confirmed for that action.',
  );
const forbidden = () =>
  identityFailure(
    IDENTITY_ERRORS.STEP_UP_FORBIDDEN,
    'You cannot do this here.',
    undefined,
    'forbidden',
  );
const expired = () =>
  identityFailure(
    IDENTITY_ERRORS.STEP_UP_EXPIRED,
    'This confirmation is no longer open. Start again.',
    undefined,
    'conflict',
  );
const proofInvalid = (answersLeft: number) =>
  identityFailure(IDENTITY_ERRORS.STEP_UP_PROOF_INVALID, 'That is not right.', {
    answersLeft,
  });
const locked = (retryAfterSeconds: number) =>
  identityFailure(
    IDENTITY_ERRORS.STEP_UP_LOCKED,
    'Too many wrong answers. Try again later.',
    { retryAfterSeconds },
    'conflict',
  );

/** What a code is hashed with: it proves this start, and nothing else. */
const codeBinding = (start: Pick<StepUpStart, 'id' | 'userId'>): string =>
  `step-up|${start.userId}|${start.id}`;

export const createActionStepUp = (
  options: ActionStepUpOptions,
): ActionStepUp => {
  const { users, starts, lockouts, unitOfWork, clock, newId } = options;
  const rules = new Map(options.rules.map((rule) => [rule.action, rule]));

  if (
    options.rules.some((rule) => rule.scope === 'business') &&
    !(options.permissionsIn && options.businessTrail)
  ) {
    // Found when the service starts, not when someone first tries one.
    throw new Error(
      'A step-up action in a business needs permissionsIn and businessTrail.',
    );
  }

  const eventOf = (
    action: StepUpAuditEvent['action'],
    start: StepUpStart,
    details: StepUpAuditEvent['details'] = {},
  ): StepUpAuditEvent => ({
    actorUserId: start.userId,
    action,
    entityType: 'core.step_up',
    entityId: start.id,
    details: { action: start.action, factor: start.factor, ...details },
  });
  const record = async (
    userId: string,
    ...event: Parameters<typeof eventOf>
  ): Promise<void> => {
    await options.audit?.record(userId, eventOf(...event));
  };
  /**
   * The same step, in the trail of the business it is in (ADR 0086). After
   * the unit of work of the step: the two trails are in different ones.
   */
  const recordInBusiness = async (
    ...event: Parameters<typeof eventOf>
  ): Promise<void> => {
    const { userId, businessId } = event[1];
    if (businessId === null) return;
    await options.businessTrail?.record({
      userId,
      businessId,
      event: eventOf(...event),
    });
  };

  /** Sends the code of a start to the person's first verified address. */
  const sendCode = async (
    user: User,
    code: string,
    summary: string,
    expiresAt: string,
  ): Promise<CodeSent | null> => {
    const identifier = user.identifiers.find(
      (candidate) => candidate.verifiedAt !== null,
    );
    if (!identifier) return null;
    const messages = channelsFor(identifier.kind)
      .map((channel) =>
        stepUpCodeMessage({
          channel,
          identifier,
          code,
          summary,
          locale: user.locale,
          appName: options.appName,
          minutes: ACTION_STEP_UP_RULES.startTtlSeconds / 60,
        }),
      )
      .filter((message) => message !== null);
    const outcome = await options.messenger.sendFirst(messages, {
      onUnknown: 'continue',
    });
    if (!outcome.delivered) return null;
    return {
      kind: identifier.kind,
      destination: maskIdentifier(identifier),
      channel: outcome.receipt.channel,
      expiresAt,
    };
  };

  const start: ActionStepUp['start'] = async (input) => {
    const rule = rules.get(input.action);
    if (!rule) throw unknownAction();
    // A business action names its business; an account action names none.
    if ((rule.scope === 'business') !== (input.businessId !== null)) {
      throw requestInvalid();
    }
    const request: StepUpRequest = {
      params: input.request.params,
      query: input.request.query,
      body: input.request.body ?? null,
    };
    if (!rule.accepts(request)) throw requestInvalid();

    const user = await unitOfWork.run(() => users.findById(input.userId));
    if (!user || !canSignIn(user)) throw forbidden();

    // An early answer, not the real check: the route checks the permission
    // again when the action runs.
    if (input.businessId !== null) {
      const held = await options.permissionsIn?.({
        userId: input.userId,
        businessId: input.businessId,
      });
      if (
        !held ||
        (rule.permission !== null && !held.includes(rule.permission))
      ) {
        throw forbidden();
      }
    }

    const summary = await rule.summarize({
      userId: user.id,
      businessId: input.businessId,
      request,
      locale: user.locale,
    });
    const hasPasskey =
      options.passkeys !== null &&
      (await options.passkeys.hasPasskey({ userId: user.id }));
    const hasAuthenticator =
      options.authenticators !== null &&
      (await options.authenticators.hasAuthenticator({ userId: user.id }));
    const factor = strongestFactor({
      hasPasskey,
      hasAuthenticator,
      hasPassword: user.hasPassword,
    });

    const now = clock.now();
    const id = newId();
    const expiresAt = stepUpStartExpiry(now);
    const ceremony =
      factor === 'passkey' && options.passkeys
        ? await options.passkeys.beginProof({ userId: user.id })
        : null;
    // A code is sent only for the factors that take one.
    const code =
      factor === 'password_and_code' || factor === 'code'
        ? options.otpCodec.generate()
        : null;
    const begun: StepUpStart = {
      id,
      userId: user.id,
      sessionId: input.sessionId,
      businessId: input.businessId,
      action: rule.action,
      service: rule.service,
      requestHash: options.fingerprint(`${rule.method} ${rule.route}`, request),
      idempotencyKey: input.idempotencyKey,
      factor,
      passkeyChallenge: ceremony?.challenge ?? null,
      codeHash:
        code === null
          ? null
          : options.otpCodec.hash(code, codeBinding({ id, userId: user.id })),
      answers: 0,
      createdAt: now.toISOString(),
      expiresAt,
    };
    await unitOfWork.run(async () => {
      if (code !== null) {
        // A code costs a message: as many as any other code allows.
        const since = new Date(
          now.getTime() - OTP_RULES.resendWindowSeconds * 1000,
        ).toISOString();
        if (
          (await starts.codeStartsSince(user.id, since)) >=
          OTP_RULES.resendMaxPerWindow
        ) {
          throw identityFailure(
            IDENTITY_ERRORS.OTP_RESEND_LIMIT,
            'Too many codes were sent. Wait before asking for another.',
            { retryAfterSeconds: OTP_RULES.resendWindowSeconds },
            'conflict',
          );
        }
      }
      // Starting one more ends the oldest: nobody fills the table.
      await starts.keepNewest(
        user.id,
        ACTION_STEP_UP_RULES.maxOpenPerPerson - 1,
      );
      await starts.create(begun);
      await record(user.id, 'create', begun);
    });
    await recordInBusiness('create', begun);

    let codeSent: CodeSent | null = null;
    if (code !== null) {
      // Sent after the transaction: a transaction must not wait on a provider.
      codeSent = await sendCode(user, code, summary, expiresAt);
      if (codeSent === null) {
        await unitOfWork.run(() => starts.remove(id));
        throw identityFailure(
          IDENTITY_ERRORS.OTP_DELIVERY_FAILED,
          'The code could not be sent. Try again.',
          undefined,
          'conflict',
        );
      }
    }
    return {
      stepUpId: id,
      action: rule.action,
      summary,
      factor,
      passkey: ceremony?.options ?? null,
      codeSent,
      expiresAt,
    };
  };

  /** Whether the proof is right. Slow work: runs outside any transaction. */
  const proves = async (
    begun: StepUpStart,
    proof: StepUpProof,
  ): Promise<boolean> => {
    if (proof.factor === 'passkey') {
      if (!options.passkeys || begun.passkeyChallenge === null) return false;
      try {
        await options.passkeys.checkProof({
          userId: begun.userId,
          challenge: begun.passkeyChallenge,
          response: proof.response,
        });
        return true;
      } catch {
        return false;
      }
    }
    if (proof.factor === 'authenticator') {
      return (
        options.authenticators !== null &&
        (await options.authenticators.prove({
          userId: begun.userId,
          code: proof.code,
        }))
      );
    }
    const codeRight =
      begun.codeHash !== null &&
      isOtpCode(proof.code) &&
      constantTimeEqual(
        begun.codeHash,
        options.otpCodec.hash(proof.code, codeBinding(begun)),
      );
    if (proof.factor === 'code') return codeRight;
    // Both are checked, whatever the first gives: the time taken does not
    // tell which one was wrong.
    const hash = await unitOfWork.run(() => users.passwordHashOf(begun.userId));
    const passwordRight =
      hash !== null &&
      (await options.passwordHasher.verify(proof.password, hash));
    return codeRight && passwordRight;
  };

  const verify: ActionStepUp['verify'] = async (input) => {
    if (typeof input.stepUpId !== 'string' || input.stepUpId.length > 100) {
      throw expired();
    }
    // 1. The answer is counted, in a unit of work that commits, before the
    //    proof is looked at: guesses that arrive together each take a place.
    const counted = await unitOfWork.run(async () => {
      const now = clock.now();
      const begun = await starts.find(input.stepUpId);
      if (
        !isStepUpStartUsable(
          begun,
          input.userId,
          input.sessionId,
          now.toISOString(),
        )
      ) {
        return { outcome: 'expired' } as const;
      }
      // Never the person's choice: the server asked for the strongest.
      if (input.proof.factor !== begun.factor) {
        return { outcome: 'mismatch' } as const;
      }
      const verdict = judgeAttempt(
        await lockouts.read(input.userId),
        now,
        STEP_UP_LOCKOUT_RULES,
      );
      if (!verdict.allowed) {
        return {
          outcome: 'locked',
          retryAfterSeconds: verdict.retryAfterSeconds,
        } as const;
      }
      await lockouts.save(input.userId, verdict.next);
      const answers = begun.answers + 1;
      await starts.recordAnswer(begun.id, answers);
      return { outcome: 'check', begun, answers } as const;
    });
    if (counted.outcome === 'expired') throw expired();
    if (counted.outcome === 'mismatch') {
      throw identityFailure(
        IDENTITY_ERRORS.STEP_UP_FACTOR_MISMATCH,
        'Confirm it the way you were asked.',
      );
    }
    if (counted.outcome === 'locked') {
      throw locked(counted.retryAfterSeconds);
    }

    const { begun, answers } = counted;
    // 2. The proof itself, outside any transaction.
    const right = await proves(begun, input.proof);

    if (!right) {
      // A passkey's challenge is used up by its one try; so is the last
      // answer a start allows.
      const ended =
        begun.factor === 'passkey' ||
        answers >= ACTION_STEP_UP_RULES.maxAnswers;
      await unitOfWork.run(async () => {
        if (ended) await starts.remove(begun.id);
        await record(input.userId, 'reject', begun, { answers });
      });
      await recordInBusiness('reject', begun, { answers });
      throw proofInvalid(ended ? 0 : ACTION_STEP_UP_RULES.maxAnswers - answers);
    }

    // 3. Used up, and the person's count cleared, together. Two right
    //    answers sent together: only one finds the start still there.
    const won = await unitOfWork.run(async () => {
      if (!(await starts.remove(begun.id))) return false;
      await lockouts.save(input.userId, {
        count: 0,
        lastAttemptAt: null,
        lockedUntil: null,
      });
      await record(input.userId, 'approve', begun);
      return true;
    });
    if (!won) throw expired();
    // Before the token: no business action is confirmed without a line.
    await recordInBusiness('approve', begun);

    return options.tokens.issue({
      stepUpId: begun.id,
      userId: begun.userId,
      sessionId: begun.sessionId,
      businessId: begun.businessId,
      action: begun.action,
      service: begun.service,
      requestHash: begun.requestHash,
      idempotencyKey: begun.idempotencyKey,
    });
  };

  return { start, verify };
};
