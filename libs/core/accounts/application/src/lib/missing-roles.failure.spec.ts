import { createTestChart, type Account } from '@hk/core/accounts/domain';
import { TEST_BRANCH_1 } from '@hk/core/accounts/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError, localizedText } from '@hk/platform/universal';
import { createChartOfAccounts } from './chart-of-accounts';
import {
  createFakeAccountLedger,
  createFakeBusinessGate,
  createFixedChartProfiles,
  createInMemoryAccountsStore,
  createRecordingAccountsAudit,
} from './in-memory';
import type { Actor, BusinessScope } from './ports';

/**
 * FAILURE-PATH TESTS FOR A MONEY PATH (ADR 0145). Written, reviewed and
 * merged before the code, marked `it.failing`. When the code lands,
 * `it.failing` becomes `it` and nothing else in a test changes. If a test
 * looks wrong, stop and raise it. Do not edit it to make the code pass.
 *
 * Which roles a chart lacks for the products a business is about to start:
 * what choosing products checks before it starts a subscription. The test
 * profile's roles are made up (in-memory.ts): core needs cash, bank and
 * mobile money; Sales needs customers, sales of goods and VAT on sales;
 * Purchases and Inventory need others. The seeded chart holds cash, bank,
 * customers, retained earnings and sales of goods, not mobile money.
 *
 * Every name and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const viewer: Actor = {
  userId: id(0xa3),
  isOwner: false,
  permissions: ['accounts:view'],
};
const stranger: Actor = { userId: id(0xa4), isOwner: false, permissions: [] };

const world = async (accounts: readonly Account[] = createTestChart()) => {
  const store = createInMemoryAccountsStore();
  const audit = createRecordingAccountsAudit();
  const chart = createChartOfAccounts({
    ...store,
    ledger: createFakeAccountLedger(),
    audit,
    profiles: createFixedChartProfiles(),
    gate: createFakeBusinessGate({ openBranchIds: [TEST_BRANCH_1] }),
    newId: sequentialIds(0x7),
  });
  if (accounts.length > 0)
    await store.unitOfWork.tenant(SHOP, () =>
      store.accounts.insertMany([...accounts]),
    );
  const stored = () =>
    store.unitOfWork.tenant(SHOP, () => store.accounts.list());
  return { chart, audit, stored };
};

const missing = (
  made: Awaited<ReturnType<typeof world>>,
  products: readonly string[],
  actor: Actor = owner,
) => made.chart.missingRoles({ scope: SHOP, actor, products });

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

describe('the roles a chart lacks for the products chosen (ADR 0145)', () => {
  it.failing(
    'names core’s first, then each product’s, with the template’s account',
    async () => {
      const made = await world();
      expect(await missing(made, ['sales'])).toEqual([
        {
          role: 'mobile_money.main',
          template: {
            code: '141',
            name: localizedText('Wallets', 'Portefeuilles'),
          },
        },
        { role: 'vat.output', template: null },
      ]);
    },
  );

  it.failing(
    'counts only the products chosen, in the order given, each role once',
    async () => {
      const made = await world();
      expect(
        (await missing(made, ['inventory', 'purchases', 'sales'])).map(
          (one) => one.role,
        ),
      ).toEqual([
        'mobile_money.main',
        'inventory.goods',
        'ap.trade',
        'vat.input',
        'vat.output',
      ]);
      expect((await missing(made, [])).map((one) => one.role)).toEqual([
        'mobile_money.main',
      ]);
    },
  );

  it.failing('does not count a role an archived account holds', async () => {
    const chart = createTestChart().map((account) =>
      account.systemRole === 'ar.trade'
        ? { ...account, status: 'ARCHIVED' as const }
        : account,
    );
    const made = await world(chart);
    expect((await missing(made, ['sales'])).map((one) => one.role)).toEqual([
      'mobile_money.main',
      'ar.trade',
      'vat.output',
    ]);
  });

  it.failing('lacks every role for a business with no chart yet', async () => {
    const made = await world([]);
    expect((await missing(made, ['sales'])).map((one) => one.role)).toEqual([
      'cash.main',
      'bank.main',
      'mobile_money.main',
      'ar.trade',
      'income.sales.goods',
      'vat.output',
    ]);
  });

  it.failing(
    'answers someone who may view the chart, and only them',
    async () => {
      const made = await world();
      expect(await missing(made, ['sales'], viewer)).toHaveLength(2);
      expect(await errorOf(() => missing(made, ['sales'], stranger))).toBe(
        'ACCOUNTS_ACCESS_DENIED',
      );
    },
  );

  it('changes nothing and records nothing', async () => {
    const made = await world();
    const before = await made.stored();
    await missing(made, ['sales', 'purchases']).catch(() => undefined);
    expect(await made.stored()).toEqual(before);
    expect(made.audit.events).toEqual([]);
  });
});
