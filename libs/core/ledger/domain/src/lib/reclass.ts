import type { Result } from '@hk/platform/universal';
import type { JournalDraft, LedgerContext } from './journal';
import { notImplemented } from './not-implemented';
import type { AccountTotal } from './totals';

/**
 * Moving the whole balance of one account to another.
 *
 * It is what happens when an account in use gains its first sub-account:
 * the account becomes a parent, a parent is not posted to, and so what it
 * held moves to the sub-account that takes it over (core/accounts). History
 * is not rewritten: journals are posted, dated the day of the move.
 */

/**
 * Plans the journals that move an account's balance to another: one per
 * currency of document, with a pair of lines per branch, so each branch's
 * balance and each currency's amount arrive where they were.
 *
 * `totals` is what the account holds, from the ledger. An account that
 * holds nothing gives no journal.
 *
 * The account moved from may have just become a parent. These journals are
 * the one case where a line goes to an account with sub-accounts: to empty
 * it. Every other check a journal passes still applies, to both accounts.
 */
export const planReclass: (
  totals: readonly AccountTotal[],
  input: {
    fromAccountId: string;
    toAccountId: string;
    postingDate: unknown;
    /** Makes the move safe to ask for twice. */
    requestId: string;
  },
  context: LedgerContext,
) => Result<JournalDraft[]> = () => notImplemented();
