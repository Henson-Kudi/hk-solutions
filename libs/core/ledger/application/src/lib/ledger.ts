import {
  LEDGER_ERRORS,
  judgeEvent,
  judgePostingDate,
  planFiscalYear,
  planPeriodStatus,
  planPosting,
  planRevaluationWithReversals,
  planReversal,
  validateJournal,
  type FiscalYear,
  type JournalDraft,
  type JournalEntry,
  type NotRevalued,
  type JournalIntent,
  type JournalLine,
  type JournalType,
  type LedgerContext,
  type Period,
  type PostingExceptionReason,
} from '@hk/core/ledger/domain';
import {
  DomainError,
  addDays,
  parseLocalDate,
  type DomainErrorKind,
} from '@hk/platform/universal';
import { openMissingFiscalYears } from './open-fiscal-years';
import { storeJournal } from './store-journal';
import type {
  AccountBalance,
  Actor,
  BusinessGate,
  BusinessScope,
  ChartReader,
  CollectiveAccountsReader,
  JournalPosition,
  JournalSummary,
  LedgerAudit,
  LedgerEvents,
  LedgerProfiles,
  LedgerRepository,
  LedgerUnitOfWork,
  StoredException,
  Today,
} from './ports';

/**
 * The books of a business: posting, periods, reversal, and the balances.
 *
 * The rules are core/ledger/domain's. A use case gathers what the rules
 * need (the chart, the periods, the business's rules and settings), has
 * the journal planned, and stores it with its number and its balances, in
 * one unit of work.
 *
 * None of it runs offline. A device keeps its own documents and sends
 * them; the books are kept on the server, in one place.
 */
export const LEDGER_USE_CASES = {
  postEvent: { name: 'core.ledger.post_event', offline: false },
  retryException: { name: 'core.ledger.retry_exception', offline: false },
  postManualJournal: {
    name: 'core.ledger.post_manual_journal',
    offline: false,
  },
  reverseJournal: { name: 'core.ledger.reverse_journal', offline: false },
  openFiscalYear: { name: 'core.ledger.open_fiscal_year', offline: false },
  changePeriodStatus: {
    name: 'core.ledger.change_period_status',
    offline: false,
  },
  getJournal: { name: 'core.ledger.get_journal', offline: false },
  listJournals: { name: 'core.ledger.list_journals', offline: false },
  listPeriods: { name: 'core.ledger.list_periods', offline: false },
  listOpenExceptions: {
    name: 'core.ledger.list_open_exceptions',
    offline: false,
  },
  listBalances: { name: 'core.ledger.list_balances', offline: false },
  verifyBalances: { name: 'core.ledger.verify_balances', offline: false },
  rebuildBalances: { name: 'core.ledger.rebuild_balances', offline: false },
  revalue: { name: 'core.ledger.revalue', offline: false },
} as const;

/** The most journals on one page of a list. */
export const JOURNAL_PAGE = 100;

/** The permissions of the books (@hk/contracts/permissions). The owner needs none. */
export const LEDGER_PERMISSIONS = {
  viewJournals: 'journals:view',
  createJournals: 'journals:create',
  reverseJournals: 'journals:reverse',
  viewPeriods: 'periods:view',
  softClosePeriods: 'periods:soft_close',
  closePeriods: 'periods:close',
  reopenPeriods: 'periods:reopen',
} as const;

type LedgerPermission =
  (typeof LEDGER_PERMISSIONS)[keyof typeof LEDGER_PERMISSIONS];

