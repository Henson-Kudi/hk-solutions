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
  /** The time zone is not one of the country's. */
  TIME_ZONE_INVALID: 'TENANCY_TIME_ZONE_INVALID',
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
  /** A branch's or warehouse's code is 2 to 8 letters and digits. */
  CODE_INVALID: 'TENANCY_CODE_INVALID',
  /**
   * The business has no such branch, it is archived, or the person may not
   * work in it. One code for all, so a member limited to some branches
   * learns nothing about the others.
   */
  BRANCH_NOT_FOUND: 'TENANCY_BRANCH_NOT_FOUND',
  /** The business already has a branch with this name. */
  BRANCH_NAME_TAKEN: 'TENANCY_BRANCH_NAME_TAKEN',
  /** The business already has a branch with this code. */
  BRANCH_CODE_TAKEN: 'TENANCY_BRANCH_CODE_TAKEN',
  /** The business has as many branches as are allowed. */
  BRANCH_LIMIT: 'TENANCY_BRANCH_LIMIT',
  /** The main branch cannot be archived. */
  BRANCH_MAIN_PROTECTED: 'TENANCY_BRANCH_MAIN_PROTECTED',
  /** A branch with warehouses still open cannot be archived. Archive them first. */
  BRANCH_HAS_WAREHOUSES: 'TENANCY_BRANCH_HAS_WAREHOUSES',
  WAREHOUSE_NOT_FOUND: 'TENANCY_WAREHOUSE_NOT_FOUND',
  /** The business already has a warehouse with this name. */
  WAREHOUSE_NAME_TAKEN: 'TENANCY_WAREHOUSE_NAME_TAKEN',
  /** The business already has a warehouse with this code. */
  WAREHOUSE_CODE_TAKEN: 'TENANCY_WAREHOUSE_CODE_TAKEN',
  /** The business has as many warehouses as are allowed. */
  WAREHOUSE_LIMIT: 'TENANCY_WAREHOUSE_LIMIT',
  /**
   * A change to a setting is not valid: it names a field the setting does
   * not have, or is not a list of fields. A value the setting refuses gets
   * the error of the product that owns the setting.
   */
  SETTING_INVALID: 'TENANCY_SETTING_INVALID',
  /**
   * A phone, email, website or opening hours not valid. Details carry the
   * field and why, never the value. An address gets the address errors of
   * the country packs (ADDRESS_*), which name the part.
   */
  DETAILS_INVALID: 'TENANCY_DETAILS_INVALID',
  /** A branch cannot override this field: it is set for the whole business. */
  SETTING_NOT_OVERRIDABLE: 'TENANCY_SETTING_NOT_OVERRIDABLE',
} as const;

export type TenancyErrorCode =
  (typeof TENANCY_ERRORS)[keyof typeof TENANCY_ERRORS];
