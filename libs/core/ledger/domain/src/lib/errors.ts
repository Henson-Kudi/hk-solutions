/**
 * Error codes of the ledger. Each is a stable identifier clients branch on
 * and translate.
 */
export const LEDGER_ERRORS = {
  /** The person may not do this in the ledger. */
  ACCESS_DENIED: 'LEDGER_ACCESS_DENIED',
  JOURNAL_NOT_FOUND: 'LEDGER_JOURNAL_NOT_FOUND',
  /** The ledger already holds a journal for this event or request. */
  EVENT_DUPLICATE: 'LEDGER_EVENT_DUPLICATE',
  EXCEPTION_NOT_FOUND: 'LEDGER_EXCEPTION_NOT_FOUND',
  /** The posting exception has been resolved already: its event is posted. */
  EXCEPTION_RESOLVED: 'LEDGER_EXCEPTION_RESOLVED',
  /** A journal breaks a rule. Details carry the kind of the first issue and its line. */
  JOURNAL_INVALID: 'LEDGER_JOURNAL_INVALID',
  /** No period holds the date: the fiscal year has not been opened. */
  PERIOD_NOT_FOUND: 'LEDGER_PERIOD_NOT_FOUND',
  /** The period is closed. Nothing is posted into it. */
  PERIOD_CLOSED: 'LEDGER_PERIOD_CLOSED',
  /** The period is being closed. Only an accountant may still post into it. */
  PERIOD_SOFT_CLOSED: 'LEDGER_PERIOD_SOFT_CLOSED',
  /** The date is on or before the business's lock date. */
  DATE_LOCKED: 'LEDGER_DATE_LOCKED',
  /** A period's status cannot change this way. Details say why. */
  PERIOD_CHANGE_INVALID: 'LEDGER_PERIOD_CHANGE_INVALID',
  /** A fiscal year cannot be opened as asked. Details say why. */
  FISCAL_YEAR_INVALID: 'LEDGER_FISCAL_YEAR_INVALID',
  /** The journal has already been reversed. */
  ALREADY_REVERSED: 'LEDGER_ALREADY_REVERSED',
  /** The journal cannot be reversed as asked. Details say why. */
  REVERSAL_INVALID: 'LEDGER_REVERSAL_INVALID',
  /** A balance cannot be moved between accounts as asked. Details say why. */
  RECLASS_INVALID: 'LEDGER_RECLASS_INVALID',
  /** A report cannot be made as asked. Details say why. */
  REPORT_INVALID: 'LEDGER_REPORT_INVALID',
  /** Balances in foreign money cannot be revalued as asked. Details say why. */
  REVALUATION_INVALID: 'LEDGER_REVALUATION_INVALID',
  /**
   * An opening balance, a contact's or the business's, cannot be recorded
   * as asked. Details say why.
   */
  OPENING_INVALID: 'LEDGER_OPENING_INVALID',
  /** The contact already has an opening balance of this kind. */
  OPENING_EXISTS: 'LEDGER_OPENING_EXISTS',
  /**
   * The business already has opening balances, and the request does not
   * name them as what it replaces. Details carry the journal's id.
   */
  OPENING_BALANCES_EXIST: 'LEDGER_OPENING_BALANCES_EXIST',
  /** The opening balances have been replaced as often as is allowed. */
  OPENING_NOT_REPLACEABLE: 'LEDGER_OPENING_NOT_REPLACEABLE',
  /**
   * A business's starting money cannot be recorded as asked (ADR 0142).
   * Details say why.
   */
  STARTING_MONEY_INVALID: 'LEDGER_STARTING_MONEY_INVALID',
  /**
   * The business already has its starting money, and the request does not
   * name it as what it replaces. Details carry the journal's id.
   */
  STARTING_MONEY_EXISTS: 'LEDGER_STARTING_MONEY_EXISTS',
  /** The starting money has been replaced as often as is allowed. */
  STARTING_MONEY_NOT_REPLACEABLE: 'LEDGER_STARTING_MONEY_NOT_REPLACEABLE',
} as const;

export type LedgerErrorCode =
  (typeof LEDGER_ERRORS)[keyof typeof LEDGER_ERRORS];
