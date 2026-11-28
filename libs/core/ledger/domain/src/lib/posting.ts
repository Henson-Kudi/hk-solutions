import type { PostingDimension, SystemRole } from '@hk/country-packs/kernel';
import type { RoundingMode } from '@hk/platform/universal';
import type {
  JournalDraft,
  JournalIssueKind,
  JournalType,
  LedgerContext,
} from './journal';
import { notImplemented } from './not-implemented';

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

/**
 * Plans the journal for an event, or the exception that explains why there
 * is none. It never returns a journal that findJournalIssues would fault.
 *
 * Rounding: each line is converted to the functional currency and rounded
 * to its smallest unit. If that leaves debits and credits apart by no more
 * than half a unit per line, one line to the rounding-difference role
 * closes the gap. A larger gap is not rounding: it is an exception.
 */
export const planPosting: (
  intent: JournalIntent,
  context: PostingContext,
) => PostingOutcome = () => notImplemented();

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
export const judgeEvent: (
  existing: EventRecord | null,
) =>
  | { action: 'post' }
  | { action: 'skip'; journalId: string }
  | { action: 'retry'; exceptionId: string } = () => notImplemented();
