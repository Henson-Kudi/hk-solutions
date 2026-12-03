import type { PostingRule } from '@hk/core/ledger/domain';
import type { Result } from '@hk/platform/universal';
import type { LedgerProfile, LedgerProfiles } from './ports';

/**
 * The ledger's profile, as the country pack and the business give it. It
 * is given to the ledger where the server is put together.
 */
export interface PackLedgerProfilesOptions {
  /**
   * The business the unit of work is open for: core/tenancy. Its country
   * names the pack, and its currency is the one its books are kept in.
   */
  business: { current(): Promise<{ country: string; currency: string }> };
  /** The country packs, by country: the pack registry has this shape. */
  packs: {
    find(
      code: string,
    ): Result<{ postingRules: { rules: readonly PostingRule[] } }>;
  };
}

/**
 * `LedgerProfiles` from the country pack of the current business.
 *
 * - The functional currency is the business's own.
 * - The posting rules are the pack's. A business cannot change them yet.
 * - There is no lock date, and a posting dated in a closed period is not
 *   moved to the next open one: both are choices of the business that
 *   nothing stores yet. Closing a period still stops postings to it.
 */
export const createPackLedgerProfiles = (
  options: PackLedgerProfilesOptions,
): LedgerProfiles => ({
  current: async (): Promise<LedgerProfile> => {
    const business = await options.business.current();
    const pack = options.packs.find(business.country);
    if (!pack.ok) throw pack.error;
    return {
      functionalCurrency: business.currency,
      rules: pack.value.postingRules.rules,
      lockDate: null,
      redirectClosedPeriods: false,
    };
  },
});
