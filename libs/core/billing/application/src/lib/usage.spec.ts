import type { BusinessScope } from './ports';
import { createUsageReader } from './usage';

// Every id in this file is invented.

const SHOP: BusinessScope = {
  tenantId: '018f0000-0000-7000-8000-00000000f001',
  businessId: '018f0000-0000-7000-8000-00000000b001',
};
const DEPOT: BusinessScope = {
  tenantId: '018f0000-0000-7000-8000-00000000f001',
  businessId: '018f0000-0000-7000-8000-00000000b002',
};

const fixed = (
  counts: Record<string, Record<string, number>>,
): { counts(scope: BusinessScope): Promise<Record<string, number>> } => ({
  counts: async (scope) => counts[scope.businessId] ?? {},
});

describe('what a business uses, from everyone who counts a meter', () => {
  it('counts nothing when nobody counts', async () => {
    expect(await createUsageReader([]).counts(SHOP)).toEqual({});
  });

  it('puts together the meters each source counts', async () => {
    const usage = createUsageReader([
      fixed({ [SHOP.businessId]: { users: 3 } }),
      fixed({ [SHOP.businessId]: { branches: 2, warehouses: 1 } }),
    ]);
    expect(await usage.counts(SHOP)).toEqual({
      users: 3,
      branches: 2,
      warehouses: 1,
    });
  });

  it('adds up a meter two sources both count', async () => {
    const usage = createUsageReader([
      fixed({ [SHOP.businessId]: { users: 3, employees: 4 } }),
      fixed({ [SHOP.businessId]: { employees: 6 } }),
    ]);
    expect(await usage.counts(SHOP)).toEqual({ users: 3, employees: 10 });
  });

  it('asks each source for the business in question', async () => {
    const usage = createUsageReader([
      fixed({
        [SHOP.businessId]: { users: 3 },
        [DEPOT.businessId]: { users: 1 },
      }),
    ]);
    expect(await usage.counts(DEPOT)).toEqual({ users: 1 });
  });

  it('fails as a whole when one source fails: a charge is never worked out from part of the usage', async () => {
    const usage = createUsageReader([
      fixed({ [SHOP.businessId]: { users: 3 } }),
      {
        counts: async () => {
          throw new Error('the count could not be read');
        },
      },
    ]);
    await expect(usage.counts(SHOP)).rejects.toThrow(
      'the count could not be read',
    );
  });
});
