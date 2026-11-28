/**
 * Error codes of the tenancy domain. Each is a stable identifier clients
 * branch on and translate.
 */
export const TENANCY_ERRORS = {
  /** A business or account name is 2 to 80 characters. */
  NAME_INVALID: 'TENANCY_NAME_INVALID',
  /** The legal form is not one the country's pack lists. */
  LEGAL_FORM_INVALID: 'TENANCY_LEGAL_FORM_INVALID',
  /** The currency is not one a business in that country may keep its books in. */
  CURRENCY_INVALID: 'TENANCY_CURRENCY_INVALID',
  /** The fiscal year must start in a month from 1 to 12. */
  FISCAL_YEAR_INVALID: 'TENANCY_FISCAL_YEAR_INVALID',
  /** The accounting basis is "accrual" or "cash". */
  ACCOUNTING_BASIS_INVALID: 'TENANCY_ACCOUNTING_BASIS_INVALID',
  /**
   * A registration field is missing, unknown or not valid. Details carry
   * the field's key and why, never the value: these are ID numbers.
   */
  REGISTRATION_INVALID: 'TENANCY_REGISTRATION_INVALID',
  /** The person may not do this to the business or the account. */
  ACCESS_DENIED: 'TENANCY_ACCESS_DENIED',
  BUSINESS_NOT_FOUND: 'TENANCY_BUSINESS_NOT_FOUND',
  TENANT_NOT_FOUND: 'TENANCY_TENANT_NOT_FOUND',
  /** The business is still being set up, and only its owner may enter. */
  BUSINESS_IN_SETUP: 'TENANCY_BUSINESS_IN_SETUP',
  /** The account has as many businesses as are allowed. */
  BUSINESS_LIMIT: 'TENANCY_BUSINESS_LIMIT',
  /** The person owns as many accounts as are allowed. */
  TENANT_LIMIT: 'TENANCY_TENANT_LIMIT',
  /**
   * The field cannot be changed: the country and the currency never, the
   * fiscal year and the accounting basis once set-up is finished.
   */
  FIELD_LOCKED: 'TENANCY_FIELD_LOCKED',
  /** Not a set-up step. */
  SETUP_STEP_INVALID: 'TENANCY_SETUP_STEP_INVALID',
  /** Someone else changed it first. Read it again and retry. */
  CHANGED_MEANWHILE: 'TENANCY_CHANGED_MEANWHILE',
} as const;

export type TenancyErrorCode =
  (typeof TENANCY_ERRORS)[keyof typeof TENANCY_ERRORS];