export interface LedgerOptions {
  ledger: LedgerRepository;
  chart: ChartReader;
  profiles: LedgerProfiles;
  gate: BusinessGate;
  unitOfWork: LedgerUnitOfWork;
  /** Makes ids: a UUID v7 generator in production. */
  newId: () => string;
  /** Optional: where what people do is recorded. */
  audit?: LedgerAudit;
  /**
   * Optional: where each journal posted is announced (ADR 0113). The server
   * always gives it; core's Postgres route tests check it.
   */
  events?: LedgerEvents;
  /**
   * Optional: the collective accounts contacts have chosen. Without it every
   * receivable and payable goes to its role's account.
   */
  collectives?: CollectiveAccountsReader;
  /**
   * Optional: the business's own date today. With it, a posting dated in
   * a fiscal year that follows the last one opens that year first
   * (ADR 0053):
   *
   * - an event, an exception tried again, a journal entered by hand and a
   *   reversal each do, by `planMissingFiscalYears`: up to the fiscal year
   *   after today's, never backwards, never the first year;
   * - it needs no permission: the year follows from the last one, and
   *   nobody chose anything. Adding a year by hand still takes
   *   `periods:close`;
   * - the year is opened in the unit of work of the posting. When the
   *   journal is refused, the year is not kept; when an event becomes a
   *   posting exception for another reason, it is, with the exception;
   * - a date it does not open is judged as before: an event becomes an
   *   exception (`period_missing`), anything else is refused
   *   (LEDGER_PERIOD_NOT_FOUND);
   * - revaluing does not open a year: it values what is held on a day
   *   that the books already reach;
   * - it is not in the audit trail, which records what people do. The
   *   year is in the list of fiscal years, like any other.
   *
   * Without it no year is opened but by hand.
   *
   * It is asked inside the posting's unit of work, and may read the
   * business there (`Today`, ADR 0059).
   */
  today?: Today;
}

interface InBusiness {
  scope: BusinessScope;
  actor: Actor;
}

/** What became of an event. */
export type PostEventResult =
  | {
      outcome: 'posted';
      journal: JournalEntry;
      /** The date the event asked for, when the journal was moved off it. */
      redirectedFrom: string | null;
    }
  /** The ledger already had its journal: nothing was posted again. */
  | { outcome: 'duplicate'; journalId: string }
  | {
      outcome: 'exception';
      exceptionId: string;
      reason: PostingExceptionReason;
    };

/** A journal an accountant enters by hand. */
export interface ManualJournalInput {
  journalType: JournalType;
  postingDate: string;
  /** The posting date when left out. */
  documentDate?: string;
  currency: string;
  exchangeRate: string;
  lines: JournalLine[];
}

export interface BalanceDifference {
  accountId: string;
  periodId: string;
  branchId: string;
  currency: string;
  /** Null when the balance is missing on that side. */
  stored: { debit: string; credit: string; amountTxn: string } | null;
  computed: { debit: string; credit: string; amountTxn: string } | null;
}

