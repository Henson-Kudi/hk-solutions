import { DomainError, type DomainErrorKind } from '@hk/platform/universal';

/**
 * Error codes of HK's staff accounts (ADR 0120). Each is a stable
 * identifier the admin website branches on and translates.
 */
export const STAFF_ERRORS = {
  /**
   * Wrong email or password, an unknown one, or a staff member who may not
   * sign in. One code for all, so nobody learns who is staff.
   */
  CREDENTIALS_INVALID: 'STAFF_CREDENTIALS_INVALID',
  /** The authenticator or backup code is wrong. */
  CODE_INVALID: 'STAFF_CODE_INVALID',
  /** Too many wrong passwords or codes: wait. Details give the seconds. */
  LOCKED: 'STAFF_LOCKED',
  /** The sign-in, the invitation or the session is unknown, used or past its time. */
  TOKEN_INVALID: 'STAFF_TOKEN_INVALID',
  /** The staff member may not do this. */
  ACCESS_DENIED: 'STAFF_ACCESS_DENIED',
  EMAIL_INVALID: 'STAFF_EMAIL_INVALID',
  NAME_INVALID: 'STAFF_NAME_INVALID',
  /** The password does not meet the rules. Details say which. */
  PASSWORD_WEAK: 'STAFF_PASSWORD_WEAK',
  /** The email is staff already, or has an open invitation. */
  EMAIL_TAKEN: 'STAFF_EMAIL_TAKEN',
  ROLE_NAME_INVALID: 'STAFF_ROLE_NAME_INVALID',
  /** Another role has this name. */
  ROLE_NAME_TAKEN: 'STAFF_ROLE_NAME_TAKEN',
  /** A permission that is not a platform permission. */
  ROLE_PERMISSION_UNKNOWN: 'STAFF_ROLE_PERMISSION_UNKNOWN',
  ROLE_NOT_FOUND: 'STAFF_ROLE_NOT_FOUND',
  /** "HK administrator" is never changed or deleted. */
  ROLE_LOCKED: 'STAFF_ROLE_LOCKED',
  /** A role someone holds, or is invited with, is not deleted. */
  ROLE_IN_USE: 'STAFF_ROLE_IN_USE',
  /**
   * The role or change gives a permission its maker does not hold. Details
   * count them.
   */
  BEYOND_OWN_ACCESS: 'STAFF_BEYOND_OWN_ACCESS',
  STAFF_NOT_FOUND: 'STAFF_NOT_FOUND',
  INVITE_NOT_FOUND: 'STAFF_INVITE_NOT_FOUND',
  /**
   * The invitation's email could not be sent, for certain. The invitation
   * is revoked, so the same email can be invited again at once.
   */
  INVITE_NOT_SENT: 'STAFF_INVITE_NOT_SENT',
  /**
   * The change cannot be made: on oneself, on the last administrator, or
   * nothing would change. Details give the reason.
   */
  CHANGE_REFUSED: 'STAFF_CHANGE_REFUSED',
  /** The first administrator is made only while there is no staff at all. */
  ALREADY_STARTED: 'STAFF_ALREADY_STARTED',
  /** Someone else changed it first. Read it again and retry. */
  CHANGED_MEANWHILE: 'STAFF_CHANGED_MEANWHILE',
} as const;

export type StaffErrorCode = (typeof STAFF_ERRORS)[keyof typeof STAFF_ERRORS];

export const staffFailure = (
  code: StaffErrorCode,
  message: string,
  kind: DomainErrorKind = 'validation',
  details?: Record<string, string | number | boolean | null>,
): DomainError =>
  new DomainError(code, message, details ? { kind, details } : { kind });
