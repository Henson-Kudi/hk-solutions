import { accountById } from '@hk/core/accounts/domain';
import {
  Decimal,
  DomainError,
  err,
  minorUnitsOf,
  ok,
  parseCurrencyCode,
  type Result,
} from '@hk/platform/universal';
import { LEDGER_ERRORS } from './errors';
import {
  JOURNAL_RULES,
  validateJournal,
  type JournalDraft,
  type JournalLine,
  type LedgerContext,
} from './journal';
import { judgePostingDate } from './periods';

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

const NEVER_THE_DIFFERENCE = 'equity.current_year_result';

const invalid = (
  reason: OpeningBalanceIssue,
  details: Record<string, string> = {},
): Result<OpeningBalancesPlan> =>
  err(
    new DomainError(
      LEDGER_ERRORS.OPENING_INVALID,
      'The opening balances cannot be recorded.',
      { kind: 'validation', details: { reason, ...details } },
    ),
  );

/**
 * Plans the OPENING journal.
 *
 * - Rejects with LEDGER_OPENING_INVALID (`LEDGER_ERRORS.OPENING_INVALID`),
 *   `details.reason` one of `OPENING_BALANCE_ISSUES`. For `unbalanced`,
 *   `details.difference` is the amount and `details.side` the side that is
 *   short.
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
  if (input.lines.length === 0) return invalid('no_lines');
  if (input.lines.length > OPENING_RULES.maxLines) {
    return invalid('too_many_lines');
  }
  const functional = parseCurrencyCode(context.functionalCurrency);
  const scale = functional.ok ? minorUnitsOf(functional.value) : 0;

  /** Zero or more, to the currency's decimals; null when it is not that. */
  const amountOf = (value: unknown): Decimal | null => {
    const parsed =
      typeof value === 'string' ? Decimal.parse(value) : { ok: false as const };
    return !parsed.ok ||
      parsed.value.isNegative() ||
      parsed.value.decimalPlaces() > scale
      ? null
      : parsed.value;
  };

  const lines: JournalLine[] = [];
  const seen = new Set<string>();
  let debits = Decimal.from('0');
  let credits = Decimal.from('0');
  for (const line of input.lines) {
    const debit = amountOf(line.debit);
    const credit = amountOf(line.credit);
    if (!debit || !credit) return invalid('amount_invalid');
    if (debit.isZero() === credit.isZero()) return invalid('one_side_only');
    const key = [line.accountId, line.branchId, line.contactId ?? ''].join('|');
    if (seen.has(key)) return invalid('line_repeated');
    seen.add(key);
    debits = debits.plus(debit);
    credits = credits.plus(credit);
    lines.push({
      accountId: line.accountId,
      debit: debit.isZero() ? '0' : debit.toFixed(scale),
      credit: credit.isZero() ? '0' : credit.toFixed(scale),
      amountTxn: debit.minus(credit).toFixed(scale),
      branchId: line.branchId,
      ...(line.contactId === undefined ? {} : { contactId: line.contactId }),
    });
  }

  if (input.heldBefore) return invalid('held_before');

  const postingDate = String(input.asOf);
  const period = judgePostingDate(postingDate, context).period;
  // On the first day of its fiscal year, the year has no result yet.
  const startsItsYear =
    period !== null &&
    context.periods.every(
      (other) =>
        other.fiscalYearId !== period.fiscalYearId ||
        other.startDate >= postingDate,
    );
  if (
    startsItsYear &&
    input.lines.some((line) => {
      const type = accountById(context.chart, line.accountId)?.type;
      return type === 'INCOME' || type === 'EXPENSE';
    })
  ) {
    return invalid('result_account_at_year_start');
  }

  let difference: OpeningBalancesPlan['difference'] = null;
  if (!debits.equals(credits)) {
    const short = debits.lessThan(credits) ? 'debit' : 'credit';
    const amount = debits.minus(credits).abs();
    if (input.difference === null) {
      return invalid('unbalanced', {
        difference: amount.toFixed(scale),
        side: short,
      });
    }
    const account = accountById(context.chart, input.difference.accountId);
    if (
      !account ||
      account.type !== 'EQUITY' ||
      account.systemRole === NEVER_THE_DIFFERENCE
    ) {
      return invalid('difference_account_invalid');
    }
    const value = amount.toFixed(scale);
    lines.push({
      accountId: account.id,
      debit: short === 'debit' ? value : '0',
      credit: short === 'credit' ? value : '0',
      amountTxn: short === 'debit' ? value : `-${value}`,
      branchId: input.difference.branchId,
    });
    difference = { amount: value, side: short };
  }

  const eventId = openingBalancesEventId(input.sequence);
  const draft = validateJournal(
    {
      journalType: 'OPENING',
      postingDate,
      documentDate: postingDate,
      periodId: period?.id ?? '',
      source: {
        product: 'core',
        documentType: 'business.opening',
        documentId: eventId,
        eventId,
      },
      currency: context.functionalCurrency,
      exchangeRate: '1',
      lines,
    },
    context,
  );
  return draft.ok ? ok({ draft: draft.value, difference }) : draft;
};
