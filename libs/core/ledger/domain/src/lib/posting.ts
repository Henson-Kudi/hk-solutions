import { accountById, accountWithRole } from '@hk/core/accounts/domain';
import type { PostingDimension, SystemRole } from '@hk/country-packs/kernel';
import {
  Decimal,
  LINE_SCALE,
  minorUnitsOf,
  parseCurrencyCode,
  parseLocalDate,
  type RoundingMode,
} from '@hk/platform/universal';
import {
  JOURNAL_TYPES,
  findJournalIssues,
  type JournalDraft,
  type JournalIssueKind,
  type JournalLine,
  type JournalType,
  type LedgerContext,
} from './journal';
import { firstOpenDate, judgePostingDate } from './periods';
import {
  collectiveFor,
  partyKindOf,
  type CollectiveAccounts,
} from './third-party';

/**
 * The posting engine: turns what a product says happened into a journal.
 *
 * A product never names an account. Its event carries a journal intent: a
 * list of lines, each with a kind ("line.revenue") and an amount. The
 * business's posting rules say which role each kind goes to and on which
 * side, and the chart says which account holds that role. The engine puts
 * the three together, checks the journal as any journal is checked, and
 * returns it.
 *
 * When it cannot, it returns a posting exception instead: the reason, for
 * an accountant to see and fix. The event is not lost, and nothing
 * half-right is posted.
 */

/** One rule: this kind of line in this event goes to this role, on this side. */
export interface PostingRule {
  /** "sales.invoice.issued". */
  eventType: string;
  /** "line.revenue". */
  lineKind: string;
  role: SystemRole;
  side: 'debit' | 'credit';
  /** Dimensions copied from the intent line onto the journal line. */
  dimensions?: readonly PostingDimension[];
}

export interface IntentLine {
  /** What the amount is, in the product's words: "line.revenue". */
  kind: string;
  /** In the document's currency. Zero or more: the rule gives the side. */
  amount: string;
  /** The branch of this line, when it differs from the document's. */
  branchId?: string;
  departmentId?: string;
  projectId?: string;
  costCenterId?: string;
  warehouseId?: string;
  contactId?: string;
  taxCode?: string;
  taxBase?: string;
  paymentAllocationId?: string;
  memo?: string;
}

/** What a product's event asks the ledger to record. No account appears in it. */
export interface JournalIntent {
  eventId: string;
  /** The event's topic: "sales.invoice.issued". */
  eventType: string;
  product: string;
  documentType: string;
  documentId: string;
  journalType: JournalType;
  documentDate: string;
  /** When it differs from the document's date. */
  postingDate?: string;
  currency: string;
  /** One unit of `currency` in the functional currency. */
  exchangeRate: string;
  /** The branch the document belongs to. */
  branchId: string;
  lines: IntentLine[];
}

export interface PostingContext extends LedgerContext {
  rules: readonly PostingRule[];
  /**
   * The business's choice for an event dated in a period that is closed,
   * being closed or locked: true moves the journal to the first date that
   * is open, false makes it a posting exception.
   */
  redirectClosedPeriods: boolean;
  /**
   * The collective accounts contacts have chosen, from core/contacts: a
   * receivable or payable naming such a contact goes to that account
   * instead of the role's.
   */
  collectiveAccounts?: CollectiveAccounts;
  /** How amounts are rounded to the functional currency. The pack's choice. */
  rounding?: RoundingMode;
}

/** Why an event could not be posted. */
export type PostingExceptionReason =
  /** The intent itself is malformed: a product's mistake. */
  | 'intent_invalid'
  /** No rule says where this kind of line goes. */
  | 'rule_missing'
  /** Two rules claim the same kind of line. */
  | 'rule_ambiguous'
  /** No account that can be posted to holds the rule's role. */
  | 'role_unheld'
  /** The lines do not balance, by more than rounding explains. */
  | 'unbalanced'
  | JournalIssueKind;

export interface PostingException {
  eventId: string;
  eventType: string;
  reason: PostingExceptionReason;
  /** The intent line it is about, counted from 1, or null. */
  line: number | null;
  /** The kind of line or the role involved, when there is one. Never an amount. */
  subject: string | null;
}

export type PostingOutcome =
  | {
      outcome: 'journal';
      journal: JournalDraft;
      /** The date the event asked for, when the journal was moved off it. */
      redirectedFrom: string | null;
      /** True when a line was added for a rounding difference. */
      rounded: boolean;
    }
  | { outcome: 'exception'; exception: PostingException };

