import { IDEMPOTENCY_KEY_HEADER } from '@hk/contracts/core-api';
import { createApiClient } from '../api-client';
import { ApiProblem } from '../errors';
import { json, recordingFetch } from '../recording-fetch';
import { createTransport } from '../transport';
import { httpChart } from './chart-port';
import { FakeChart, fakeAccount, fakeChartFromTemplate } from './fake-chart';

// Every value is made up.
const BUSINESS = '01940000-0000-7000-8000-000000000001';
const place = { businessId: BUSINESS };
const CASH = fakeAccount({
  id: '01940000-0000-7000-8000-0000000000c1',
  code: '571',
  subtype: 'CASH',
  systemRole: 'cash.main',
  locked: true,
});
const name = { en: 'Till, market', fr: 'Till, market' };

const client = (fetch: typeof globalThis.fetch) =>
  createApiClient({
    transport: createTransport({ baseUrl: '', fetch }),
    session: { accessToken: async () => 'token', renew: async () => null },
  });

const codeOf = async (action: () => Promise<unknown>) => {
  try {
    await action();
  } catch (error) {
    return error instanceof ApiProblem ? error.problem.code : String(error);
  }
  return 'nothing was thrown';
};

describe('the chart over HTTP', () => {
  it('lists, adds and renames in the business, each write with its key', async () => {
    const added = { ...CASH, id: '01940000-0000-7000-8000-0000000000c2' };
    const { fetch, asked } = recordingFetch(
      json(200, { accounts: [CASH] }),
      json(201, { account: added, takeover: null }),
      json(200, added),
    );
    const chart = httpChart(client(fetch));
    await chart.accounts(place);
    await chart.addAccount(
      place,
      { code: '5711', name, parentId: CASH.id, takesOverParent: true },
      'add-key',
    );
    await chart.renameAccount(
      place,
      added.id,
      { name, version: 1 },
      'name-key',
    );

    expect(asked.map((each) => `${each.init.method} ${each.url}`)).toEqual([
      'GET /v1/accounts',
      'POST /v1/accounts',
      `PATCH /v1/accounts/${added.id}`,
    ]);
    for (const each of asked)
      expect(each.init.headers).toMatchObject({ 'x-business-id': BUSINESS });
    expect(asked[1]?.init.headers).toMatchObject({
      [IDEMPOTENCY_KEY_HEADER]: 'add-key',
    });
    expect(asked[2]?.init.headers).toMatchObject({
      [IDEMPOTENCY_KEY_HEADER]: 'name-key',
    });
    expect(JSON.parse(String(asked[2]?.init.body))).toEqual({
      name,
      version: 1,
    });
  });
});

describe('keeping the chart over HTTP', () => {
  it('lists the archived too, changes, archives and restores, each with its key', async () => {
    const shop = fakeAccount({
      id: '01940000-0000-7000-8000-0000000000d1',
      code: '6222',
    });
    const { fetch, asked } = recordingFetch(
      json(200, { accounts: [shop] }),
      json(200, shop),
      json(200, { ...shop, status: 'ARCHIVED' }),
      json(200, shop),
    );
    const chart = httpChart(client(fetch));
    await chart.accounts(place, undefined, { includeArchived: true });
    await chart.changeAccount(
      place,
      shop.id,
      { currency: 'USD', version: 1 },
      'change-key',
    );
    await chart.archiveAccount(place, shop.id, 'archive-key');
    await chart.restoreAccount(place, shop.id, 'restore-key');

    expect(asked.map((each) => `${each.init.method} ${each.url}`)).toEqual([
      'GET /v1/accounts?includeArchived=true',
      `PATCH /v1/accounts/${shop.id}`,
      `POST /v1/accounts/${shop.id}/archive`,
      `POST /v1/accounts/${shop.id}/restore`,
    ]);
    expect(JSON.parse(String(asked[1]?.init.body))).toEqual({
      currency: 'USD',
      version: 1,
    });
    expect(asked.slice(1).map((each) => each.init.headers)).toMatchObject([
      { [IDEMPOTENCY_KEY_HEADER]: 'change-key' },
      { [IDEMPOTENCY_KEY_HEADER]: 'archive-key' },
      { [IDEMPOTENCY_KEY_HEADER]: 'restore-key' },
    ]);
  });
});

