import {
  LEDGER_ERRORS,
  STARTING_MONEY_RULES,
  judgePostingDate,
  planReversal,
  planStartingMoney,
  startingMoneyEventId,
  startingMoneyReversalEventId,
  type JournalDraft,
  type JournalEntry,
  type LedgerContext,
  type StartingCapital,
  type StartingCost,
} from '@hk/core/ledger/domain';
import { Decimal, DomainError, parseLocalDate } from '@hk/platform/universal';
import { OPENING_BALANCES_PERMISSION } from './opening-balances';
import { dayOf, openMissingFiscalYears } from './open-fiscal-years';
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
 * A new business's starting money (ADR 0142): what its owners put in and
 * the first costs they paid themselves, posted by core as one journal, for
 * every business, with or without Accounting. The rules of the journal are
 * core/ledger/domain's (`planStartingMoney`).
 */

export const STARTING_MONEY_USE_CASES = {
  getStartingMoney: { name: 'core.ledger.get_starting_money', offline: false },
  postStartingMoney: {
    name: 'core.ledger.post_starting_money',
    offline: false,
  },
} as const;

export interface StartingMoneyOptions {
  ledger: LedgerRepository;
  chart: ChartReader;
  /** Gives the business's ownership (ADR 0142) and functional currency. */
  profiles: LedgerProfiles;
  gate: BusinessGate;
  unitOfWork: LedgerUnitOfWork;
  /** Makes ids: a UUID v7 generator in production. */
  newId: () => string;
  audit?: LedgerAudit;
  /** Where each journal posted is announced (ADR 0113). */
  events?: LedgerEvents;
  /**
   * The business's own date today (ADR 0053): the starting money may not
   * be dated after it, and the fiscal years up to it may be opened.
   */
  today: Today;
}

interface InBusiness {
  scope: BusinessScope;
  actor: Actor;
}

/** The starting money a business has now. */
export interface StartingMoneyState {
  /** The journal that stands. */
  journal: JournalEntry;
  /** How many times it has been replaced: 0 after the first posting. */
  replacements: number;
  /** Whether it may still be replaced: the limit is not reached and its period is open. */
  mayReplace: boolean;
}

export interface PostStartingMoneyInput extends InBusiness {
  /** The day the money came in. */
  date: unknown;
  capital: readonly StartingCapital[];
  costs: readonly StartingCost[];
  /** The id of the journal this one replaces, as the person saw it; null for none. */
  replaces: string | null;
}

export interface PostedStartingMoney extends StartingMoneyState {
  /** The journal that undid the one replaced; null for a first posting. */
  reversal: JournalEntry | null;
  /** True when these same figures were already the ones that stand. */
  replayed: boolean;
}

export interface StartingMoneyService {
  /** The starting money that stands, or null. Needs `accounts:view`. */
  getStartingMoney(input: InBusiness): Promise<StartingMoneyState | null>;

  /**
   * Posts the business's starting money, or replaces it, with the rules of
   * opening balances (ADR 0058, ADR 0142):
   *
   * - **Who:** the owner, or someone holding `accounts:opening_balances`,
   *   acting for the whole business (LEDGER_ACCESS_DENIED otherwise).
   * - **The same figures again:** nothing is posted; `replayed` is true.
   * - **Other figures** must name the journal that stands in `replaces`
   *   (LEDGER_STARTING_MONEY_EXISTS, with its id); `replaces` for a
   *   business that has none is LEDGER_JOURNAL_NOT_FOUND.
   * - **Replacing:** once, while its period is open; the journal is
   *   reversed on its own date and the new one posted, in one unit of work
   *   (LEDGER_STARTING_MONEY_NOT_REPLACEABLE after that).
   * - Missing fiscal years up to the date are opened.
   * - A refusal leaves nothing; the audit trail never records an amount.
   */
  postStartingMoney(
    input: PostStartingMoneyInput,
  ): Promise<PostedStartingMoney>;
}

const denied = (): DomainError =>
  new DomainError(
    LEDGER_ERRORS.ACCESS_DENIED,
    'You do not have access to do this.',
    { kind: 'forbidden' },
  );

/** Whether a journal holds the lines of a draft, on the same day. */
const sameLines = (journal: JournalEntry, draft: JournalDraft): boolean =>
  journal.postingDate === draft.postingDate &&
  journal.lines.length === draft.lines.length &&
  journal.lines.every((line, index) => {
    const other = draft.lines[index];
    return (
      other !== undefined &&
      line.accountId === other.accountId &&
      line.branchId === other.branchId &&
      (line.memo ?? null) === (other.memo ?? null) &&
      Decimal.from(line.debit).equals(other.debit) &&
      Decimal.from(line.credit).equals(other.credit)
    );
  });

