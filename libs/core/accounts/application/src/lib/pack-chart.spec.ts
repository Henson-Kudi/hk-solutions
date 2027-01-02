import {
  ACCOUNT_ERRORS,
  TEST_CHART_TEMPLATE,
  TEST_CODE_PATTERN,
} from '@hk/core/accounts/domain';
import type { CountryPack } from '@hk/country-packs/kernel';
import { sequentialIds } from '@hk/platform/test-kit';
import {
  DomainError,
  err,
  isDomainError,
  ok,
  type Result,
} from '@hk/platform/universal';
import { createChartOfAccounts } from './chart-of-accounts';
import {
  createFakeAccountLedger,
  createFakeBusinessGate,
  createInMemoryAccountsStore,
} from './in-memory';
import { createChartReader, createPackChartProfiles } from './pack-chart';
import type { Actor, BusinessScope } from './ports';

// Every name and id in this file is invented.

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };

type PackChart = CountryPack['chart'];

const SECOND_TEMPLATE = { ...TEST_CHART_TEMPLATE, key: 'test.second' };

const CHART: PackChart = {
  templates: [TEST_CHART_TEMPLATE, SECOND_TEMPLATE],
  codePattern: TEST_CODE_PATTERN,
  startingCosts: [],
  requiredRoles: {
    core: ['cash.main', 'bank.main'],
    sales: ['ar.trade', 'income.sales.goods', 'cash.main'],
    inventory: ['inventory.stock'],
  },
};

const packsWith = (chart: PackChart) => ({
  find: (code: string): Result<{ chart: PackChart }> =>
    code === 'XX'
      ? ok({ chart })
      : err(
          new DomainError('COUNTRY_NOT_SUPPORTED', 'Not served.', {
            kind: 'validation',
          }),
        ),
});

const profilesFor = (
  options: {
    chart?: PackChart;
    country?: string;
    enabled?: readonly string[];
  } = {},
) =>
  createPackChartProfiles({
    business: { current: async () => ({ country: options.country ?? 'XX' }) },
    packs: packsWith(options.chart ?? CHART),
    enabledProducts: async () => options.enabled ?? [],
  });

const codeOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    if (isDomainError(error)) return error.code;
    throw error;
  }
  return 'nothing was thrown';
};

describe('the chart’s profile, from the country pack', () => {
  it('gives the pack’s first template and its code pattern', async () => {
    const profile = await profilesFor().current();
    expect(profile.template.key).toBe(TEST_CHART_TEMPLATE.key);
    expect(profile.codePattern).toBe(TEST_CODE_PATTERN);
  });

  it('gives no code pattern when the pack imposes none', async () => {
    const { codePattern: _none, ...free } = CHART;
    const profile = await profilesFor({ chart: free }).current();
    expect(profile.codePattern).toBe(null);
  });

  it('requires the roles of core alone when the business has no product', async () => {
    const profile = await profilesFor().current();
    expect(profile.requiredRoles).toEqual(['cash.main', 'bank.main']);
  });

  it('adds the roles of each product the business can use, each role once', async () => {
    const profile = await profilesFor({ enabled: ['sales'] }).current();
    expect(profile.requiredRoles).toEqual([
      'cash.main',
      'bank.main',
      'ar.trade',
      'income.sales.goods',
    ]);
    const both = await profilesFor({
      enabled: ['inventory', 'sales'],
    }).current();
    expect([...both.requiredRoles].sort()).toEqual([
      'ar.trade',
      'bank.main',
      'cash.main',
      'income.sales.goods',
      'inventory.stock',
    ]);
  });

  it('gives the roles of core and every product, whatever is turned on (ADR 0145)', async () => {
    const profile = await profilesFor().current();
    expect(profile.productRoles).toEqual(CHART.requiredRoles);
  });

  it('requires nothing more for a product the pack lists no role for', async () => {
    const profile = await profilesFor({ enabled: ['hr'] }).current();
    expect(profile.requiredRoles).toEqual(['cash.main', 'bank.main']);
  });

  it('rejects, as the registry does, for a country that is not served', async () => {
    expect(await codeOf(() => profilesFor({ country: 'ZZ' }).current())).toBe(
      'COUNTRY_NOT_SUPPORTED',
    );
  });

  it('rejects a pack with no template as a mistake in the pack', async () => {
    const empty = { ...CHART, templates: [] };
    expect(await codeOf(() => profilesFor({ chart: empty }).current())).toBe(
      ACCOUNT_ERRORS.CHART_INVALID,
    );
  });

  it('is what the chart is created from', async () => {
    const store = createInMemoryAccountsStore();
    const chart = createChartOfAccounts({
      ...store,
      ledger: createFakeAccountLedger(),
      profiles: profilesFor({
        chart: {
          ...CHART,
          requiredRoles: { core: ['cash.main'], sales: ['ar.trade'] },
        },
        enabled: ['sales'],
      }),
      gate: createFakeBusinessGate({ openBranchIds: [] }),
      newId: sequentialIds(0x1),
    });
    const made = await chart.createChartFromTemplate({
      scope: SHOP,
      actor: owner,
    });
    expect(made.map((account) => account.code).sort()).toEqual(
      TEST_CHART_TEMPLATE.accounts.map((account) => account.code).sort(),
    );
  });
});

describe('the chart, as the ledger reads it', () => {
  it('gives every account of the business the unit of work is open for', async () => {
    const store = createInMemoryAccountsStore();
    const chart = createChartOfAccounts({
      ...store,
      ledger: createFakeAccountLedger(),
      profiles: profilesFor({
        chart: { ...CHART, requiredRoles: { core: ['cash.main'] } },
      }),
      gate: createFakeBusinessGate({ openBranchIds: [] }),
      newId: sequentialIds(0x1),
    });
    const reader = createChartReader(store.accounts);
    expect(await store.unitOfWork.tenant(SHOP, () => reader.chart())).toEqual(
      [],
    );
    const made = await chart.createChartFromTemplate({
      scope: SHOP,
      actor: owner,
    });
    const read = await store.unitOfWork.tenant(SHOP, () => reader.chart());
    expect(read.map((account) => account.id).sort()).toEqual(
      made.map((account) => account.id).sort(),
    );
  });
});