describe('the fake chart keeping accounts', () => {
  const RENT = fakeAccount({
    id: '01940000-0000-7000-8000-0000000000d2',
    code: '622',
    type: 'EXPENSE',
    isPostable: false,
  });
  const SHOP = fakeAccount({
    id: '01940000-0000-7000-8000-0000000000d3',
    code: '6222',
    type: 'EXPENSE',
    parentId: RENT.id,
  });
  const kept = () => {
    const chart = new FakeChart();
    chart.set(BUSINESS, [CASH, RENT, SHOP]);
    return chart;
  };

  it('keeps a locked account’s code, and a currency once posted to', async () => {
    const chart = kept();
    expect(
      await codeOf(() =>
        chart.changeAccount(place, CASH.id, { code: '570', version: 1 }, 'a'),
      ),
    ).toBe('ACCOUNTS_LOCKED');
    chart.withPostings.add(SHOP.id);
    expect(
      await codeOf(() =>
        chart.changeAccount(
          place,
          SHOP.id,
          { currency: 'EUR', version: 1 },
          'b',
        ),
      ),
    ).toBe('ACCOUNTS_CURRENCY_FIXED');
    const renamed = await chart.changeAccount(
      place,
      CASH.id,
      { branchPolicy: 'HIDDEN_IN_BRANCHES', version: 1 },
      'c',
    );
    expect(renamed).toMatchObject({
      branchPolicy: 'HIDDEN_IN_BRANCHES',
      version: 2,
    });
    expect(
      await codeOf(() =>
        chart.changeAccount(
          place,
          SHOP.id,
          { branchPolicy: 'BRANCH_RESTRICTED', version: 1 },
          'd',
        ),
      ),
    ).toBe('ACCOUNTS_BRANCH_POLICY_INVALID');
  });

  it('archives only an account free of money, roles and open sub-accounts, then restores it', async () => {
    const chart = kept();
    expect(await codeOf(() => chart.archiveAccount(place, CASH.id, 'a'))).toBe(
      'ACCOUNTS_LOCKED',
    );
    expect(await codeOf(() => chart.archiveAccount(place, RENT.id, 'b'))).toBe(
      'ACCOUNTS_HAS_CHILDREN',
    );
    chart.withBalance.add(SHOP.id);
    expect(await codeOf(() => chart.archiveAccount(place, SHOP.id, 'c'))).toBe(
      'ACCOUNTS_BALANCE_NOT_ZERO',
    );
    chart.withBalance.clear();
    await chart.archiveAccount(place, SHOP.id, 'd');
    expect(
      (await chart.accounts(place)).accounts.map((one) => one.code),
    ).toEqual(['571', '622']);
    expect(
      (
        await chart.accounts(place, undefined, { includeArchived: true })
      ).accounts.map((one) => `${one.code} ${one.status}`),
    ).toEqual(['571 ACTIVE', '622 ACTIVE', '6222 ARCHIVED']);
    await chart.restoreAccount(place, SHOP.id, 'e');
    expect((await chart.accounts(place)).accounts).toHaveLength(3);
  });
});

describe('the fake chart', () => {
  const chartWithCash = () => {
    const chart = new FakeChart();
    chart.set(BUSINESS, [CASH]);
    return chart;
  };

  it('has the first account beneath one with a role take it over', async () => {
    const chart = chartWithCash();
    expect(
      await codeOf(() =>
        chart.addAccount(place, { code: '5711', name, parentId: CASH.id }, 'a'),
      ),
    ).toBe('ACCOUNTS_PARENT_NEEDS_HEIR');
    const first = await chart.addAccount(
      place,
      { code: '5711', name, parentId: CASH.id, takesOverParent: true },
      'b',
    );
    expect(first.account).toMatchObject({
      systemRole: 'cash.main',
      subtype: 'CASH',
      parentId: CASH.id,
    });
    expect(first.takeover).toMatchObject({ fromAccountId: CASH.id });
    const parent = chart.chartOf(BUSINESS).find((one) => one.id === CASH.id);
    expect(parent).toMatchObject({ isPostable: false, systemRole: null });

    // The next one sits beside it, and takes nothing over.
    expect(
      await codeOf(() =>
        chart.addAccount(
          place,
          { code: '5712', name, parentId: CASH.id, takesOverParent: true },
          'c',
        ),
      ),
    ).toBe('ACCOUNTS_HEIR_NOT_NEEDED');
    const second = await chart.addAccount(
      place,
      { code: '5712', name, parentId: CASH.id },
      'd',
    );
    expect(second.takeover).toBeNull();
    expect(second.account.systemRole).toBeNull();
  });

  it('adds once for one key, and refuses a code that is taken', async () => {
    const chart = chartWithCash();
    const request = {
      code: '5711',
      name,
      parentId: CASH.id,
      takesOverParent: true,
    };
    const first = await chart.addAccount(place, request, 'same');
    expect(await chart.addAccount(place, request, 'same')).toEqual(first);
    expect(await codeOf(() => chart.addAccount(place, request, 'other'))).toBe(
      'ACCOUNTS_CODE_TAKEN',
    );
    expect((await chart.accounts(place)).accounts).toHaveLength(2);
  });

  it('renames the version that was read, and no other', async () => {
    const chart = chartWithCash();
    const renamed = await chart.renameAccount(
      place,
      CASH.id,
      { name, version: 1 },
      'a',
    );
    expect(renamed).toMatchObject({ name, version: 2 });
    expect(
      await codeOf(() =>
        chart.renameAccount(place, CASH.id, { name, version: 1 }, 'b'),
      ),
    ).toBe('ACCOUNTS_CHANGED_MEANWHILE');
  });

  it('keeps a business it was not given to itself', async () => {
    const chart = new FakeChart();
    expect(await codeOf(() => chart.accounts(place))).toBe(
      'IDENTITY_ACCESS_DENIED',
    );
  });

  it('starts a business from its template when it has no chart yet', async () => {
    const template = [
      { code: '57', subtype: 'CASH' },
      {
        code: '571',
        subtype: 'CASH',
        parentCode: '57',
        systemRole: 'cash.main',
      },
    ];
    const chart = new FakeChart({
      chartFor: (businessId) =>
        businessId === BUSINESS ? fakeChartFromTemplate(template) : undefined,
    });
    const [group, cash] = (await chart.accounts(place)).accounts;
    expect(group).toMatchObject({
      code: '57',
      isPostable: false,
      parentId: null,
    });
    expect(cash).toMatchObject({
      code: '571',
      isPostable: true,
      parentId: group?.id,
      systemRole: 'cash.main',
      locked: true,
    });
    expect(
      await codeOf(() =>
        chart.accounts({ businessId: '01940000-0000-7000-8000-000000000002' }),
      ),
    ).toBe('IDENTITY_ACCESS_DENIED');
  });
});
