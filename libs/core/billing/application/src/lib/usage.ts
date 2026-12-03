import type { UsageCounts } from '@hk/core/billing/domain';
import type { BusinessScope, UsageReader } from './ports';

/**
 * What a business uses of each meter, from everyone who counts one (ADR
 * 0060): identity counts users, tenancy counts branches and warehouses,
 * and each product will count its own.
 *
 * A meter two sources both count is added up. A source that fails makes
 * the whole count fail: a charge is never worked out from part of what a
 * business uses.
 */
export const createUsageReader = (
  sources: readonly {
    counts(scope: BusinessScope): Promise<UsageCounts>;
  }[],
): UsageReader => ({
  counts: async (scope) => {
    const total: Record<string, number> = {};
    for (const source of sources) {
      for (const [meter, used] of Object.entries(await source.counts(scope))) {
        total[meter] = (total[meter] ?? 0) + used;
      }
    }
    return total;
  },
});