const ROUNDING_ROLE: SystemRole = 'rounding.difference';

const DIMENSION_FIELDS = {
  department: 'departmentId',
  project: 'projectId',
  cost_center: 'costCenterId',
  warehouse: 'warehouseId',
  contact: 'contactId',
} as const;

const filled = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

/**
 * Plans the journal for an event, or the exception that explains why there
 * is none. It never returns a journal that findJournalIssues would fault.
 *
 * Rounding: each line is converted to the functional currency and rounded
 * to its smallest unit. If that leaves debits and credits apart by no more
 * than half a unit per line, one line to the rounding-difference role
 * closes the gap. A larger gap is not rounding: it is an exception.
 */
export const planPosting = (
  intent: JournalIntent,
  context: PostingContext,
): PostingOutcome => {
  const exception = (
    reason: PostingExceptionReason,
    line: number | null = null,
    subject: string | null = null,
  ): PostingOutcome => ({
    outcome: 'exception',
    exception: {
      eventId: String(intent.eventId),
      eventType: String(intent.eventType),
      reason,
      line,
      subject,
    },
  });

  // ── The intent itself ──────────────────────────────────────────────────
  if (
    !filled(intent.eventId) ||
    !filled(intent.eventType) ||
    !filled(intent.product) ||
    !filled(intent.documentType) ||
    !filled(intent.documentId) ||
    !filled(intent.branchId) ||
    !JOURNAL_TYPES.includes(intent.journalType) ||
    !Array.isArray(intent.lines)
  ) {
    return exception('intent_invalid');
  }
  const currency =
    typeof intent.currency === 'string'
      ? parseCurrencyCode(intent.currency)
      : null;
  const functional = parseCurrencyCode(context.functionalCurrency);
  const rate =
    typeof intent.exchangeRate === 'string'
      ? Decimal.parse(intent.exchangeRate)
      : null;
  if (!currency || !currency.ok || !functional.ok) {
    return exception('currency_invalid');
  }
  if (
    !rate ||
    !rate.ok ||
    !rate.value.isPositive() ||
    (currency.value === functional.value && !rate.value.equals(Decimal.ONE))
  ) {
    return exception('rate_invalid');
  }
  const documentDate =
    typeof intent.documentDate === 'string'
      ? parseLocalDate(intent.documentDate)
      : null;
  const asked =
    intent.postingDate === undefined
      ? documentDate
      : typeof intent.postingDate === 'string'
        ? parseLocalDate(intent.postingDate)
        : null;
  if (!documentDate || !documentDate.ok || !asked || !asked.ok) {
    return exception('date_invalid');
  }

  // ── The date ───────────────────────────────────────────────────────────
  let postingDate: string = asked.value;
  let redirectedFrom: string | null = null;
  const judged = judgePostingDate(postingDate, context);
  let period = judged.period;
  if (judged.block !== null) {
    const moved =
      context.redirectClosedPeriods && judged.block !== 'period_missing'
        ? firstOpenDate(postingDate, context)
        : null;
    if (!moved) return exception(judged.block);
    redirectedFrom = postingDate;
    postingDate = moved.date;
    period = moved.period;
  }
  if (!period) return exception('period_missing');

  // ── The lines ──────────────────────────────────────────────────────────
  const scale = minorUnitsOf(functional.value);
  const mode = context.rounding ?? 'HALF_EVEN';
  const lines: JournalLine[] = [];
  let debits = Decimal.ZERO;
  let credits = Decimal.ZERO;

  for (const [index, line] of intent.lines.entries()) {
    const at = index + 1;
    if (!line || !filled(line.kind) || typeof line.amount !== 'string') {
      return exception('intent_invalid', at);
    }
    const amount = Decimal.parse(line.amount);
    if (
      !amount.ok ||
      amount.value.isNegative() ||
      amount.value.decimalPlaces() > LINE_SCALE
    ) {
      return exception('amount_invalid', at, line.kind);
    }
    // A line of nothing is left out: a tax line at a zero rate, for example.
    if (amount.value.isZero()) continue;

    const matching = context.rules.filter(
      (rule) =>
        rule.eventType === intent.eventType && rule.lineKind === line.kind,
    );
    const rule = matching[0];
    if (!rule) return exception('rule_missing', at, line.kind);
    if (matching.length > 1) return exception('rule_ambiguous', at, line.kind);

    const chosen = collectiveFor(
      rule.role,
      filled(line.contactId) ? line.contactId : undefined,
      context.collectiveAccounts,
    );
    const account =
      chosen === null
        ? accountWithRole(context.chart, rule.role)
        : accountById(context.chart, chosen);
    if (!account) {
      return chosen === null
        ? exception('role_unheld', at, rule.role)
        : exception('account_not_found', at, rule.role);
    }
    const party = partyKindOf(context.chart, account);
    if (party !== null && !filled(line.contactId)) {
      return exception('contact_missing', at, line.kind);
    }

    const value = amount.value.times(rate.value).round(scale, mode);
    const journalLine: JournalLine = {
      accountId: account.id,
      debit: rule.side === 'debit' ? value.toFixed(scale) : '0',
      credit: rule.side === 'credit' ? value.toFixed(scale) : '0',
      amountTxn: (rule.side === 'debit'
        ? amount.value
        : amount.value.negated()
      ).toString(),
      branchId: filled(line.branchId) ? line.branchId : intent.branchId,
    };
    for (const dimension of rule.dimensions ?? []) {
      if (dimension === 'branch') continue;
      const field = DIMENSION_FIELDS[dimension];
      const given = line[field];
      if (filled(given)) journalLine[field] = given;
    }
    // A third-party line always names its contact, whatever the rule copies.
    if (party !== null && filled(line.contactId)) {
      journalLine.contactId = line.contactId;
    }
    if (filled(line.taxCode)) journalLine.taxCode = line.taxCode;
    if (filled(line.taxBase)) journalLine.taxBase = line.taxBase;
    if (filled(line.paymentAllocationId)) {
      journalLine.paymentAllocationId = line.paymentAllocationId;
    }
    if (filled(line.memo)) journalLine.memo = line.memo;

    // A line worth less than the smallest unit rounds to nothing and is
    // left to the rounding line.
    if (!value.isZero()) lines.push(journalLine);
    if (rule.side === 'debit') debits = debits.plus(value);
    else credits = credits.plus(value);
  }

  // ── Rounding ───────────────────────────────────────────────────────────
  let rounded = false;
  const gap = debits.minus(credits);
  if (!gap.isZero()) {
    // Half of the functional currency's smallest unit.
    const half = Decimal.from('0.5').dividedBy(
      Decimal.from(`1${'0'.repeat(scale)}`),
    );
    const tolerance = half.times(Decimal.fromInteger(intent.lines.length));
    if (gap.abs().greaterThan(tolerance)) return exception('unbalanced');
    const account = accountWithRole(context.chart, ROUNDING_ROLE);
    if (!account) return exception('role_unheld', null, ROUNDING_ROLE);
    // Debits are ahead: a credit closes the gap, and the other way round.
    lines.push({
      accountId: account.id,
      debit: gap.isNegative() ? gap.abs().toFixed(scale) : '0',
      credit: gap.isPositive() ? gap.toFixed(scale) : '0',
      amountTxn: '0',
      branchId: intent.branchId,
    });
    rounded = true;
  }

  const journal: JournalDraft = {
    journalType: intent.journalType,
    postingDate,
    documentDate: documentDate.value,
    periodId: period.id,
    source: {
      product: intent.product,
      documentType: intent.documentType,
      documentId: intent.documentId,
      eventId: intent.eventId,
    },
    currency: currency.value,
    exchangeRate: rate.value.toString(),
    lines,
  };

  const issue = findJournalIssues(journal, context)[0];
  if (issue) return exception(issue.kind, null, null);
  return { outcome: 'journal', journal, redirectedFrom, rounded };
};

/** What the ledger already holds for an event. */
export type EventRecord =
  | { status: 'posted'; journalId: string }
  | { status: 'exception'; exceptionId: string };

/**
 * What to do with an event, given what the ledger already holds for it.
 * Events are delivered at least once, so the same one can arrive twice: it
 * is posted once. An event that ended in an exception can be tried again,
 * once the cause is fixed.
 */
export const judgeEvent = (
  existing: EventRecord | null,
):
  | { action: 'post' }
  | { action: 'skip'; journalId: string }
  | { action: 'retry'; exceptionId: string } => {
  if (!existing) return { action: 'post' };
  if (existing.status === 'posted') {
    return { action: 'skip', journalId: existing.journalId };
  }
  return { action: 'retry', exceptionId: existing.exceptionId };
};
