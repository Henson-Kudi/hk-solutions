import type { Chart } from '@hk/core/accounts/domain';
import type { Result } from '@hk/platform/universal';
import { notImplemented } from './not-implemented';
import type { PostingDates } from './periods';

/**
 * A journal: the only thing the ledger holds.
 *
 * A journal is posted or it does not exist. Drafts live in the product that
 * makes them, never here. A posted journal is never changed: a mistake is
 * corrected by a reversal and a new journal.
 *
 * Amounts are decimal strings. `debit` and `credit` are in the business's
 * functional currency, at that currency's smallest unit. `amountTxn` is the
 * same line in the currency of the document, signed: positive for a debit.
 */

export const JOURNAL_TYPES = [
  'SALES',
  'PURCHASES',
  'CASH',
  'BANK',
  'PAYROLL',
  'INVENTORY',
  'GENERAL',
  'OPENING',
  'CLOSING',
  'FX',
] as const;
export type JournalType = (typeof JOURNAL_TYPES)[number];

export const JOURNAL_RULES = {
  /** A journal has at least two lines. */
  minLines: 2,
  maxLines: 2000,
  memoMaxLength: 500,
} as const;

/** What a journal was made from. One event gives at most one journal. */
export interface JournalSource {
  /** The product that sent the event, or "core". */
  product: string;
  /** "sales.invoice". */
  documentType: string;
  documentId: string;
  eventId: string;
}

export interface JournalLine {
  accountId: string;
  /** Functional currency. Exactly one of debit and credit is above zero. */
  debit: string;
  credit: string;
  /** The document's currency, signed: positive for a debit. */
  amountTxn: string;
  /** Every line belongs to a branch. */
  branchId: string;
  departmentId?: string;
  projectId?: string;
  costCenterId?: string;
  warehouseId?: string;
  contactId?: string;
  /** Drives VAT reports. */
  taxCode?: string;
  taxBase?: string;
  /** Drives cash-basis reports. */
  paymentAllocationId?: string;
  memo?: string;
}

/** A journal ready to be posted: everything but its id and its number. */
export interface JournalDraft {
  journalType: JournalType;
  /** The date it counts in the books: "2026-03-31". */
  postingDate: string;
  /** The date on the document it came from. */
  documentDate: string;
  /** The period that holds the posting date. */
  periodId: string;
  source: JournalSource;
  /** The document's currency. */
  currency: string;
  /** One unit of the document's currency in the functional currency. "1" when they are the same. */
  exchangeRate: string;
  lines: JournalLine[];
  /** The journal this one reverses. */
  reversalOf?: string;
}

export interface JournalEntry extends JournalDraft {
  id: string;
  /** From the business's sequence for the journal type. */
  number: string;
  status: 'POSTED';
}

/** What a journal is checked against. */
export interface LedgerContext extends PostingDates {
  /** The business's whole chart of accounts. */
  chart: Chart;
  /** The currency the business keeps its books in. */
  functionalCurrency: string;
}

/** The ways a journal can break a rule. */
export const JOURNAL_ISSUES = [
  'type_unknown',
  'source_invalid',
  'date_invalid',
  'currency_invalid',
  'rate_invalid',
  'too_few_lines',
  'too_many_lines',
  /** An amount is not a number, is negative, or has more decimals than its currency. */
  'amount_invalid',
  /** A line has both a debit and a credit, or neither. */
  'one_side_only',
  /** The document amount's sign contradicts the side the line is on. */
  'txn_sign',
  'branch_missing',
  'memo_too_long',
  'account_not_found',
  'account_archived',
  /** The account has sub-accounts: journals go to one of them. */
  'account_not_postable',
  /** The line's branch may not use the account. */
  'branch_not_allowed',
  /** The account is kept in another currency than the journal's. */
  'currency_mismatch',
  /** Debits and credits differ. */
  'unbalanced',
  'period_missing',
  /** The journal names another period than the one holding its date. */
  'period_mismatch',
  'period_closed',
  'period_soft_closed',
  'date_locked',
] as const;
export type JournalIssueKind = (typeof JOURNAL_ISSUES)[number];

export interface JournalIssue {
  kind: JournalIssueKind;
  /** The line it is about, counted from 1, or null for the journal as a whole. */
  line: number | null;
}

/**
 * Every rule a journal breaks. An empty list means it can be posted.
 *
 * The same checks run on a journal built by the posting engine from an
 * event and on one an accountant enters by hand: nothing reaches the ledger
 * without passing them.
 */
export const findJournalIssues: (
  draft: JournalDraft,
  context: LedgerContext,
) => JournalIssue[] = () => notImplemented();

/**
 * The journal when it can be posted, or the first rule it breaks. A date
 * that cannot be posted to has its own error codes, since the person can
 * act on them: open the year, ask an accountant, choose another date.
 */
export const validateJournal: (
  draft: JournalDraft,
  context: LedgerContext,
) => Result<JournalDraft> = () => notImplemented();
