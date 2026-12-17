import {
  isZeroBalance,
  planReclass,
  type LedgerContext,
} from '@hk/core/ledger/domain';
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
 * The ledger, as the chart of accounts needs it.
 *
 * core/accounts asks three things of the ledger through its `AccountLedger`
 * port: whether an account has postings, whether its balance is zero, and
 * to move an account's balance to the sub-account that takes it over. This
 * is the ledger's answer. It has the port's shape, and is given to
 * `createChartOfAccounts` where the server is put together.
 *
 * Every call runs inside the unit of work the chart's use case has open,
 * and opens none of its own. So a reclass journal is posted with the
 * change to the chart or not at all.
 */
export interface AccountLedgerOptions {
  ledger: LedgerRepository;
  chart: ChartReader;
  profiles: LedgerProfiles;
  /** Makes ids: a UUID v7 generator in production. */
  newId: () => string;
  /**
   * Today's date where the business is: "2026-03-20".
   *
   * A balance is moved on that day. When it is in a fiscal year that
   * follows the last one, that year is opened first, as the ledger's own
   * postings do (ADR 0053, `LedgerOptions.today`). Asked once for each
   * balance moved, inside the chart's unit of work (`Today`).
   */
  today: Today;
  /**
   * Optional: where each journal posted is announced (ADR 0113). The server
   * always gives it; core's Postgres route tests check it.
   */
  events?: LedgerEvents;
}

export interface AccountLedgerAdapter {
  /** Whether a journal line has ever been posted to the account. */
  hasPostings(accountId: string): Promise<boolean>;
  /** Whether the account holds nothing, in every currency. */
  balanceIsZero(accountId: string): Promise<boolean>;
  /**
   * Posts the journals that move the whole balance of one account to
   * another, dated today: one per currency. An account that holds nothing
   * gives none, so asked twice it posts once.
   */
  reclassBalance(input: {
    fromAccountId: string;
    toAccountId: string;
    actorUserId: string;
    idempotencyKey: string;
  }): Promise<void>;
}

export const createAccountLedger = (
  options: AccountLedgerOptions,
): AccountLedgerAdapter => {
  const { ledger, chart, profiles, newId, today, events } = options;

  return {
    hasPostings: (accountId) => ledger.hasPostings(accountId),
    balanceIsZero: async (accountId) =>
      isZeroBalance(await ledger.sumBalances({ accountId })),
    reclassBalance: async (input) => {
      // Today's year, when it follows the last one.
      const day = await dayOf(today);
      await openMissingFiscalYears({ ledger, newId, today }, day);
      // A posting like any other: it waits for a period that is closing.
      await ledger.lockCalendar('read');
      const profile = await profiles.current();
      const context: LedgerContext = {
        chart: await chart.chart(),
        periods: await ledger.listPeriods(),
        lockDate: profile.lockDate,
        // It follows from a change to the chart, not from an accountant's
        // decision to post into a period that is being closed.
        mayPostToSoftClosed: false,
        functionalCurrency: profile.functionalCurrency,
      };
      const plan = planReclass(
        // Each contact's share moves under their own name.
        await ledger.sumBalances({
          accountId: input.fromAccountId,
          byContact: true,
        }),
        {
          fromAccountId: input.fromAccountId,
          toAccountId: input.toAccountId,
          postingDate: day,
          requestId: input.idempotencyKey,
        },
        context,
      );
      if (!plan.ok) throw plan.error;
      // Asked again, there is nothing left to move and so nothing to post.
      // Should a balance ever be there with the same key, the ledger's
      // one-journal-per-event index refuses it: it is not passed over.
      for (const draft of plan.value) {
        await storeJournal(ledger, newId, draft, events);
      }
    },
  };
};
