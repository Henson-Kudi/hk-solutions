import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { IDENTITY_ERRORS } from './errors';
import { judgeAttempt, type AttemptVerdict, type Attempts } from './session';

/**
 * The approval PIN, and "step-up" approval on a shared device.
 *
 * A cashier's till sometimes needs a yes from someone with more access: a
 * discount above the cashier's limit, a void. The person who can say yes
 * walks over and types their PIN on the cashier's device. Nobody signs out
 * and nobody signs in: the cashier's session carries on, and the action is
 * recorded as approved by the other person.
 *
 * The PIN is not a way to sign in. It is a member's own secret for one
 * business, set by the member, and it is worth only what that member's role
 * allows.
 */
export const PIN_RULES = {
  /** A PIN is exactly this many digits. */
  length: 6,
  /** Wrong PINs in a row that lock approvals, per device and per approver. */
  maxAttempts: 5,
  /** How long the lock lasts. */
  lockSeconds: 15 * 60,
  /** Attempts older than this no longer count. */
  windowSeconds: 15 * 60,
  /**
   * A device that has not received the business's members and PINs for this
   * long may not approve offline: someone removed a month ago could still
   * approve on it.
   */
  staleAfterDays: 30,
  /**
   * A PIN can be replaced without the current one only this soon after
   * signing in.
   */
  freshSignInSeconds: 10 * 60,
  deviceIdMaxLength: 64,
} as const;

/** A member's PIN in one business, as stored. The PIN itself never is. */
export interface MemberPin {
  membershipId: string;
  /** The slow hash of the PIN, with its own salt and parameters. */
  hash: string;
  /** Goes up by one each time the PIN is set. */
  version: number;
  /** ISO 8601 instant it was last set. */
  setAt: string;
}

/** A yes given on a shared device. */
export interface StepUpApproval {
  /** Who approved. */
  approverUserId: string;
  approverMembershipId: string;
  /** Who asked: the person signed in on the device. */
  requestedBy: string;
  /** What was approved: one permission, in one branch or in all. */
  permission: string;
  branchId: string | null;
  deviceId: string;
  /** ISO 8601 instant. */
  approvedAt: string;
}

const fail = (code: string, message: string): DomainError =>
  new DomainError(code, message);

const DIGITS = /^[0-9]+$/;

/** Whether the text has the shape of a PIN: six digits, nothing else. */
export const isPinFormat = (input: unknown): input is string =>
  typeof input === 'string' &&
  input.length === PIN_RULES.length &&
  DIGITS.test(input);

/** True for 111111, and for a straight run up or down such as 123456 or 987654. */
const isGuessable = (pin: string): boolean => {
  const digits = Array.from(pin, Number);
  const steps = digits.slice(1).map((digit, index) => {
    const previous = digits[index] as number;
    return digit - previous;
  });
  return (
    steps.every((step) => step === 0) ||
    steps.every((step) => step === 1) ||
    steps.every((step) => step === -1)
  );
};

/**
 * Checks a PIN someone wants to set: six digits, and not one of the few
 * everyone tries first.
 */
export const parseNewPin = (input: unknown): Result<string> => {
  if (!isPinFormat(input)) {
    return err(fail(IDENTITY_ERRORS.PIN_FORMAT, 'A PIN is six digits.'));
  }
  if (isGuessable(input)) {
    return err(
      fail(
        IDENTITY_ERRORS.PIN_WEAK,
        'Choose a PIN that is not one repeated digit or a run such as 123456.',
      ),
    );
  }
  return ok(input);
};

const DEVICE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** The id a device gives itself: letters, digits, "-" and "_", at most 64. */
export const parseDeviceId = (input: unknown): Result<string> =>
  typeof input === 'string' &&
  input.length <= PIN_RULES.deviceIdMaxLength &&
  DEVICE_ID.test(input)
    ? ok(input)
    : err(
        fail(
          IDENTITY_ERRORS.DEVICE_INVALID,
          'The device did not say which device it is.',
        ),
      );

/**
 * Whether a device's copy of the members and PINs is too old to approve
 * with. `syncedAt` is when the device last received them. The last instant
 * of the thirtieth day still counts.
 */
export const credentialsAreStale = (syncedAt: string, now: string): boolean =>
  Date.parse(now) - Date.parse(syncedAt) >
  PIN_RULES.staleAfterDays * 24 * 60 * 60 * 1000;

/**
 * Whether a session is fresh enough to replace a PIN without the current
 * one. A sign-in time in the future is not fresh: it is wrong.
 */
export const signedInRecently = (signedInAt: string, now: string): boolean => {
  const age = Date.parse(now) - Date.parse(signedInAt);
  return age >= 0 && age <= PIN_RULES.freshSignInSeconds * 1000;
};

/**
 * Decides whether a PIN may be checked now, and what the count becomes. As
 * with passwords, the attempt is counted BEFORE the PIN is checked, and a
 * right PIN clears the count.
 */
export const judgePinAttempt = (state: Attempts, now: Date): AttemptVerdict =>
  judgeAttempt(state, now, PIN_RULES);

/** How many more wrong PINs are allowed before the lock. */
export const pinAttemptsLeft = (state: Attempts): number =>
  Math.max(0, PIN_RULES.maxAttempts - state.count);

/** Two counts are kept for each attempt: one for the device, one for the approver. */
export type StepUpSubject =
  | { kind: 'device'; id: string }
  | { kind: 'member'; id: string };
