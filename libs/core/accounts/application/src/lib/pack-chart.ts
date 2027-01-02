import { ACCOUNT_ERRORS, type Account } from '@hk/core/accounts/domain';
import type { CountryPack } from '@hk/country-packs/kernel';
import { DomainError, type Result } from '@hk/platform/universal';
import type { AccountRepository, ChartProfile, ChartProfiles } from './ports';

/**
 * The chart of accounts as the ledger needs it, and the chart's own profile
 * as the country pack gives it. Both are given to the services where the
 * server is put together.
 */

/**
 * The ledger's `ChartReader`: the whole chart of the business, archived
 * accounts included, read in the unit of work the ledger has open.
 */
export const createChartReader = (
  accounts: Pick<AccountRepository, 'list'>,
): { chart(): Promise<Account[]> } => ({
  chart: () => accounts.list(),
});

export interface PackChartProfilesOptions {
  /**
   * The business the unit of work is open for: core/tenancy. Only its
   * country is used.
   */
  business: { current(): Promise<{ country: string }> };
  /** The country packs, by country: the pack registry has this shape. */
  packs: { find(code: string): Result<Pick<CountryPack, 'chart'>> };
  /**
   * The products the business can use now: core/entitlements. Called
   * inside the chart's unit of work.
   */
  enabledProducts: () => Promise<readonly string[]>;
}

/**
 * `ChartProfiles` from the country pack of the current business.
 *
 * - The template is the pack's first: the one offered at onboarding.
 * - The code pattern is the pack's, or none.
 * - The roles that must be held are the pack's for `core`, and for each
 *   product the business can use now.
 */
export const createPackChartProfiles = (
  options: PackChartProfilesOptions,
): ChartProfiles => ({
  current: async (): Promise<ChartProfile> => {
    const business = await options.business.current();
    const pack = options.packs.find(business.country);
    if (!pack.ok) throw pack.error;
    const { chart } = pack.value;
    const [template] = chart.templates;
    if (!template) {
      // A mistake in the country's pack, not in the request.
      throw new DomainError(
        ACCOUNT_ERRORS.CHART_INVALID,
        'The country pack has no chart template.',
        { kind: 'invariant' },
      );
    }
    const enabled = await options.enabledProducts();
    const requiredRoles = new Set<string>();
    for (const [owner, roles] of Object.entries(chart.requiredRoles)) {
      if (owner !== 'core' && !enabled.includes(owner)) continue;
      for (const role of roles) requiredRoles.add(role);
    }
    return {
      template,
      codePattern: chart.codePattern ?? null,
      requiredRoles: [...requiredRoles],
      productRoles: chart.requiredRoles,
    };
  },
});
