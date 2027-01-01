/**
 * Error codes of the identity domain. Each is a stable identifier clients
 * branch on and translate.
 */
export const IDENTITY_ERRORS = {
  /** The phone number or email is not well formed. */
  IDENTIFIER_INVALID: 'IDENTITY_IDENTIFIER_INVALID',
  /** Sign-up with a phone number or email a verified account already has. */
  IDENTIFIER_TAKEN: 'IDENTITY_IDENTIFIER_TAKEN',
  /** Sign-up needs a phone number or an email. */
  IDENTIFIER_REQUIRED: 'IDENTITY_IDENTIFIER_REQUIRED',
  NAME_INVALID: 'IDENTITY_NAME_INVALID',
  /** The password does not meet the rules. Details say which. */
  PASSWORD_WEAK: 'IDENTITY_PASSWORD_WEAK',
  /**
   * Wrong password, unknown account, or an account that may not sign in.
   * Deliberately one code for all three, so a caller cannot find out which
   * phone numbers and emails have accounts.
   */
  CREDENTIALS_INVALID: 'IDENTITY_CREDENTIALS_INVALID',
  /** The code is wrong. Details carry how many attempts are left. */
  OTP_INVALID: 'IDENTITY_OTP_INVALID',
  /** The code is past its time, was already used, or was replaced by a newer one. */
  OTP_EXPIRED: 'IDENTITY_OTP_EXPIRED',
  /** Too many wrong attempts. The code is dead; a new one must be requested. */
  OTP_MAX_ATTEMPTS: 'IDENTITY_OTP_MAX_ATTEMPTS',
  /** A new code was asked for too soon after the last one. */
  OTP_RESEND_TOO_SOON: 'IDENTITY_OTP_RESEND_TOO_SOON',
  /** Too many codes were asked for in a short time. */
  OTP_RESEND_LIMIT: 'IDENTITY_OTP_RESEND_LIMIT',
  /** The code could not be sent on any channel. */
  OTP_DELIVERY_FAILED: 'IDENTITY_OTP_DELIVERY_FAILED',
  USER_NOT_FOUND: 'IDENTITY_USER_NOT_FOUND',
  /** The account is suspended or deleted. */
  ACCOUNT_UNAVAILABLE: 'IDENTITY_ACCOUNT_UNAVAILABLE',
  /**
   * Too many wrong passwords. Password sign-in is locked for a while; details
   * carry retryAfterSeconds. Signing in with a code still works.
   */
  ACCOUNT_LOCKED: 'IDENTITY_ACCOUNT_LOCKED',
  /**
   * The access or refresh token is unknown, expired, replaced or revoked.
   * One code for all, so nothing is learned from the answer. The HTTP layer
   * answers 401.
   */
  SESSION_INVALID: 'IDENTITY_SESSION_INVALID',
  /**
   * A passkey response was not accepted: the challenge is unknown or
   * expired, the passkey is not registered, or the signature does not
   * check. One code for all, so nothing is learned from the answer.
   */
  PASSKEY_INVALID: 'IDENTITY_PASSKEY_INVALID',
  /** The person already has as many passkeys as are allowed. */
  PASSKEY_LIMIT: 'IDENTITY_PASSKEY_LIMIT',
  /** The passkey is already registered, to this account or another. */
  PASSKEY_ALREADY_REGISTERED: 'IDENTITY_PASSKEY_ALREADY_REGISTERED',
  /** The person has no passkey with that id. */
  PASSKEY_NOT_FOUND: 'IDENTITY_PASSKEY_NOT_FOUND',
  /**
   * The person may not enter this business, or may not do this in it. One
   * code for "not a member", "suspended" and "lacks the permission", so a
   * stranger learns nothing about a business from the answer.
   */
  ACCESS_DENIED: 'IDENTITY_ACCESS_DENIED',
  /** A member of the business, but not allowed in this branch. */
  BRANCH_DENIED: 'IDENTITY_BRANCH_DENIED',
  /** A membership's branches must be "all" or a list of at least one branch. */
  BRANCH_SCOPE_INVALID: 'IDENTITY_BRANCH_SCOPE_INVALID',
  ROLE_NOT_FOUND: 'IDENTITY_ROLE_NOT_FOUND',
  ROLE_NAME_INVALID: 'IDENTITY_ROLE_NAME_INVALID',
  /** The business already has a role with this name. */
  ROLE_NAME_TAKEN: 'IDENTITY_ROLE_NAME_TAKEN',
  /** A permission in the list is not in the registry. */
  ROLE_PERMISSION_UNKNOWN: 'IDENTITY_ROLE_PERMISSION_UNKNOWN',
  /** The owner role cannot be changed, and no built-in role can be deleted. */
  ROLE_LOCKED: 'IDENTITY_ROLE_LOCKED',
  /** A role that members still hold cannot be deleted. */
  ROLE_IN_USE: 'IDENTITY_ROLE_IN_USE',
  /** The business has as many roles as are allowed. */
  ROLE_LIMIT: 'IDENTITY_ROLE_LIMIT',
  /** Nobody can grant a permission they do not hold themselves. */
  PERMISSION_EXCEEDS_OWN: 'IDENTITY_PERMISSION_EXCEEDS_OWN',
  /** Nobody gives, or acts on, branches they may not work in themselves. */
  BRANCHES_EXCEED_OWN: 'IDENTITY_BRANCHES_EXCEED_OWN',
  MEMBER_NOT_FOUND: 'IDENTITY_MEMBER_NOT_FOUND',
  /** The person is already a member of the business. */
  MEMBER_EXISTS: 'IDENTITY_MEMBER_EXISTS',
  /** Not one of the things Home can be arranged around (ADR 0140). */
  HOME_FOCUS_INVALID: 'IDENTITY_HOME_FOCUS_INVALID',
  /** The owner's membership cannot be changed, suspended or removed. */
  OWNER_PROTECTED: 'IDENTITY_OWNER_PROTECTED',
  /** Nobody changes their own membership. */
  SELF_CHANGE_FORBIDDEN: 'IDENTITY_SELF_CHANGE_FORBIDDEN',
  /** Someone else changed the role or membership first. Read it again and retry. */
  CHANGED_MEANWHILE: 'IDENTITY_CHANGED_MEANWHILE',
  /**
   * The invite cannot be used: the link is unknown, was cancelled or already
   * used, or the member who sent it may no longer invite. One code for all.
   */
  INVITE_INVALID: 'IDENTITY_INVITE_INVALID',
  /** The invite is past its time. The business can send it again. */
  INVITE_EXPIRED: 'IDENTITY_INVITE_EXPIRED',
  /**
   * The signed-in account has not verified the phone number or email the
   * invite was sent to. Details carry which kind it was.
   */
  INVITE_NOT_FOR_YOU: 'IDENTITY_INVITE_NOT_FOR_YOU',
  /** The business has no such invite. */
  INVITE_NOT_FOUND: 'IDENTITY_INVITE_NOT_FOUND',
  /** An invite to this phone number or email is already waiting. */
  INVITE_EXISTS: 'IDENTITY_INVITE_EXISTS',
  /** Too many invites are waiting, or too many were made today. */
  INVITE_LIMIT: 'IDENTITY_INVITE_LIMIT',
  /** The invite was sent a moment ago. Details carry retryAfterSeconds. */
  INVITE_RESEND_TOO_SOON: 'IDENTITY_INVITE_RESEND_TOO_SOON',
  /** The invite has been sent as often as is allowed. Cancel it and make a new one. */
  INVITE_RESEND_LIMIT: 'IDENTITY_INVITE_RESEND_LIMIT',
  /** A PIN is six digits. */
  PIN_FORMAT: 'IDENTITY_PIN_FORMAT',
  /** The PIN is one repeated digit, or a run such as 123456. */
  PIN_WEAK: 'IDENTITY_PIN_WEAK',
  /** The PIN is wrong. Details carry how many attempts are left. */
  PIN_INVALID: 'IDENTITY_PIN_INVALID',
  /**
   * Too many wrong PINs on this device, or for this approver. Details carry
   * retryAfterSeconds.
   */
  PIN_LOCKED: 'IDENTITY_PIN_LOCKED',
  /**
   * The device has not synced for too long to approve offline. It must
   * connect first.
   */
  PIN_STALE: 'IDENTITY_PIN_STALE',
  /**
   * Replacing a PIN needs the current PIN, or a sign-in in the last few
   * minutes.
   */
  PIN_PROOF_REQUIRED: 'IDENTITY_PIN_PROOF_REQUIRED',
  /**
   * This person cannot approve this here: they have no PIN, are not an
   * active member, do not hold the permission, or may not work in the
   * branch. One code for all.
   */
  STEP_UP_NOT_ALLOWED: 'IDENTITY_STEP_UP_NOT_ALLOWED',
  /** The device did not give a usable id. */
  DEVICE_INVALID: 'IDENTITY_DEVICE_INVALID',

  // Step-up for sensitive actions (ADR 0086).
  /** No action of that name needs a step-up. */
  STEP_UP_ACTION_UNKNOWN: 'IDENTITY_STEP_UP_ACTION_UNKNOWN',
  /** The request does not fit the action, or names a business it should not. */
  STEP_UP_REQUEST_INVALID: 'IDENTITY_STEP_UP_REQUEST_INVALID',
  /** The person may not take this action there. */
  STEP_UP_FORBIDDEN: 'IDENTITY_STEP_UP_FORBIDDEN',
  /** The step-up is not there to prove: expired, ended, or another session's. */
  STEP_UP_EXPIRED: 'IDENTITY_STEP_UP_EXPIRED',
  /** Proved with another factor than the one asked for. Not counted. */
  STEP_UP_FACTOR_MISMATCH: 'IDENTITY_STEP_UP_FACTOR_MISMATCH',
  /** The proof is wrong. Details carry how many answers are left. */
  STEP_UP_PROOF_INVALID: 'IDENTITY_STEP_UP_PROOF_INVALID',
  /** Too many wrong answers: step-up is locked a while. 429. */
  STEP_UP_LOCKED: 'IDENTITY_STEP_UP_LOCKED',

  // The authenticator app and backup codes (ADR 0087).
  /** The person has an authenticator on already: remove it first. */
  AUTHENTICATOR_EXISTS: 'IDENTITY_AUTHENTICATOR_EXISTS',
  /** Nothing prepared to check or turn on: expired, or never started. */
  AUTHENTICATOR_NOT_PREPARED: 'IDENTITY_AUTHENTICATOR_NOT_PREPARED',
  /** The code from the app is wrong. Details carry how many tries are left. */
  AUTHENTICATOR_CODE_INVALID: 'IDENTITY_AUTHENTICATOR_CODE_INVALID',
  /** Turned on before a code from the app proved it has the secret. */
  AUTHENTICATOR_NOT_CHECKED: 'IDENTITY_AUTHENTICATOR_NOT_CHECKED',
  /** The person has no authenticator to remove or make codes for. */
  AUTHENTICATOR_NOT_SET_UP: 'IDENTITY_AUTHENTICATOR_NOT_SET_UP',
  /** No new backup codes were prepared to turn on, or they expired. */
  BACKUP_CODES_NOT_PREPARED: 'IDENTITY_BACKUP_CODES_NOT_PREPARED',

  // Signing in in two steps (ADR 0087, ADR 0088).
  /**
   * A password reset for a person with an authenticator needs a code from
   * the app or a backup code too. Answered only once the reset code is right.
   */
  SECOND_STEP_REQUIRED: 'IDENTITY_SECOND_STEP_REQUIRED',
  /** The pending sign-in is unknown, used, expired or out of tries: sign in again. */
  SECOND_STEP_EXPIRED: 'IDENTITY_SECOND_STEP_EXPIRED',
  /** The code from the app or the backup code is wrong. Details carry tries left. */
  SECOND_STEP_INVALID: 'IDENTITY_SECOND_STEP_INVALID',

  // Tier 2 recovery (ADR 0087, ADR 0090).
  /**
   * The person has no strong factor to lose: they sign in with a code.
   * Answered only once the recovery code is right.
   */
  RECOVERY_NOT_NEEDED: 'IDENTITY_RECOVERY_NOT_NEEDED',
  /** A recovery is open already. Details carry when it is ready. */
  RECOVERY_OPEN: 'IDENTITY_RECOVERY_OPEN',
  /** One was cancelled less than a day ago. Details carry retryAfterSeconds. */
  RECOVERY_BLOCKED: 'IDENTITY_RECOVERY_BLOCKED',
  /** Its wait is not over. Details carry when it is ready. */
  RECOVERY_WAITING: 'IDENTITY_RECOVERY_WAITING',
  /** No open recovery was started with this phone number or email. */
  RECOVERY_NOT_FOUND: 'IDENTITY_RECOVERY_NOT_FOUND',
  /** A cancel came after the recovery completed: too late to cancel. */
  RECOVERY_COMPLETED: 'IDENTITY_RECOVERY_COMPLETED',
  /**
   * The phone number or email was put in place less than seven days ago: it
   * cannot start a recovery yet. Details carry usableFrom. Answered only once
   * the recovery code is right.
   */
  RECOVERY_IDENTIFIER_NEW: 'IDENTITY_RECOVERY_IDENTIFIER_NEW',

  // Adding or changing a phone number or email (ADR 0087, ADR 0092).
  /** It is the one the person already has. */
  IDENTIFIER_UNCHANGED: 'IDENTITY_IDENTIFIER_UNCHANGED',
  /**
   * One of this kind was added or changed less than seven days ago. Details
   * carry settlesAt, when another may be made.
   */
  IDENTIFIER_CHANGE_TOO_SOON: 'IDENTITY_IDENTIFIER_CHANGE_TOO_SOON',
  /** No change was made with this cancel link. */
  IDENTIFIER_CHANGE_NOT_FOUND: 'IDENTITY_IDENTIFIER_CHANGE_NOT_FOUND',
  /** A cancel came after the seven days: the change stands. */
  IDENTIFIER_CHANGE_SETTLED: 'IDENTITY_IDENTIFIER_CHANGE_SETTLED',

  // A passkey or the authenticator app required (ADR 0094).
  /**
   * The person must set up a passkey or the authenticator app before doing
   * anything else: an owner, or someone whose role requires one.
   */
  STRONG_FACTOR_REQUIRED: 'IDENTITY_STRONG_FACTOR_REQUIRED',
  /**
   * It is the last passkey or authenticator of someone who must have one:
   * add another first.
   */
  STRONG_FACTOR_LAST: 'IDENTITY_STRONG_FACTOR_LAST',
} as const;

export type IdentityErrorCode =
  (typeof IDENTITY_ERRORS)[keyof typeof IDENTITY_ERRORS];