export interface LedgerService {
  /**
   * Posts what a product's event asks for. Called by the event's consumer,
   * not by a person. The same event again gives "duplicate". An event that
   * cannot be posted is kept as a posting exception, and this still
   * succeeds: the event is not lost and is not delivered again for nothing.
   */
  postEvent(input: {
    scope: BusinessScope;
    intent: JournalIntent;
  }): Promise<PostEventResult>;
  /** Tries a posting exception again, once its cause is fixed. */
  retryException(
    input: InBusiness & { exceptionId: string },
  ): Promise<PostEventResult>;
  /**
   * Posts a journal entered by hand. `requestId` makes it safe to send
   * twice: the second time gives the journal of the first.
   */
  postManualJournal(
    input: InBusiness & { requestId: string; journal: ManualJournalInput },
  ): Promise<{ journal: JournalEntry; replayed: boolean }>;
  /** Posts the journal that reverses another. Safe to send twice, as above. */
  reverseJournal(
    input: InBusiness & {
      journalId: string;
      postingDate: string;
      requestId: string;
    },
  ): Promise<{ journal: JournalEntry; replayed: boolean }>;
  openFiscalYear(
    input: InBusiness & { startDate: unknown },
  ): Promise<{ fiscalYear: FiscalYear; periods: Period[] }>;
  changePeriodStatus(
    input: InBusiness & {
      periodId: string;
      to: unknown;
      /** Refuses to reopen a closed period: that takes a step-up (ADR 0105). */
      keepClosed?: boolean;
      /** The step-up that confirmed a reopening, for the audit trail. */
      stepUpId?: string;
    },
  ): Promise<Period>;
  getJournal(input: InBusiness & { journalId: string }): Promise<JournalEntry>;
  /**
   * Journals posted between two dates, the latest first, a page at a time.
   * Someone limited to branches is given those getJournal would show them.
   */
  listJournals(
    input: InBusiness & {
      from: string;
      to: string;
      /** Up to JOURNAL_PAGE. */
      limit: number;
      journalType?: JournalType;
      /** Those with a line of this branch. */
      branchId?: string;
      /** `next` of the page before. */
      after?: JournalPosition;
    },
  ): Promise<{ journals: JournalSummary[]; next: JournalPosition | null }>;
  listPeriods(input: InBusiness): Promise<Period[]>;
  listOpenExceptions(input: InBusiness): Promise<StoredException[]>;
  listBalances(input: InBusiness): Promise<AccountBalance[]>;
  /**
   * Compares the stored balances with what the journal lines give. For the
   * nightly check: any difference is a fault to alert on.
   */
  verifyBalances(input: {
    scope: BusinessScope;
  }): Promise<{ matches: boolean; differences: BalanceDifference[] }>;
  /** Replaces the stored balances with what the journal lines give. */
  rebuildBalances(input: {
    scope: BusinessScope;
  }): Promise<{ balances: number }>;
  /**
   * Brings what the business holds in foreign money to the rates given, as
   * of the last day of a period: one journal per currency that needs one,
   * and the next day a reversal of what is owed (ADR 0118). Safe to send
   * twice: a request id posts each currency's journals once.
   */
  revalue(
    input: InBusiness & {
      asOf: string;
      /** One unit of each foreign currency in the functional currency. */
      rates: unknown;
      requestId: string;
    },
  ): Promise<{
    journals: JournalEntry[];
    /** Dated the next day: what is owed put back at its historical cost. */
    reversals: JournalEntry[];
    /** What is held in foreign money and was deliberately left out. */
    notRevalued: NotRevalued[];
    replayed: boolean;
  }>;
}

const failure = (
  code: string,
  message: string,
  kind: DomainErrorKind,
  details?: Record<string, string | number | boolean | null>,
): DomainError => new DomainError(code, message, { kind, details });

const denied = (): DomainError =>
  failure(
    LEDGER_ERRORS.ACCESS_DENIED,
    'You do not have access to do this.',
    'forbidden',
  );

const journalNotFound = (): DomainError =>
  failure(
    LEDGER_ERRORS.JOURNAL_NOT_FOUND,
    'The journal was not found.',
    'not-found',
  );

const usedForSomethingElse = (): DomainError =>
  failure(
    LEDGER_ERRORS.EVENT_DUPLICATE,
    'This request id was used for something else.',
    'conflict',
  );

const filled = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

const NUMBERS = { debit: '0', credit: '0', amountTxn: '0' };

const keyOf = (balance: {
  accountId: string;
  periodId: string;
  branchId: string;
  currency: string;
}): string =>
  [
    balance.accountId,
    balance.periodId,
    balance.branchId,
    balance.currency,
  ].join('|');

