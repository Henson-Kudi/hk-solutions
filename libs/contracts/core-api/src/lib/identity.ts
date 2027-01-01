import { z } from 'zod';

/**
 * Signing up and signing in: core's routes for a person with no session
 * yet (ADR 0079, ADR 0080).
 *
 * They are all under /auth, a prefix of the `public` kind: the gateway
 * forwards them with a service token of its own, and counts the client's
 * address against the stricter public limit. A client reaches them at
 * /v1/auth/....
 *
 * No answer says whether a phone number or email has an account: an
 * identifier nobody holds gets the answer a real one would.
 */
export const AUTH_PREFIX = '/auth';

export const CORE_AUTH_ROUTES = {
  signUp: '/auth/sign-up',
  verifyCode: '/auth/verify-code',
  resendCode: '/auth/resend-code',
  signInWithPassword: '/auth/sign-in/password',
  requestSignInCode: '/auth/sign-in-code',
  signInWithCode: '/auth/sign-in/code',
  /**
   * The second step of a sign-in, for a person with an authenticator: a
   * code from the app or a backup code (ADR 0087, ADR 0088).
   */
  finishSignIn: '/auth/sign-in/second-step',
  refresh: '/auth/refresh',
  requestPasswordReset: '/auth/password-reset-code',
  resetPassword: '/auth/password-reset',
  /** What an invite link offers, before signing in (ADR 0084). */
  previewInvite: '/auth/invite',
  /** Starts a passkey sign-in: the options for the device (ADR 0085). */
  passkeySignInOptions: '/auth/sign-in/passkey-options',
  /** Signs in with the device's answer to them. */
  signInWithPasskey: '/auth/sign-in/passkey',
  /**
   * Tier 2 recovery (ADR 0087, ADR 0090), for a person who lost every
   * passkey and their authenticator: a code, to start or to complete.
   */
  requestRecoveryCode: '/auth/recovery/code',
  /** Starts a recovery with the code: the wait begins. */
  startRecovery: '/auth/recovery',
  /** Completes it after the wait, with a fresh code. */
  completeRecovery: '/auth/recovery/complete',
  /** Cancels it with the token from a notice's link. */
  cancelRecovery: '/auth/recovery/cancel',
  /**
   * Cancels a change of phone number or email with the token from the
   * notice's link (ADR 0092): the old one comes back, every session ends.
   */
  cancelIdentifierChange: '/auth/identifier-change/cancel',
} as const;

/** Where a code may be sent. */
export const codeChannel = z.enum(['email', 'sms', 'whatsapp']);
export type CodeChannel = z.infer<typeof codeChannel>;

/**
 * The limits below only stop a request that is plainly not what a client
 * sends. Core checks each value itself, and its refusal says what is wrong:
 * a password of 200 characters is IDENTITY_PASSWORD_WEAK, not a bad request.
 */
/** A phone number in international form, or an email. */
const identifier = z.string().min(1).max(320);
/** Six digits, as core checks. */
const code = z.string().min(1).max(16);
const password = z.string().min(1).max(1024);
/** What the person calls the device: "Ada's phone". Optional. */
const deviceName = z.string().max(200).nullable().optional();
const channel = codeChannel.nullable().optional();

export const signUpRequest = z.strictObject({
  name: z.string().min(1).max(200),
  /** At least one of phone and email. */
  phone: identifier.nullable().optional(),
  email: identifier.nullable().optional(),
  /** Optional: a person may sign in with codes only. */
  password: password.nullable().optional(),
  /** "en" or "fr". Anything else is the default. */
  locale: z.string().max(35).nullable().optional(),
  /** How the person would like codes sent to their phone. */
  preferredChannel: channel,
});
export type SignUpRequest = z.infer<typeof signUpRequest>;

export const verifyCodeRequest = z.strictObject({
  identifier,
  code,
  /** For the session a completed sign-up starts (ADR 0133). */
  deviceName,
});
export type VerifyCodeRequest = z.infer<typeof verifyCodeRequest>;

/** Asks for a code: again at sign-up, to sign in, or to reset a password. */
export const codeRequest = z.strictObject({ identifier, channel });
export type CodeRequest = z.infer<typeof codeRequest>;

export const signInWithPasswordRequest = z.strictObject({
  identifier,
  password,
  deviceName,
});
export type SignInWithPasswordRequest = z.infer<
  typeof signInWithPasswordRequest
