import type { BranchView, MyBusiness } from '@hk/contracts/core-api';
import { createApiClient } from '../api-client';
import { json, recordingFetch } from '../recording-fetch';
import { createTransport } from '../transport';
import { httpCore } from './core-port';
import { FakeCore } from './fake-core';

// Every value is made up.
const BUSINESS = '01940000-0000-7000-8000-000000000001';
const MAIN = '01940000-0000-7000-8000-00000000000a';
const OTHER = '01940000-0000-7000-8000-00000000000b';
const place = { businessId: BUSINESS };

const boutique: MyBusiness = {
  businessId: BUSINESS,
  tenantId: '01940000-0000-7000-8000-000000000009',
  name: 'Ada Boutique',
  country: 'CM',
  currency: 'XAF',
  status: 'ACTIVE',
  isOwner: false,
  roleKey: 'cashier',
};

const branch = (id: string, name: string): BranchView => ({
  id,
  name,
  code: name.slice(0, 3).toUpperCase(),
  isMain: id === MAIN,
  status: 'active',
  createdAt: '2027-01-01T08:00:00.000Z',
});

const fake = () =>
  new FakeCore([
    {
      business: boutique,
      access: {
        isOwner: false,
        roleKey: 'cashier',
        permissions: ['sales:sell'],
        branchIds: [MAIN],
        homeFocus: null,
      },
      entitlements: [],
      branches: [branch(MAIN, 'Main'), branch(OTHER, 'Other')],
      fiscalYearStartMonth: 7,
      timeZone: 'Africa/Douala',
    },
  ]);

describe('core over HTTP', () => {
  it('asks each route with the business it is in, and reads the contract', async () => {
    const access = {
      businessId: BUSINESS,
      isOwner: false,
      roleKey: 'cashier',
      permissions: ['sales:sell'],
      branchIds: [MAIN],
      homeFocus: 'manager',
    };
    const { fetch, asked } = recordingFetch(
      json(200, { businesses: [boutique] }),
      json(200, access),
      json(200, { entitlements: [] }),
      json(200, { branches: [branch(MAIN, 'Main')] }),
      json(200, await fake().business(place)),
    );
    const core = httpCore(
      createApiClient({
        transport: createTransport({ baseUrl: '', fetch }),
        session: { accessToken: async () => 'token', renew: async () => null },
      }),
    );

    expect((await core.myBusinesses()).businesses).toEqual([boutique]);
    expect(await core.access(place)).toEqual(access);
    expect(await core.entitlements(place)).toEqual({ entitlements: [] });
    expect((await core.branches(place)).branches).toHaveLength(1);
    expect((await core.business(place)).fiscalYearStartMonth).toBe(7);

    expect(asked.map((each) => each.url)).toEqual([
      '/v1/me/businesses',
      '/v1/business/access',
      '/v1/entitlements',
      '/v1/branches',
      '/v1/business',
    ]);
    // The list of businesses names none; the rest are in one.
    expect(asked[0]?.init.headers).not.toHaveProperty('x-business-id');
    for (const each of asked.slice(1))
      expect(each.init.headers).toMatchObject({ 'x-business-id': BUSINESS });
  });
});

describe('the fake of core', () => {
  it('lists only the branches the person may work in, as core', async () => {
    const { branches } = await fake().branches(place);
    expect(branches.map((each) => each.id)).toEqual([MAIN]);
  });

  it('refuses a business the person is not in, as core', async () => {
    await expect(fake().access({ businessId: OTHER })).rejects.toMatchObject({
      problem: { status: 403, code: 'IDENTITY_ACCESS_DENIED' },
    });
  });
});