export const createLedger = (options: LedgerOptions): LedgerService => {
  const {
    ledger,
    chart,
    profiles,
    gate,
    unitOfWork,
    newId,
    audit,
    collectives,
    today,
    events,
  } = options;

  const may = (actor: Actor, needed: LedgerPermission): boolean =>
    actor.isOwner || actor.permissions.includes(needed);

  /** Runs `action` inside the business, for someone who may do it. */
  const within = <T>(
    input: InBusiness,
    needed: LedgerPermission,
    action: () => Promise<T>,
  ): Promise<T> =>
    unitOfWork.tenant(input.scope, async () => {
      await gate.enter(input.actor);
      if (!may(input.actor, needed)) throw denied();
      return action();
    });

  /** Someone limited to branches touches only lines of their branches. */
  const withinOwnBranches = (
    actor: Actor,
    lines: readonly { branchId: string }[],
  ): void => {
    const limitedTo = actor.branchIds ?? null;
    if (
      limitedTo !== null &&
      lines.some((line) => !limitedTo.includes(line.branchId))
    ) {
      throw denied();
    }
  };

  /** What every check of a journal needs, read inside the unit of work. */
  const contextFor = async (
    mayPostToSoftClosed: boolean,
  ): Promise<{
    context: LedgerContext;
    profile: Awaited<ReturnType<LedgerProfiles['current']>>;
  }> => {
    const profile = await profiles.current();
    return {
      profile,
      context: {
        chart: await chart.chart(),
        periods: await ledger.listPeriods(),
        lockDate: profile.lockDate,
        mayPostToSoftClosed,
        functionalCurrency: profile.functionalCurrency,
      },
    };
  };

  const store = (draft: JournalDraft): Promise<JournalEntry> =>
    storeJournal(ledger, newId, draft, events);

  const record = async (
    input: InBusiness,
    action: 'create' | 'update',
    entity: { type: string; id: string },
    details: Record<string, string | number | boolean | null>,
  ): Promise<void> => {
    await audit?.record(input.scope, {
      actorUserId: input.actor.userId,
      action,
      entityType: entity.type,
      entityId: entity.id,
      details,
    });
  };

  /**
   * Plans and stores the journal of an intent, or its exception. The event
   * is locked and nothing is held for it yet, or `retrying` is its open
   * exception.
   */
  const post = async (
    intent: JournalIntent,
    retrying: StoredException | null,
  ): Promise<PostEventResult> => {
    // The year the event is dated in, when it follows the last one.
    await openMissingFiscalYears(
      { ledger, newId, today },
      intent.postingDate === undefined
        ? intent.documentDate
        : intent.postingDate,
    );
    // Many may post at once; none while a period is being closed.
    await ledger.lockCalendar('read');
    // An event is never an accountant: a period being closed refuses it.
    const { context, profile } = await contextFor(false);
    const contactIds = [
      ...new Set(
        intent.lines.flatMap((line) =>
          typeof line.contactId === 'string' && line.contactId !== ''
            ? [line.contactId]
            : [],
        ),
      ),
    ].sort();
    const collectiveAccounts =
      collectives && contactIds.length > 0
        ? await collectives.forContacts(contactIds)
        : undefined;
    const outcome = planPosting(intent, {
      ...context,
      rules: profile.rules,
      redirectClosedPeriods: profile.redirectClosedPeriods,
      rounding: profile.rounding,
      ...(collectiveAccounts === undefined ? {} : { collectiveAccounts }),
    });

    if (outcome.outcome === 'journal') {
      const journal = await store(outcome.journal);
      if (retrying) {
        await ledger.updateException({
          ...retrying,
          status: 'RESOLVED',
          journalId: journal.id,
          attempts: retrying.attempts + 1,
        });
      }
      return {
        outcome: 'posted',
        journal,
        redirectedFrom: outcome.redirectedFrom,
      };
    }

    const { reason, line, subject } = outcome.exception;
    if (retrying) {
      await ledger.updateException({
        ...retrying,
        reason,
        line,
        subject,
        attempts: retrying.attempts + 1,
      });
      return { outcome: 'exception', exceptionId: retrying.id, reason };
    }
    const exception: StoredException = {
      id: newId(),
      eventId: intent.eventId,
      eventType: String(intent.eventType),
      reason,
      line,
      subject,
      intent,
      status: 'OPEN',
      journalId: null,
      attempts: 1,
    };
    await ledger.insertException(exception);
    return { outcome: 'exception', exceptionId: exception.id, reason };
  };

  const postEvent: LedgerService['postEvent'] = async ({ scope, intent }) => {
    if (!intent || !filled(intent.eventId)) {
      // With no event id there is nothing to keep an exception under.
      throw failure(
        LEDGER_ERRORS.JOURNAL_INVALID,
        'An event needs an id to be posted.',
        'validation',
        { kind: 'source_invalid', line: null, count: 1 },
      );
    }
    return unitOfWork.tenant(scope, async () => {
      await ledger.lockEvent(intent.eventId);
      const existing = await ledger.findEvent(intent.eventId);
      const verdict = judgeEvent(existing);
      if (verdict.action === 'skip') {
        return { outcome: 'duplicate', journalId: verdict.journalId };
      }
      if (verdict.action === 'retry') {
        // Delivered again while its exception is open: an accountant
        // retries it, a redelivery does not.
        const open = await ledger.findException(verdict.exceptionId);
        return {
          outcome: 'exception',
          exceptionId: verdict.exceptionId,
          reason: open?.reason ?? 'intent_invalid',
        };
      }
      return post(intent, null);
    });
  };

  const retryException: LedgerService['retryException'] = (input) =>
    within(input, LEDGER_PERMISSIONS.createJournals, async () => {
      const found = await ledger.findException(input.exceptionId);
      if (!found) {
        throw failure(
          LEDGER_ERRORS.EXCEPTION_NOT_FOUND,
          'The posting exception was not found.',
          'not-found',
        );
      }
      await ledger.lockEvent(found.eventId);
      // Read again under the lock: someone else may have retried it.
      const exception = (await ledger.findException(found.id)) ?? found;
      if (exception.status === 'RESOLVED') {
        throw failure(
          LEDGER_ERRORS.EXCEPTION_RESOLVED,
          'This posting exception is resolved: its event has been posted.',
          'conflict',
        );
      }
      const result = await post(exception.intent, exception);
      await record(
        input,
        'update',
        { type: 'core.posting_exception', id: exception.id },
        {
          outcome: result.outcome,
          reason: result.outcome === 'exception' ? result.reason : null,
        },
      );
      return result;
    });

  /** The journal a request already gave, when it is sent again. */
  const replayOf = async (requestId: string): Promise<JournalEntry | null> => {
    await ledger.lockEvent(requestId);
    const existing = await ledger.findEvent(requestId);
    if (existing?.status !== 'posted') return null;
    return ledger.findJournal(existing.journalId);
  };

  const requestIdOf = (requestId: unknown): string => {
    if (!filled(requestId)) {
      throw failure(
        LEDGER_ERRORS.JOURNAL_INVALID,
        'A request to post needs an id.',
        'validation',
        { kind: 'source_invalid', line: null, count: 1 },
      );
    }
    return requestId;
  };

  const postManualJournal: LedgerService['postManualJournal'] = (input) =>
    within(input, LEDGER_PERMISSIONS.createJournals, async () => {
      const requestId = requestIdOf(input.requestId);
      const lines = Array.isArray(input.journal?.lines)
        ? input.journal.lines
        : [];
      withinOwnBranches(input.actor, lines);

      const replayed = await replayOf(requestId);
      if (replayed) {
        // The id of an event or of a reversal is not a manual journal's.
        if (replayed.source.documentType !== 'journal.manual') {
          throw usedForSomethingElse();
        }
        return { journal: replayed, replayed: true };
      }

      await openMissingFiscalYears(
        { ledger, newId, today },
        input.journal.postingDate,
      );
      await ledger.lockCalendar('read');
      const { context } = await contextFor(
        may(input.actor, LEDGER_PERMISSIONS.softClosePeriods),
      );
      const postingDate = String(input.journal.postingDate);
      const draft: JournalDraft = {
        journalType: input.journal.journalType,
        postingDate,
        documentDate: input.journal.documentDate ?? postingDate,
        periodId: judgePostingDate(postingDate, context).period?.id ?? '',
        source: {
          product: 'core',
          documentType: 'journal.manual',
          documentId: requestId,
          eventId: requestId,
        },
        currency: input.journal.currency,
        exchangeRate: input.journal.exchangeRate,
        lines,
      };
      const checked = validateJournal(draft, context);
      if (!checked.ok) throw checked.error;

      const journal = await store(checked.value);
      await record(
        input,
        'create',
        { type: 'core.journal', id: journal.id },
        {
          number: journal.number,
          journalType: journal.journalType,
          postingDate: journal.postingDate,
          lines: journal.lines.length,
          manual: true,
        },
      );
      return { journal, replayed: false };
    });

  const reverseJournal: LedgerService['reverseJournal'] = (input) =>
    within(input, LEDGER_PERMISSIONS.reverseJournals, async () => {
      const requestId = requestIdOf(input.requestId);
      const original = await ledger.findJournal(input.journalId);
      if (!original) throw journalNotFound();
      withinOwnBranches(input.actor, original.lines);

      const replayed = await replayOf(requestId);
      if (replayed) {
        // The same id cannot be used to reverse another journal.
        if (replayed.reversalOf !== original.id) {
          throw usedForSomethingElse();
        }
        return { journal: replayed, replayed: true };
      }

      await openMissingFiscalYears({ ledger, newId, today }, input.postingDate);
      await ledger.lockCalendar('read');
      const { context } = await contextFor(
        may(input.actor, LEDGER_PERMISSIONS.softClosePeriods),
      );
      const draft = planReversal(
        original,
        {
          postingDate: input.postingDate,
          eventId: requestId,
          reversedBy: await ledger.findReversalOf(original.id),
        },
        context,
      );
      if (!draft.ok) throw draft.error;

      const journal = await store(draft.value);
      await record(
        input,
        'create',
        { type: 'core.journal', id: journal.id },
        {
          number: journal.number,
          journalType: journal.journalType,
          postingDate: journal.postingDate,
          reverses: original.number,
        },
      );
      return { journal, replayed: false };
    });

  const openFiscalYear: LedgerService['openFiscalYear'] = (input) =>
    within(input, LEDGER_PERMISSIONS.closePeriods, async () => {
      await ledger.lockCalendar('write');
      const plan = planFiscalYear(await ledger.listFiscalYears(), {
        startDate: input.startDate,
        newId,
      });
      if (!plan.ok) throw plan.error;
      await ledger.insertFiscalYear(plan.value.fiscalYear, plan.value.periods);
      await record(
        input,
        'create',
        { type: 'core.fiscal_year', id: plan.value.fiscalYear.id },
        {
          startDate: plan.value.fiscalYear.startDate,
          endDate: plan.value.fiscalYear.endDate,
        },
      );
      return plan.value;
    });

  const changePeriodStatus: LedgerService['changePeriodStatus'] = (input) =>
    unitOfWork.tenant(input.scope, async () => {
      await gate.enter(input.actor);
      // Waits for every posting under way: none lands in a period after
      // it has closed.
      await ledger.lockCalendar('write');
      const periods = await ledger.listPeriods();
      const current = periods.find((period) => period.id === input.periodId);
      // Which permission it takes depends on the change: closing,
      // reopening a closed period, or anything between open and closing.
      const needed: LedgerPermission =
        input.to === 'CLOSED'
          ? LEDGER_PERMISSIONS.closePeriods
          : current?.status === 'CLOSED'
            ? LEDGER_PERMISSIONS.reopenPeriods
            : LEDGER_PERMISSIONS.softClosePeriods;
      if (!may(input.actor, needed)) throw denied();
      if (
        input.keepClosed === true &&
        current?.status === 'CLOSED' &&
        input.to !== 'CLOSED'
      ) {
        throw failure(
          LEDGER_ERRORS.PERIOD_CHANGE_INVALID,
          'The period is closed. Reopening it is asked for on its own.',
          'conflict',
          { reason: 'is_closed' },
        );
      }

      const plan = planPeriodStatus(periods, input.periodId, input.to);
      if (!plan.ok) throw plan.error;
      if (current && plan.value.status === current.status) return current;

      await ledger.updatePeriodStatus(plan.value.id, plan.value.status);
      await record(
        input,
        'update',
        { type: 'core.period', id: plan.value.id },
        {
          startDate: plan.value.startDate,
          from: current?.status ?? null,
          to: plan.value.status,
          ...(input.stepUpId === undefined ? {} : { stepUpId: input.stepUpId }),
        },
      );
      return plan.value;
    });

  const getJournal: LedgerService['getJournal'] = (input) =>
    within(input, LEDGER_PERMISSIONS.viewJournals, async () => {
      const journal = await ledger.findJournal(input.journalId);
      if (!journal) throw journalNotFound();
      const limitedTo = input.actor.branchIds ?? null;
      // Someone limited to branches is not told about other branches'
      // journals, not even that they exist.
      if (
        limitedTo !== null &&
        journal.lines.some((line) => !limitedTo.includes(line.branchId))
      ) {
        throw journalNotFound();
      }
      return journal;
    });

  const listJournals: LedgerService['listJournals'] = (input) =>
    within(input, LEDGER_PERMISSIONS.viewJournals, async () => {
      const { from, to, limit, journalType, branchId, after } = input;
      const refused = (reason: string): DomainError =>
        failure(
          LEDGER_ERRORS.REPORT_INVALID,
          'The journals cannot be listed as asked.',
          'validation',
          { reason },
        );
      const isDate = (value: unknown): boolean =>
        typeof value === 'string' && parseLocalDate(value).ok;
      if (
        !isDate(from) ||
        !isDate(to) ||
        (after !== undefined && !isDate(after.postingDate))
      ) {
        throw refused('date_invalid');
      }
      if (from > to) throw refused('range_invalid');
      if (!Number.isInteger(limit) || limit < 1 || limit > JOURNAL_PAGE) {
        throw refused('limit_invalid');
      }
      const limitedTo = input.actor.branchIds ?? null;
      if (branchId !== undefined)
        withinOwnBranches(input.actor, [{ branchId }]);

      // One more than asked says whether there is another page.
      const found = await ledger.listJournals({
        from,
        to,
        limit: limit + 1,
        ...(journalType === undefined ? {} : { journalType }),
        ...(branchId === undefined ? {} : { branchId }),
        ...(limitedTo === null ? {} : { withinBranches: limitedTo }),
        ...(after === undefined ? {} : { after }),
      });
      const journals = found.slice(0, limit);
      const last = journals.at(-1);
      return {
        journals,
        next:
          found.length > limit && last
            ? { postingDate: last.postingDate, id: last.id }
            : null,
      };
    });

  /** The business's own reading: not for someone limited to branches. */
  const wholeBusiness = <T>(
    input: InBusiness,
    needed: LedgerPermission,
    action: () => Promise<T>,
  ): Promise<T> =>
    within(input, needed, async () => {
      if ((input.actor.branchIds ?? null) !== null) throw denied();
      return action();
    });

  const diff = (
    stored: AccountBalance[],
    computed: AccountBalance[],
  ): BalanceDifference[] => {
    const numbers = (balance: AccountBalance) => ({
      debit: balance.debit,
      credit: balance.credit,
      amountTxn: balance.amountTxn,
    });
    const isNothing = (balance: AccountBalance | undefined): boolean =>
      !balance || JSON.stringify(numbers(balance)) === JSON.stringify(NUMBERS);
    const storedBy = new Map(stored.map((item) => [keyOf(item), item]));
    const computedBy = new Map(computed.map((item) => [keyOf(item), item]));
    const differences: BalanceDifference[] = [];
    for (const key of [
      ...new Set([...storedBy.keys(), ...computedBy.keys()]),
    ].sort()) {
      const a = storedBy.get(key);
      const b = computedBy.get(key);
      // A stored balance of nothing and no lines at all agree.
      if (isNothing(a) && isNothing(b)) continue;
      if (a && b && JSON.stringify(numbers(a)) === JSON.stringify(numbers(b))) {
        continue;
      }
      const one = (a ?? b) as AccountBalance;
      differences.push({
        accountId: one.accountId,
        periodId: one.periodId,
        branchId: one.branchId,
        currency: one.currency,
        stored: a ? numbers(a) : null,
        computed: b ? numbers(b) : null,
      });
    }
    return differences;
  };

  const revalue: LedgerService['revalue'] = (input) =>
    wholeBusiness(input, LEDGER_PERMISSIONS.createJournals, async () => {
      const requestId = requestIdOf(input.requestId);
      const asOf = typeof input.asOf === 'string' ? input.asOf : '';
      const asOfDate = parseLocalDate(asOf);
      if (asOfDate.ok) {
        // What is owed is reversed the next day (ADR 0118): at a year end,
        // that day opens the next fiscal year, as any posting into it does.
        // Before the calendar is taken, as openMissingFiscalYears asks.
        await openMissingFiscalYears(
          { ledger, newId, today },
          addDays(asOfDate.value, 1),
        );
      }
      // Nothing may be posted between reading what is held and revaluing it.
      await ledger.lockCalendar('write');
      const { context, profile } = await contextFor(
        may(input.actor, LEDGER_PERMISSIONS.softClosePeriods),
      );
      if (!profile.revaluation) {
        throw failure(
          LEDGER_ERRORS.REVALUATION_INVALID,
          'This business is not set up to revalue foreign money.',
          'validation',
          { reason: 'not_configured', subject: null },
        );
      }
      const plan = planRevaluationWithReversals(
        // Through the day asked: later periods are not part of it.
        asOfDate.ok
          ? // Each customer's and supplier's share is revalued on its own.
            await ledger.sumBalances({ through: asOf, byContact: true })
          : [],
        {
          asOf: input.asOf,
          rates: input.rates,
          requestId,
          classes: profile.revaluation,
          rounding: profile.rounding,
        },
        context,
      );
      if (!plan.ok) throw plan.error;

      let replayed = false;
      /** Stores each draft once per request, and records it. */
      const post = async (
        drafts: readonly JournalDraft[],
        reversal: boolean,
      ): Promise<JournalEntry[]> => {
        const posted: JournalEntry[] = [];
        for (const draft of drafts) {
          // A request id posts each currency's journal, and its reversal, once.
          const existing = await replayOf(draft.source.eventId);
          if (existing) {
            posted.push(existing);
            replayed = true;
            continue;
          }
          const journal = await store(draft);
          posted.push(journal);
          await record(
            input,
            'create',
            { type: 'core.journal', id: journal.id },
            {
              number: journal.number,
              journalType: journal.journalType,
              postingDate: journal.postingDate,
              currency: journal.currency,
              lines: journal.lines.length,
              revaluation: true,
              ...(reversal ? { reversal: true } : {}),
            },
          );
        }
        return posted;
      };
      // The period end first, then the day after.
      const journals = await post(plan.value.journals, false);
      const reversals = await post(plan.value.reversals, true);
      return {
        journals,
        reversals,
        notRevalued: plan.value.notRevalued,
        replayed,
      };
    });

  return {
    revalue,
    postEvent,
    retryException,
    postManualJournal,
    reverseJournal,
    openFiscalYear,
    changePeriodStatus,
    getJournal,
    listJournals,
    listPeriods: (input) =>
      within(input, LEDGER_PERMISSIONS.viewPeriods, () => ledger.listPeriods()),
    listOpenExceptions: (input) =>
      wholeBusiness(input, LEDGER_PERMISSIONS.viewJournals, () =>
        ledger.listOpenExceptions(),
      ),
    listBalances: (input) =>
      wholeBusiness(input, LEDGER_PERMISSIONS.viewJournals, () =>
        ledger.listBalances(),
      ),
    verifyBalances: ({ scope }) =>
      unitOfWork.tenant(scope, async () => {
        // No posting may land between the two readings.
        await ledger.lockCalendar('write');
        const differences = diff(
          await ledger.listBalances(),
          await ledger.computeBalances(),
        );
        return { matches: differences.length === 0, differences };
      }),
    rebuildBalances: ({ scope }) =>
      unitOfWork.tenant(scope, async () => {
        await ledger.lockCalendar('write');
        const computed = await ledger.computeBalances();
        await ledger.replaceBalances(computed);
        return { balances: computed.length };
      }),
  };
};
