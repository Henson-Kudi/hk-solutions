import type {
  BusinessOwnership,
  PostingRule,
  RevaluationClasses,
} from '@hk/core/ledger/domain';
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
  business: {
    current(): Promise<{
      country: string;
      currency: string;
      /** The key of its legal form: its pack says who owns it (ADR 0142). */
      legalForm?: string;
    }>;
  };
  /** The country packs, by country: the pack registry has this shape. */
  packs: {
    find(code: string): Result<{
      postingRules: { rules: readonly PostingRule[] };
      /** How the pack revalues foreign money (ADR 0118). */
      chart?: { revaluation?: RevaluationClasses };
      /** The legal forms, each with who owns a business of it (ADR 0142). */
      business?: {
        legalForms: readonly { key: string; ownership: BusinessOwnership }[];
      };
    }>;
  };
}

/**
 * `LedgerProfiles` from the country pack of the current business.
 *
 * - The functional currency is the business's own.
 * - The posting rules are the pack's. A business cannot change them yet.
 * - Which accounts are revalued, and how, is the pack's (ADR 0118).
 * - Who owns the business is its legal form's, in the pack (ADR 0142):
 *   left out when the pack does not know the form.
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
    const revaluation = pack.value.chart?.revaluation;
    const ownership = pack.value.business?.legalForms.find(
      (form) => form.key === business.legalForm,
    )?.ownership;
    return {
      functionalCurrency: business.currency,
      rules: pack.value.postingRules.rules,
      lockDate: null,
      redirectClosedPeriods: false,
      // Left out when the pack does not say how: the business cannot revalue.
      ...(revaluation === undefined ? {} : { revaluation }),
      ...(ownership === undefined ? {} : { ownership }),
    };
  },
});
