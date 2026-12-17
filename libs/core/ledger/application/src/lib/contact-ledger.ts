import {
  LEDGER_ERRORS,
  contactOpeningEventId,
  planContactOpening,
  type JournalEntry,
  type LedgerContext,
  type OpeningSide,
  type PartyKind,
} from '@hk/core/ledger/domain';
import { Decimal, DomainError } from '@hk/platform/universal';
import { dayOf, openMissingFiscalYears } from './open-fiscal-years';
import type {
  ChartReader,
  LedgerEvents,
  LedgerProfiles,
  LedgerRepository,
  Today,
} from './ports';
import { storeJournal } from './store-journal';

/**
 * The ledger, as core/contacts needs it: to post a contact's opening
 * balance (ADR 0035). It has the shape of the contacts' `ContactLedger`
 * port, and is given to `createContacts` where the server is put together.
 *
 * Every call runs inside the unit of work the contacts' use case has open,
 * and opens none of its own. So the opening balance is posted with the
 * contact's change or not at all.
 */
export interface ContactLedgerOptions {
  ledger: LedgerRepository;
  chart: ChartReader;
  profiles: LedgerProfiles;
  /** Makes ids: a UUID v7 generator in production. */
  newId: () => string;
  /**
   * Today's date where the business is: "2026-03-20".
   *
   * An opening balance is dated that day, or the day asked. When it is in a fiscal year that
   * follows the last one, that year is opened first, as the ledger's own
   * postings do (ADR 0053, `LedgerOptions.today`). Asked inside the
   * contacts' unit of work, and only when no day was given (`Today`).
   */
  today: Today;
  /**
   * Optional: where each journal posted is announced (ADR 0113). The server
   * always gives it; core's Postgres route tests check it.
   */
  events?: LedgerEvents;
}

export interface ContactOpeningRequest {
  contactId: string;
  kind: PartyKind;
  /** The contact's own collective account, or null for its role's. */
  collectiveAccountId: string | null;
  /** In the functional currency. */
  amount: string;
  side: OpeningSide;
  offsetAccountId: string;
  branchId: string;
  /** The day the balance is recorded at; today when left out. */
  asOf?: string;
}

export interface ContactOpeningPosted {
  journalId: string;
  journalNumber: string;
  /** True when the same opening balance had been posted already. */
  replayed: boolean;
}

export interface ContactLedgerAdapter {
  /**
   * Posts a contact's opening balance as an OPENING journal. Once per
   * contact and kind: asked again with the same balance it posts nothing
   * and says so; with another, it is refused (LEDGER_OPENING_EXISTS).
   */
  postOpeningBalance(
    request: ContactOpeningRequest,
  ): Promise<ContactOpeningPosted>;
}

/** Whether a stored journal is the one this request would post. */
const sameOpening = (
  journal: JournalEntry,
  planned: {
    lines: readonly { accountId: string; debit: string; credit: string }[];
  },
): boolean =>
  journal.lines.length === planned.lines.length &&
  journal.lines.every((line, index) => {
    const other = planned.lines[index];
    return (
      other !== undefined &&
      line.accountId === other.accountId &&
      Decimal.from(line.debit).equals(other.debit) &&
      Decimal.from(line.credit).equals(other.credit)
    );
  });

export const createContactLedger = (
  options: ContactLedgerOptions,
): ContactLedgerAdapter => {
  const { ledger, chart, profiles, newId, today, events } = options;

  return {
    postOpeningBalance: async (request) => {
      const eventId = contactOpeningEventId(request.contactId, request.kind);
      // Two requests for the same contact wait for each other here.
      await ledger.lockEvent(eventId);
      // The year the balance is dated in, when it follows the last one.
      const day = request.asOf ?? (await dayOf(today));
      await openMissingFiscalYears({ ledger, newId, today }, day);
      // A posting like any other: it waits for a period that is closing.
      await ledger.lockCalendar('read');
      const profile = await profiles.current();
      const context: LedgerContext = {
        chart: await chart.chart(),
        periods: await ledger.listPeriods(),
        lockDate: profile.lockDate,
        mayPostToSoftClosed: false,
        functionalCurrency: profile.functionalCurrency,
      };
      const plan = planContactOpening(
        { ...request, postingDate: day },
        context,
      );
      if (!plan.ok) throw plan.error;

      const found = await ledger.findEvent(eventId);
      if (found?.status === 'posted') {
        const journal = await ledger.findJournal(found.journalId);
        if (journal && sameOpening(journal, plan.value)) {
          return {
            journalId: journal.id,
            journalNumber: journal.number,
            replayed: true,
          };
        }
        throw new DomainError(
          LEDGER_ERRORS.OPENING_EXISTS,
          'The contact already has an opening balance.',
          { kind: 'conflict' },
        );
      }

      const journal = await storeJournal(ledger, newId, plan.value, events);
      return {
        journalId: journal.id,
        journalNumber: journal.number,
        replayed: false,
      };
    },
  };
};
