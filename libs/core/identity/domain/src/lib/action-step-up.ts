import type { AttemptRules } from './session';

/**
 * Step-up for sensitive actions (ADR 0086): a person proves again that it
 * is them, for one action with one request, and receives a token for that
 * and nothing else.
 *
 * Not to be confused with the approval PIN of ADR 0022 (`pin.ts`), where a
 * manager approves on a cashier's till. That becomes the "another person
 * proves it" use of this mechanism when the till work builds it.
 */

export const ACTION_STEP_UP_RULES = {
  /** How long a person has to prove it, once started. */
  startTtlSeconds: 5 * 60,
  /** Wrong answers to one start before it ends. */
  maxAnswers: 5,
  /** Starts a person may have waiting; starting one more ends the oldest. */
  maxOpenPerPerson: 5,
} as const;

/**
 * Wrong answers counted for the person, across their starts: five in
 * fifteen minutes lock step-up for fifteen (ADR 0086).
 */
export const STEP_UP_LOCKOUT_RULES: AttemptRules = {
  maxAttempts: 5,
  lockSeconds: 15 * 60,
  windowSeconds: 15 * 60,
};

/** How a person proves it, strongest first. Never their choice: the server's. */
export const STEP_UP_FACTORS = [
  'passkey',
  /** A code from the authenticator app, or a backup code (ADR 0087). */
  'authenticator',
  'password_and_code',
  'code',
] as const;
export type StepUpFactor = (typeof STEP_UP_FACTORS)[number];

/** A step-up that has been started and not yet proved. */
export interface StepUpStart {
  readonly id: string;
  readonly userId: string;
  /** The session it was started in. Only that session may prove it. */
  readonly sessionId: string;
  /** The business of the action, or null for an action on the account. */
  readonly businessId: string | null;
  readonly action: string;
  /** The service that runs the action. */
  readonly service: string;
  /** The fingerprint of the action's request (ADR 0086). */
  readonly requestHash: string;
  readonly idempotencyKey: string;
  readonly factor: StepUpFactor;
  /**
   * For a passkey: the random challenge it must sign, in URL-safe base64.
   * Not a secret: the device is sent it. Used up with the start.
   */
  readonly passkeyChallenge: string | null;
  /** For a code: its keyed hash, never the code. */
  readonly codeHash: string | null;
  /** Wrong answers so far. */
  readonly answers: number;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export const stepUpStartExpiry = (now: Date): string =>
  new Date(
    now.getTime() + ACTION_STEP_UP_RULES.startTtlSeconds * 1000,
  ).toISOString();

/**
 * Whether a start may be proved now, by this person in this session. `now`
 * is an ISO 8601 instant.
 */
export const isStepUpStartUsable = (
  start: StepUpStart | null,
  userId: string,
  sessionId: string,
  now: string,
): start is StepUpStart =>
  start !== null &&
  start.userId === userId &&
  start.sessionId === sessionId &&
  start.expiresAt > now &&
  start.answers < ACTION_STEP_UP_RULES.maxAnswers;

/**
 * The strongest way this person can prove it (ADR 0086, ADR 0087). A person
 * who has a passkey must use it, and one with an authenticator must use that:
 * an attacker holding their session does not get to choose the password
 * instead.
 */
export const strongestFactor = (person: {
  hasPasskey: boolean;
  hasAuthenticator: boolean;
  hasPassword: boolean;
}): StepUpFactor =>
  person.hasPasskey
    ? 'passkey'
    : person.hasAuthenticator
      ? 'authenticator'
      : person.hasPassword
        ? 'password_and_code'
        : 'code';
