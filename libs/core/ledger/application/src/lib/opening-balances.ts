import {
  LEDGER_ERRORS,
  OPENING_RULES,
  judgePostingDate,
  openingBalancesEventId,
  openingReversalEventId,
  planOpeningBalances,
  planReversal,
  type JournalDraft,
  type JournalEntry,
  type LedgerContext,
  type OpeningBalanceLine,
} from '@hk/core/ledger/domain';
import { Decimal, DomainError, parseLocalDate } from '@hk/platform/universal';
import { openMissingFiscalYears } from './open-fiscal-years';
import { storeJournal } from './store-journal';
import type {
  Actor,
  BusinessGate,
  BusinessScope,
  ChartReader,
  LedgerAudit,
  LedgerEvents,
  LedgerProfiles,
  LedgerRepository,
  LedgerUnitOfWork,
  Today,
} from './ports';

/**
 * A business's opening balances (ADR 0035, ADR 0058): what its accounts
 * held on the first day it kept its books on HK, posted as one OPENING
 * journal. The rules are core/ledger/domain's (`planOpeningBalances`).
 */

export const OPENING_BALANCES_USE_CASES = {
  getOpeningBalances: {
    name: 'core.ledger.get_opening_balances',
    offline: false,
  },
  postOpeningBalances: {
    name: 'core.ledger.post_opening_balances',
    offline: false,
  },
} as const;

/**
 * The permission to post opening balances (@hk/contracts/permissions). It
 * belongs to core, so a business without the Accounting product can still
 * be given its opening. The owner needs none.
 */
export const OPENING_BALANCES_PERMISSION = 'accounts:opening_balances';

export interface OpeningBalancesOptions {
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
   * Optional: the business's own date today, as for the ledger's other
   * postings (ADR 0053, `LedgerOptions.today`; `Today`).
   */
  today?: Today;
}

interface InBusiness {
  scope: BusinessScope;
  actor: Actor;
}

/** The opening balances a business has now. */
export interface OpeningBalancesState {
  /** The OPENING journal that stands. */
  journal: JournalEntry;
  /** How many times they have been replaced: 0 after the first posting. */
  replacements: number;
  /**
   * Whether they may still be replaced: HK's limit is not reached
   * (`OPENING_RULES.replacements`) and the journal's period is open.
   */
  mayReplace: boolean;
}

export interface PostOpeningBalancesInput extends InBusiness {
  /** The first day the business records on HK. */
  asOf: unknown;
  lines: readonly OpeningBalanceLine[];
  /** The equity account that takes a difference; null to refuse one. */
  difference: { accountId: string; branchId: string } | null;
  /**
   * The id of the opening journal this one replaces, as the person saw
   * it; null for a business that has none.
   */
  replaces: string | null;
}

export interface PostedOpeningBalances extends OpeningBalancesState {
  /** What was added to make the lines balance; null when they did. */
  difference: { amount: string; side: 'debit' | 'credit' } | null;
  /** The journal that undid the opening this one replaced; null for a first posting. */
  reversal: JournalEntry | null;
  /** True when these same balances were already the ones that stand. */
  replayed: boolean;
}

export interface OpeningBalancesService {
  /** The opening balances that stand, or null. Needs `accounts:view`. */
  getOpeningBalances(input: InBusiness): Promise<OpeningBalancesState | null>;

