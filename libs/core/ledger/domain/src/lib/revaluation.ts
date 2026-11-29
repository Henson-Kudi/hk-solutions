import type { Result, RoundingMode } from '@hk/platform/universal';
import type { JournalDraft, LedgerContext } from './journal';
import { notImplemented } from './not-implemented';
import type { AccountTotal } from './totals';

/**
 * Revaluing what a business holds in foreign money.
 *
 * A receivable of 10 in foreign money was booked at the rate of its day.
 * At the end of a period it is worth 10 at that day's rate, and the books
 * must say so. The difference is an exchange gain or loss.
 *
 * Only money and amounts owed are revalued: receivables and payables
 * ("trade"), and cash, bank and wallets ("financial"). Which accounts are
 * which is told by their subtype, and the country's pack says which
 * subtypes belong to each.
 */

/** The subtypes of the accounts that are revalued, by class. */
export interface RevaluationClasses {
  trade: readonly string[];
  financial: readonly string[];
}

/**
 * Plans the journals that bring balances in foreign money to a rate: one
 * per currency.
 *
 * For each account, branch and currency, the balance in foreign money times
 * the rate is what the books should show; what they show now is the
 * functional balance. The difference goes on the account, and the other
 * side to the gain or the loss account of its class, per branch. Gains and
 * losses are not netted against each other.
 *
 * `totals` is what every account holds through `asOf`, from the ledger.
 * Revaluing twice at the same rate changes nothing the second time: there
 * is no difference left.
 */
export const planRevaluation: (
  totals: readonly AccountTotal[],
  input: {
    /** The last day of a period. */
    asOf: unknown;
    /** One unit of each foreign currency in the functional currency. */
    rates: unknown;
    /** Makes the revaluation safe to ask for twice. */
    requestId: string;
    classes: RevaluationClasses;
    rounding?: RoundingMode;
  },
  context: LedgerContext,
) => Result<JournalDraft[]> = () => notImplemented();
