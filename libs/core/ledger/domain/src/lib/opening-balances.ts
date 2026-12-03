import { DomainError, err, type Result } from '@hk/platform/universal';
import {
  JOURNAL_RULES,
  type JournalDraft,
  type LedgerContext,
} from './journal';

/**
 * A business's opening balances (ADR 0035, ADR 0058): what its accounts
 * held when it began to keep its books on HK.
 *
 * One OPENING journal, dated the first day the business records on HK,
 * with every balance as it stood at the start of that day.
 *
 * - On the first day of a fiscal year it is a balance sheet: assets,
 *   liabilities and equity only.
 * - On any other day it may also carry the year's income and expenses so
 *   far, so that the year's result is whole.
 * - A line on a customers' or suppliers' account names the contact: the
 *   lists add up to the receivables and payables by construction.
 * - It balances. When what the business brings does not, the difference
 *   goes to the equity account the business names, and to no other.
 *
 * THIS IS THE CONTRACT ONLY: `planOpeningBalances` is not built yet. Its
 * tests are merged first and it is built in the next PR.
 */

/** HK's own rules, the same for every business: not a business's setting. */
export const OPENING_RULES = {
  /**
   * How many times opening balances may be replaced after they are first
   * posted. After that, a correction is an ordinary journal.
   */
  replacements: 1,
  /**
   * The most lines one opening may have: one fewer than a journal's, so
   * that the line for a difference still fits.
   */
  maxLines: JOURNAL_RULES.maxLines - 1,
} as const;

/** Why opening balances cannot be planned. */
export const OPENING_BALANCE_ISSUES = [
  /** There is no line. */
  'no_lines',
  /** There are more lines than `OPENING_RULES.maxLines`. */
  'too_many_lines',
  /** An amount is not a positive decimal of the currency's smallest unit. */
  'amount_invalid',
  /** A line has both a debit and a credit, or neither. */
  'one_side_only',
  /** The same account, branch and contact appear on two lines. */
  'line_repeated',
  /** An income or expense account, on the first day of a fiscal year. */
  'result_account_at_year_start',
  /** Debits and credits differ, and no account was named for the difference. */
  'unbalanced',
  /** The account for the difference is not an equity account that may take it. */
  'difference_account_invalid',
  /** The accounts already held something before the day given. */
  'held_before',
] as const;
export type OpeningBalanceIssue = (typeof OPENING_BALANCE_ISSUES)[number];

export interface OpeningBalanceLine {
  accountId: string;
  /** In the functional currency. Exactly one of the two is above zero. */
  debit: unknown;
  credit: unknown;
  branchId: string;
  /** The customer or supplier, on a customers' or suppliers' account. */
  contactId?: string;
}

export interface OpeningBalancesInput {
  /** The first day the business records on HK: "2027-03-10". */
  asOf: unknown;
  lines: readonly OpeningBalanceLine[];
  /**
   * Where a difference between debits and credits goes: capital, retained
   * earnings or another equity account, never the result of the year. Null
   * when the business expects its balances to balance: a difference is
   * then refused, and the refusal says how much and on which side.
   */
  difference: { accountId: string; branchId: string } | null;
  /** 1 for the first opening; 2 for the one that replaces it. */
  sequence: number;
  /**
   * Whether any account held a balance before `asOf`, from the ledger.
   * Opening balances are what the accounts held at the start of that day:
   * with earlier postings still standing, they would be counted twice.
   */
  heldBefore: boolean;
}

export interface OpeningBalancesPlan {
  /** The OPENING journal, ready to be stored. */
  draft: JournalDraft;
  /**
   * What was added to make it balance, and on which side of the named
   * account; null when the lines balanced by themselves.
   */
  difference: { amount: string; side: 'debit' | 'credit' } | null;
}

/** The event opening balances are posted as: one per sequence. */
export const openingBalancesEventId = (sequence: number): string =>
  `core:business:opening:${sequence}`;

/** The event the journal that undoes an opening is posted as. */
export const openingReversalEventId = (sequence: number): string =>
  `core:business:opening:${sequence}:reversal`;

/**
 * Plans the OPENING journal.
 *
 * - Rejects with LEDGER_OPENING_INVALID (`LEDGER_ERRORS.OPENING_INVALID`), `details.reason` one of
 *   `OPENING_BALANCE_ISSUES`. For `unbalanced`, `details.difference` is
 *   the amount and `details.side` the side that is short.
 * - Everything a journal must respect is checked as for any journal
 *   (`validateJournal`): the date is in an open period, each account
 *   exists, takes postings and may be used by the line's branch, a
 *   customers' or suppliers' account names its contact.
 * - The lines keep the order they were given in; the line for the
 *   difference, when there is one, comes last.
 */
export const planOpeningBalances = (
  input: OpeningBalancesInput,
  context: LedgerContext,
): Result<OpeningBalancesPlan> => {
  void input;
  void context;
  return err(
    new DomainError('LEDGER_NOT_IMPLEMENTED', 'Not built yet.', {
      kind: 'invariant',
    }),
  );
};
