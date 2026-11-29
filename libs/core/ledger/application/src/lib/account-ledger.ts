import { notImplemented } from './not-implemented';
import type { ChartReader, LedgerProfiles, LedgerRepository } from './ports';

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
  /** Today's date where the business is: "2026-03-20". */
  today: () => string;
}

export interface AccountLedgerAdapter {
  /** Whether a journal line has ever been posted to the account. */
  hasPostings(accountId: string): Promise<boolean>;
  /** Whether the account holds nothing, in every currency. */
  balanceIsZero(accountId: string): Promise<boolean>;
  /**
   * Posts the journals that move the whole balance of one account to
   * another, dated today: one per currency. An account that holds nothing
   * gives none. Asked twice with the same key, it posts once.
   */
  reclassBalance(input: {
    fromAccountId: string;
    toAccountId: string;
    actorUserId: string;
    idempotencyKey: string;
  }): Promise<void>;
}

export const createAccountLedger: (
  options: AccountLedgerOptions,
) => AccountLedgerAdapter = () => notImplemented();