export const createStartingMoney = (
  options: StartingMoneyOptions,
): StartingMoneyService => {
  const { ledger, chart, profiles, gate, unitOfWork, newId, audit, today } =
    options;
  const events = options.events;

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

  /** The starting money that stands, and which posting it is. */
  const standing = async (): Promise<{
    journal: JournalEntry;
    sequence: number;
  } | null> => {
    let found: { journal: JournalEntry; sequence: number } | null = null;
    for (let n = 1; n <= STARTING_MONEY_RULES.replacements + 1; n += 1) {
      const event = await ledger.findEvent(startingMoneyEventId(n));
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
  ): StartingMoneyState => ({
    journal: found.journal,
    replacements: found.sequence - 1,
    mayReplace:
      found.sequence <= STARTING_MONEY_RULES.replacements &&
      judgePostingDate(found.journal.postingDate, context).block === null,
  });

  return {
    getStartingMoney: (input) =>
      unitOfWork.tenant(input.scope, async () => {
        await gate.enter(input.actor);
        if (!may(input.actor, 'accounts:view')) throw denied();
        const found = await standing();
        return found ? stateOf(found, await contextNow()) : null;
      }),

    postStartingMoney: (input) =>
      unitOfWork.tenant(input.scope, async () => {
        await gate.enter(input.actor);
        // The starting money is the whole business's: not for someone limited to branches.
        if (
          !may(input.actor, OPENING_BALANCES_PERMISSION) ||
          (input.actor.branchIds ?? null) !== null
        ) {
          throw denied();
        }
        const { ownership } = await profiles.current();
        if (ownership === undefined) {
          throw new DomainError(
            LEDGER_ERRORS.STARTING_MONEY_INVALID,
            'The business’s legal form does not say who owns it.',
            { kind: 'validation', details: { reason: 'ownership_unknown' } },
          );
        }
        const day = await dayOf(today);
        // Two requests for the same business wait for each other here.
        await ledger.lockEvent(startingMoneyEventId(1));
        // A year is opened only for a date the plan can take.
        if (
          typeof input.date === 'string' &&
          parseLocalDate(input.date).ok &&
          input.date <= day
        ) {
          await openMissingFiscalYears({ ledger, newId, today }, input.date);
        }
        // A posting like any other: it waits for a period that is closing.
        await ledger.lockCalendar('read');
        const context = await contextNow();
        const plan = (sequence: number) =>
          planStartingMoney(
            {
              date: input.date,
              ownership,
              capital: input.capital,
              costs: input.costs,
              sequence,
              today: day,
            },
            context,
          );
        // How many, never how much: the audit trail records no amount.
        const summary = {
          date: String(input.date),
          capital: input.capital.length,
          costs: input.costs.length,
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
          const first = plan(1);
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
            entityType: 'core.starting_money',
            entityId: journal.id,
            details: summary,
          });
          return {
            ...stateOf({ journal, sequence: 1 }, context),
            reversal: null,
            replayed: false,
          };
        }

        // The figures that stand, sent again: nothing to do.
        const again = plan(current.sequence);
        if (again.ok && sameLines(current.journal, again.value.draft)) {
          return {
            ...stateOf(current, context),
            reversal: null,
            replayed: true,
          };
        }
        if (input.replaces !== current.journal.id) {
          throw new DomainError(
            LEDGER_ERRORS.STARTING_MONEY_EXISTS,
            'The business already has its starting money.',
            { kind: 'conflict', details: { journalId: current.journal.id } },
          );
        }
        if (current.sequence > STARTING_MONEY_RULES.replacements) {
          throw new DomainError(
            LEDGER_ERRORS.STARTING_MONEY_NOT_REPLACEABLE,
            'The starting money can no longer be replaced.',
            { kind: 'conflict' },
          );
        }

        // Undone on its own date, so that nothing of it stands on any day.
        const undo = planReversal(
          current.journal,
          {
            postingDate: current.journal.postingDate,
            eventId: startingMoneyReversalEventId(current.sequence),
            reversedBy: await ledger.findReversalOf(current.journal.id),
          },
          context,
        );
        if (!undo.ok) throw undo.error;
        const next = plan(current.sequence + 1);
        if (!next.ok) throw next.error;
        const reversal = await storeJournal(ledger, newId, undo.value, events);
        const journal = await storeJournal(
          ledger,
          newId,
          next.value.draft,
          events,
        );
        await audit?.record(input.scope, {
          actorUserId: input.actor.userId,
          action: 'update',
          entityType: 'core.starting_money',
          entityId: journal.id,
          details: {
            ...summary,
            replaces: current.journal.id,
            reversal: reversal.id,
          },
        });
        return {
          ...stateOf({ journal, sequence: current.sequence + 1 }, context),
          reversal,
          replayed: false,
        };
      }),
  };
};
