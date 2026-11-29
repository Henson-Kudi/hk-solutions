/**
 * Error codes of contacts. Each is a stable identifier clients branch on
 * and translate.
 */
export const CONTACT_ERRORS = {
  /** The person may not do this to contacts. */
  ACCESS_DENIED: 'CONTACTS_ACCESS_DENIED',
  CONTACT_NOT_FOUND: 'CONTACTS_CONTACT_NOT_FOUND',
  /** A field is not valid. Details name the field and the reason, never its value. */
  FIELD_INVALID: 'CONTACTS_FIELD_INVALID',
  /** A contact has at least one role. */
  ROLES_REQUIRED: 'CONTACTS_ROLES_REQUIRED',
  /** The role cannot be removed: something still depends on it. */
  ROLE_IN_USE: 'CONTACTS_ROLE_IN_USE',
  /** The contact cannot be archived: something still depends on it. */
  CONTACT_IN_USE: 'CONTACTS_CONTACT_IN_USE',
  /** An archived contact is not edited. Restore it first. */
  ARCHIVED: 'CONTACTS_ARCHIVED',
  /** The id is taken by another contact. */
  ID_TAKEN: 'CONTACTS_ID_TAKEN',
  /** Someone else changed it first. Read it again and retry. */
  CHANGED_MEANWHILE: 'CONTACTS_CHANGED_MEANWHILE',
  /** The contact does not hold the role an opening balance is for. */
  ROLE_NOT_HELD: 'CONTACTS_ROLE_NOT_HELD',
  /** The business has not connected contacts to its books. */
  LEDGER_NOT_CONFIGURED: 'CONTACTS_LEDGER_NOT_CONFIGURED',
} as const;

export type ContactErrorCode =
  (typeof CONTACT_ERRORS)[keyof typeof CONTACT_ERRORS];