  /**
   * Posts the business's opening balances, or replaces them.
   *
   * - **Who:** the owner, or someone holding `accounts:opening_balances`,
   *   acting for the whole business: a person limited to some branches is
   *   refused (LEDGER_ACCESS_DENIED).
   * - **First time** (`replaces` null): one OPENING journal is posted.
   * - **The same balances again:** nothing is posted, and `replayed` is
   *   true. This holds whatever `replaces` says, so a request sent twice
   *   is safe.
   * - **Other balances, with `replaces` null or naming another journal
   *   than the one that stands:** refused (LEDGER_OPENING_BALANCES_EXIST),
   *   with the id of the one that stands.
   * - **`replaces` given for a business that has no opening:** refused
   *   (LEDGER_JOURNAL_NOT_FOUND).
   * - **Replacing** (`replaces` names the journal that stands): the journal
   *   is reversed on its own date and the new one posted, in one unit of
   *   work. Refused once HK's limit is reached
   *   (LEDGER_OPENING_NOT_REPLACEABLE), and when the old journal's period
   *   is no longer open (the ledger's own refusals for a closed date).
   * - **Before the day given the accounts must hold nothing**, apart from
   *   an opening that is being replaced (`held_before`).
   * - A refusal leaves nothing: no journal, no reversal, no audit record.
   * - The audit trail records which journals, never an amount.
   */
  postOpeningBalances(
    input: PostOpeningBalancesInput,
  ): Promise<PostedOpeningBalances>;
}

const denied = (): DomainError =>
  new DomainError(
    LEDGER_ERRORS.ACCESS_DENIED,
    'You do not have access to do this.',
    { kind: 'forbidden' },
  );

/** Whether a stored opening is the one these balances would post. */
const sameBalances = (journal: JournalEntry, draft: JournalDraft): boolean =>
  journal.postingDate === draft.postingDate &&
  journal.lines.length === draft.lines.length &&
  journal.lines.every((line, index) => {
    const other = draft.lines[index];
    return (
      other !== undefined &&
      line.accountId === other.accountId &&
      line.branchId === other.branchId &&
      (line.contactId ?? null) === (other.contactId ?? null) &&
      Decimal.from(line.debit).equals(other.debit) &&
      Decimal.from(line.credit).equals(other.credit)
    );
  });

