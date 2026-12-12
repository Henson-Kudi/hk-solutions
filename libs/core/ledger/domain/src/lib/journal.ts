import { judgePosting, type Chart } from '@hk/core/accounts/domain';
import {
  Decimal,
  DomainError,
  LINE_SCALE,
  err,
  minorUnitsOf,
  ok,
  parseCurrencyCode,
  parseLocalDate,
  type Result,
} from '@hk/platform/universal';
import { LEDGER_ERRORS } from './errors';
import { judgePostingDate, type PostingDates } from './periods';
import { partyKindOfId } from './third-party';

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
  /** A line on a customers' or suppliers' account names no contact. */
  'contact_missing',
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

const ACCOUNT_ISSUE = {
  not_found: 'account_not_found',
  archived: 'account_archived',
  not_postable: 'account_not_postable',
  branch: 'branch_not_allowed',
  currency: 'currency_mismatch',
} as const;

/** A decimal that is zero or more, with no more decimals than `scale`. */
const amountOf = (value: unknown, scale: number): Decimal | null => {
  if (typeof value !== 'string') return null;
  const parsed = Decimal.parse(value);
  if (!parsed.ok) return null;
  return parsed.value.decimalPlaces() <= scale ? parsed.value : null;
};

const filled = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

/**
 * Every rule a journal breaks. An empty list means it can be posted.
 *
 * The same checks run on a journal built by the posting engine from an
 * event and on one an accountant enters by hand: nothing reaches the ledger
 * without passing them.
 */
export const findJournalIssues = (
  draft: JournalDraft,
  context: LedgerContext,
): JournalIssue[] => {
  const issues: JournalIssue[] = [];
  const report = (kind: JournalIssueKind, line: number | null = null) =>
    issues.push({ kind, line });

  if (!JOURNAL_TYPES.includes(draft.journalType)) report('type_unknown');
  const source = draft.source as Partial<JournalSource> | undefined;
  if (
    !source ||
    !filled(source.product) ||
    !filled(source.documentType) ||
    !filled(source.documentId) ||
    !filled(source.eventId)
  ) {
    report('source_invalid');
  }

  const currency =
    typeof draft.currency === 'string'
      ? parseCurrencyCode(draft.currency)
      : null;
  if (!currency || !currency.ok) report('currency_invalid');
  const functional = parseCurrencyCode(context.functionalCurrency);
  const scale = functional.ok ? minorUnitsOf(functional.value) : 0;

  const rate =
    typeof draft.exchangeRate === 'string'
      ? Decimal.parse(draft.exchangeRate)
      : null;
  if (
    !rate ||
    !rate.ok ||
    !rate.value.isPositive() ||
    (draft.currency === context.functionalCurrency &&
      !rate.value.equals(Decimal.ONE))
  ) {
    report('rate_invalid');
  }

  const lines = Array.isArray(draft.lines) ? draft.lines : [];
  if (lines.length < JOURNAL_RULES.minLines) report('too_few_lines');
  if (lines.length > JOURNAL_RULES.maxLines) report('too_many_lines');

  let debits = Decimal.ZERO;
  let credits = Decimal.ZERO;
  let amountsSound = true;
  lines.forEach((line, index) => {
    const at = index + 1;
    const debit = amountOf(line.debit, scale);
    const credit = amountOf(line.credit, scale);
    const txn =
      typeof line.amountTxn === 'string' ? Decimal.parse(line.amountTxn) : null;
    if (
      !debit ||
      !credit ||
      debit.isNegative() ||
      credit.isNegative() ||
      !txn ||
      !txn.ok ||
      txn.value.decimalPlaces() > LINE_SCALE
    ) {
      report('amount_invalid', at);
      amountsSound = false;
    } else {
      if (debit.isPositive() === credit.isPositive()) {
        report('one_side_only', at);
        amountsSound = false;
      } else if (
        (debit.isPositive() && txn.value.isNegative()) ||
        (credit.isPositive() && txn.value.isPositive())
      ) {
        report('txn_sign', at);
      }
      debits = debits.plus(debit);
      credits = credits.plus(credit);
    }

    if (!filled(line.branchId)) report('branch_missing', at);
    // Every line on a customers' or suppliers' account names its contact:
    // the auxiliary ledger then always adds up to the collective account.
    if (
      partyKindOfId(context.chart, line.accountId) !== null &&
      !filled(line.contactId)
    ) {
      report('contact_missing', at);
    }
    if (
      line.memo !== undefined &&
      (typeof line.memo !== 'string' ||
        line.memo.length > JOURNAL_RULES.memoMaxLength)
    ) {
      report('memo_too_long', at);
    }
    if (filled(line.branchId)) {
      const verdict = judgePosting(context.chart, line.accountId, {
        branchId: line.branchId,
        currency: draft.currency,
      });
      if (!verdict.allowed) report(ACCOUNT_ISSUE[verdict.reason], at);
    }
  });
  if (
    amountsSound &&
    lines.length >= JOURNAL_RULES.minLines &&
    !debits.equals(credits)
  ) {
    report('unbalanced');
  }

  const posting =
    typeof draft.postingDate === 'string'
      ? parseLocalDate(draft.postingDate)
      : null;
  const document =
    typeof draft.documentDate === 'string'
      ? parseLocalDate(draft.documentDate)
      : null;
  if (!posting || !posting.ok || !document || !document.ok) {
    report('date_invalid');
  } else {
    const judged = judgePostingDate(posting.value, context);
    if (judged.block !== null) report(judged.block);
    if (judged.period && judged.period.id !== draft.periodId) {
      report('period_mismatch');
    }
  }
  return issues;
};

/** The error code a date that cannot be posted to is refused with. */
const DATE_ERRORS: Partial<Record<JournalIssueKind, string>> = {
  period_missing: LEDGER_ERRORS.PERIOD_NOT_FOUND,
  period_closed: LEDGER_ERRORS.PERIOD_CLOSED,
  period_soft_closed: LEDGER_ERRORS.PERIOD_SOFT_CLOSED,
  date_locked: LEDGER_ERRORS.DATE_LOCKED,
};

/** Dates that could be posted to, were the period not closed or locked. */
const BLOCKED_DATES: ReadonlySet<JournalIssueKind> = new Set([
  'period_closed',
  'period_soft_closed',
  'date_locked',
]);

/**
 * The journal when it can be posted, or the first rule it breaks. A date
 * that cannot be posted to has its own error codes, since the person can
 * act on them: open the year, ask an accountant, choose another date.
 */
export const validateJournal = (
  draft: JournalDraft,
  context: LedgerContext,
): Result<JournalDraft> => {
  const issues = findJournalIssues(draft, context);
  const first = issues[0];
  if (!first) return ok(draft);
  return err(
    new DomainError(
      DATE_ERRORS[first.kind] ?? LEDGER_ERRORS.JOURNAL_INVALID,
      'The journal cannot be posted.',
      {
        // A date the books do not take now is no mistake in the journal.
        kind: BLOCKED_DATES.has(first.kind) ? 'conflict' : 'validation',
        details: { kind: first.kind, line: first.line, count: issues.length },
      },
    ),
  );
};