>;

export const signInWithCodeRequest = z.strictObject({
  identifier,
  code,
  deviceName,
});
export type SignInWithCodeRequest = z.infer<typeof signInWithCodeRequest>;

/**
 * The start of a passkey ceremony (ADR 0018, ADR 0085). `options` goes as
 * it is to navigator.credentials.create() or .get(), and the device's
 * answer comes back with `challengeId` before `expiresAt`.
 */
export const passkeyCeremony = z.object({
  challengeId: z.uuid(),
  options: z.record(z.string(), z.unknown()),
  /** ISO 8601. */
  expiresAt: z.string(),
});
export type PasskeyCeremony = z.infer<typeof passkeyCeremony>;

/**
 * What a device answered, as the browser or app gives it. Core checks it
 * all; here it need only be an object of a sensible size.
 */
export const passkeyResponse = z
  .record(z.string(), z.unknown())
  .refine(
    (value) => JSON.stringify(value).length <= 16_384,
    'is too large to be a passkey response',
  );

/**
 * The answer, 404, to every passkey route of a deployment that has passkeys
 * off: no domain is set for them (ADR 0085). A client hides its passkey
 * buttons.
 */
export const PASSKEYS_OFF = 'IDENTITY_PASSKEYS_OFF';

export const signInWithPasskeyRequest = z.strictObject({
  challengeId: z.uuid(),
  response: passkeyResponse,
  deviceName,
});
export type SignInWithPasskeyRequest = z.infer<typeof signInWithPasskeyRequest>;

export const refreshRequest = z.strictObject({
  refreshToken: z.string().min(1).max(512),
});
export type RefreshRequest = z.infer<typeof refreshRequest>;

/** A code from the authenticator app, or a backup code ("ABCDE-FGHJK"). */
const secondStepCode = z.string().min(1).max(40);

/** What a sign-in's second step may be given with (ADR 0088). */
export const secondStepMethod = z.enum(['authenticator', 'backup_code']);
export type SecondStepMethod = z.infer<typeof secondStepMethod>;

export const finishSignInRequest = z.strictObject({
  /** The token the first step answered with. */
  token: z.string().min(1).max(512),
  code: secondStepCode,
});
export type FinishSignInRequest = z.infer<typeof finishSignInRequest>;

export const resetPasswordRequest = z.strictObject({
  identifier,
  code,
  newPassword: password,
  /**
   * For a person with an authenticator: a code from the app or a backup
   * code. Without one their reset is refused with
   * IDENTITY_SECOND_STEP_REQUIRED, once the reset code is found right.
   */
  secondStepCode: secondStepCode.optional(),
});
export type ResetPasswordRequest = z.infer<typeof resetPasswordRequest>;

/** Where a code went, in a form safe to show: "+237•••••001". */
export const codeSent = z.object({
  kind: z.enum(['phone', 'email']),
  destination: z.string(),
  channel: codeChannel,
  /** ISO 8601. The code stops working after this. */
  expiresAt: z.string(),
});
export type CodeSent = z.infer<typeof codeSent>;

export const signedUp = z.object({
  userId: z.uuid(),
  codeSent,
});
export type SignedUp = z.infer<typeof signedUp>;

/**
 * A session's tokens. The access token goes in each request's
 * Authorization header; the refresh token only to /auth/refresh.
 */
export const sessionTokens = z.object({
  userId: z.uuid(),
  sessionId: z.uuid(),
  accessToken: z.string(),
  /** ISO 8601. */
  accessExpiresAt: z.string(),
  refreshToken: z.string(),
  /** ISO 8601. */
  refreshExpiresAt: z.string(),
});
export type SessionTokens = z.infer<typeof sessionTokens>;

/**
 * What verifying a sign-up code answers (ADR 0133). Once nothing is left to
 * verify, the person is signed in, as a sign-in code would: `signed_in`, or
 * `setup_required` (ADR 0094). `verified` has no session: the person signs
 * in as usual, with the second step when they have an authenticator.
 * `complete` and `codeSent` are kept for the clients that read them.
 */