export const createOpeningBalances = (
  options: OpeningBalancesOptions,
): OpeningBalancesService => {
  const {
    ledger,
    chart,
    profiles,
    gate,
    unitOfWork,
    newId,
    audit,
    today,
    events,
  } = options;

  const may = (actor: Actor, needed: string): boolean =>
    actor.isOwner || actor.permissions.includes(needed);

  const contextNow = async (): Promise<LedgerContext> => {
    const profile = await profiles.current();
    return {
      chart: await chart.chart(),
      periods: await ledger.listPeriods(),
      lockDate: profile.lockDate,
      mayPostToSoftClosed: false,
      functionalCurrency: profile.functionalCurrency,
    };
  };

  /** The opening that stands, and its place in the sequence; null for none. */
  const standing = async (): Promise<{
    journal: JournalEntry;
    sequence: number;
  } | null> => {
    let found: { journal: JournalEntry; sequence: number } | null = null;
    for (let n = 1; n <= OPENING_RULES.replacements + 1; n += 1) {
      const event = await ledger.findEvent(openingBalancesEventId(n));
      if (event?.status !== 'posted') break;
      const journal = await ledger.findJournal(event.journalId);
      if (!journal) break;
      found = { journal, sequence: n };
    }
    return found;
  };

  const stateOf = (
    found: { journal: JournalEntry; sequence: number },
    context: LedgerContext,
  ): OpeningBalancesState => ({
    journal: found.journal,
    replacements: found.sequence - 1,
    mayReplace:
      found.sequence <= OPENING_RULES.replacements &&
      judgePostingDate(found.journal.postingDate, context).block === null,
  });

  /** Whether any account holds a balance from before a day. */
  const holdsBefore = async (asOf: unknown): Promise<boolean> => {
    // A day that is not a date is refused by the plan, not looked up.
    if (typeof asOf !== 'string' || !parseLocalDate(asOf).ok) return false;
    const earlier = await ledger.sumLinesBefore({ before: asOf });
    return earlier.some(
      (account) => !Decimal.from(account.debit).equals(account.credit),
    );
  };

  return {
    getOpeningBalances: (input) =>
      unitOfWork.tenant(input.scope, async () => {
        await gate.enter(input.actor);
        if (!may(input.actor, 'accounts:view')) throw denied();
        const found = await standing();
        return found ? stateOf(found, await contextNow()) : null;
      }),

    postOpeningBalances: (input) =>
      unitOfWork.tenant(input.scope, async () => {
        await gate.enter(input.actor);
        // An opening is the whole business's: not for someone limited to branches.
        if (
          !may(input.actor, OPENING_BALANCES_PERMISSION) ||
          (input.actor.branchIds ?? null) !== null
        ) {
          throw denied();
        }
        // Two requests for the same business wait for each other here.
        await ledger.lockEvent(openingBalancesEventId(1));
        if (typeof input.asOf === 'string') {
          await openMissingFiscalYears({ ledger, newId, today }, input.asOf);
        }
        // A posting like any other: it waits for a period that is closing.
        await ledger.lockCalendar('read');
        const context = await contextNow();
        const plan = (sequence: number, heldBefore: boolean) =>
          planOpeningBalances(
            {
              asOf: input.asOf,
              lines: input.lines,
              difference: input.difference,
              sequence,
              heldBefore,
            },
            context,
          );
        const summary = {
          asOf: String(input.asOf),
          lines: input.lines.length,
        };

        const current = await standing();
        if (!current) {
          if (input.replaces !== null) {
            throw new DomainError(
              LEDGER_ERRORS.JOURNAL_NOT_FOUND,
              'The journal was not found.',
              { kind: 'not-found' },
            );
          }
          const first = plan(1, await holdsBefore(input.asOf));
          if (!first.ok) throw first.error;
          const journal = await storeJournal(
            ledger,
            newId,
            first.value.draft,
            events,
          );
          await audit?.record(input.scope, {
            actorUserId: input.actor.userId,
            action: 'create',
            entityType: 'core.opening_balances',
            entityId: journal.id,
            details: summary,
          });
          return {
            ...stateOf({ journal, sequence: 1 }, context),
            difference: first.value.difference,
            reversal: null,
            replayed: false,
          };
        }

        // The balances that stand, sent again: nothing to do.
        const again = plan(current.sequence, false);
        if (again.ok && sameBalances(current.journal, again.value.draft)) {
          return {
            ...stateOf(current, context),
            difference: again.value.difference,
            reversal: null,
            replayed: true,
          };
        }
        if (input.replaces !== current.journal.id) {
          throw new DomainError(
            LEDGER_ERRORS.OPENING_BALANCES_EXIST,
            'The business already has opening balances.',
            { kind: 'conflict', details: { journalId: current.journal.id } },
          );
        }
        if (current.sequence > OPENING_RULES.replacements) {
          throw new DomainError(
            LEDGER_ERRORS.OPENING_NOT_REPLACEABLE,
            'The opening balances can no longer be replaced.',
            { kind: 'conflict' },
          );
        }

        // Undone on its own date, so that nothing of it stands on any day.
        const undo = planReversal(
          current.journal,
          {
            postingDate: current.journal.postingDate,
            eventId: openingReversalEventId(current.sequence),
            reversedBy: await ledger.findReversalOf(current.journal.id),
          },
          context,
        );
        if (!undo.ok) throw undo.error;
        const reversal = await storeJournal(ledger, newId, undo.value, events);
        // Looked at after the undoing: the old opening no longer counts.
        const next = plan(current.sequence + 1, await holdsBefore(input.asOf));
        if (!next.ok) throw next.error;
        const journal = await storeJournal(
          ledger,
          newId,
          next.value.draft,
          events,
        );
        await audit?.record(input.scope, {
          actorUserId: input.actor.userId,
          action: 'update',
          entityType: 'core.opening_balances',
          entityId: journal.id,
          details: {
            ...summary,
            replaces: current.journal.id,
            reversal: reversal.id,
          },
        });
        return {
          ...stateOf({ journal, sequence: current.sequence + 1 }, context),
          difference: next.value.difference,
          reversal,
          replayed: false,
        };
      }),
  };
};