export const codeVerified = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('next_code'),
    userId: z.uuid(),
    complete: z.literal(false),
    /** The next code: another phone number or email needs verifying. */
    codeSent,
  }),
  sessionTokens.extend({
    outcome: z.literal('signed_in'),
    complete: z.literal(true),
    codeSent: z.null(),
  }),
  sessionTokens.extend({
    outcome: z.literal('setup_required'),
    complete: z.literal(true),
    codeSent: z.null(),
  }),
  z.object({
    outcome: z.literal('verified'),
    userId: z.uuid(),
    complete: z.literal(true),
    codeSent: z.null(),
  }),
]);
export type CodeVerified = z.infer<typeof codeVerified>;

/**
 * What a sign-in answers (ADR 0088): a session, or, for a person with an
 * authenticator, the second step to take at /auth/sign-in/second-step
 * before `expiresAt`. The token works once and is a secret.
 *
 * `setup_required` is a session too, for someone who must have a passkey
 * or the authenticator app and has neither (ADR 0094): until one is set
 * up, it may only set one up or sign out.
 */
export const signInResult = z.discriminatedUnion('outcome', [
  sessionTokens.extend({ outcome: z.literal('signed_in') }),
  sessionTokens.extend({ outcome: z.literal('setup_required') }),
  z.object({
    outcome: z.literal('second_step'),
    secondStep: z.object({
      token: z.string(),
      /** ISO 8601. */
      expiresAt: z.string(),
      methods: z.array(secondStepMethod),
    }),
  }),
]);
export type SignInResult = z.infer<typeof signInResult>;

/** A recovery code, with the phone number or email it was sent to. */
export const recoveryCodeRequest = z.strictObject({ identifier, code });
export type RecoveryCodeRequest = z.infer<typeof recoveryCodeRequest>;

/** The token of a recovery notice's cancel link, from after its "#". */
export const cancelRecoveryRequest = z.strictObject({
  token: z.string().min(1).max(512),
});
export type CancelRecoveryRequest = z.infer<typeof cancelRecoveryRequest>;

/** The token of an identifier change notice's cancel link, from after its "#". */
export const cancelIdentifierChangeRequest = cancelRecoveryRequest;
export type CancelIdentifierChangeRequest = z.infer<
  typeof cancelIdentifierChangeRequest
>;

/** Sends a code to the phone number or email to add or change to (ADR 0092). */
export const identifierCodeRequest = z.strictObject({ identifier, channel });
export type IdentifierCodeRequest = z.infer<typeof identifierCodeRequest>;

/**
 * Adds or changes to that phone number or email, with its code. A step-up
 * action, `core.identifier.change`.
 */
export const changeIdentifierRequest = z.strictObject({ identifier, code });
export type ChangeIdentifierRequest = z.infer<typeof changeIdentifierRequest>;

/** A change of phone number or email, made (ADR 0092). */
export const identifierChangeView = z.object({
  changeId: z.uuid(),
  kind: z.enum(['phone', 'email']),
  /** The person had none of this kind before. */
  added: z.boolean(),
  /** ISO 8601. Until then the old one can cancel it. */
  settlesAt: z.string(),
});
export type IdentifierChangeView = z.infer<typeof identifierChangeView>;

/** A recovery under way (ADR 0090). */
export const recoveryView = z.object({
  recoveryId: z.uuid(),
  /** ISO 8601. It can be completed from then. */
  readyAt: z.string(),
  /** ISO 8601. It can no longer be completed from then. */
  expiresAt: z.string(),
});
export type RecoveryView = z.infer<typeof recoveryView>;

/**
 * A recovery completed: the authenticator, the backup codes and this many
 * passkeys were removed, and every session ended. The person signs in again.
 */
export const recoveryCompleted = z.object({
  removedPasskeys: z.number().int().min(0),
});
export type RecoveryCompleted = z.infer<typeof recoveryCompleted>;

/**
 * The refusals that mean "wait, then try again". They are answered 429,
 * with the seconds to wait in a Retry-After header (ADR 0080).
 */
export const WAIT_REFUSALS = [
  'IDENTITY_OTP_RESEND_TOO_SOON',
  'IDENTITY_OTP_RESEND_LIMIT',
  'IDENTITY_ACCOUNT_LOCKED',
  // An invite sent again too soon (ADR 0084).
  'IDENTITY_INVITE_RESEND_TOO_SOON',
  // Too many wrong answers to step-ups (ADR 0086).
  'IDENTITY_STEP_UP_LOCKED',
  // A recovery started again within a day of a cancel (ADR 0090).
  'IDENTITY_RECOVERY_BLOCKED',
] as const;
