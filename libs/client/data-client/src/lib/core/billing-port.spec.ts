import { IDEMPOTENCY_KEY_HEADER, type OfferView } from '@hk/contracts/core-api';
import { createApiClient } from '../api-client';
import { ApiProblem } from '../errors';
import { json, recordingFetch } from '../recording-fetch';
import { createTransport } from '../transport';
import { httpBilling } from './billing-port';
import { FakeBilling } from './fake-billing';
import { FakeCore } from './fake-core';
import { FakeOnboarding } from './fake-onboarding';
import { httpOnboarding } from './onboarding-port';

// Every value is made up, the prices too.
const BUSINESS = '01940000-0000-7000-8000-000000000001';
const place = { businessId: BUSINESS };

const OFFER: OfferView = {
  currency: 'XXX',
  base: { monthly: '5000', included: { users: 2 } },
  products: [
    { key: 'sales', status: 'AVAILABLE', monthly: '10000', included: {} },
    {
      key: 'inventory',
      status: 'AVAILABLE',
      monthly: '8000',
      included: { warehouses: 1 },
    },
    { key: 'pos', status: 'BETA', monthly: '7000', included: { users: 1 } },
  ],
  bundles: [
    {
      key: 'retail',
      products: ['sales', 'inventory', 'pos'],
      discountPercent: '10',
    },
  ],
  meters: {},
  yearlyMonthsCharged: 10,
  trialDays: 30,
};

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

describe('billing over HTTP', () => {
  it('reads the offer and a quote of the business, the products in one value', async () => {
    const billing = new FakeBilling({ [BUSINESS]: OFFER });
    const quote = await billing.quote(place, {
      products: ['sales'],
      cycle: 'monthly',
    });
    const { fetch, asked } = recordingFetch(json(200, OFFER), json(200, quote));
    const http = httpBilling(client(fetch));
    expect(await http.offer(place)).toEqual(OFFER);
    expect(
      await http.quote(place, { products: ['sales', 'pos'], cycle: 'yearly' }),
    ).toEqual(quote);
    expect(asked.map((each) => `${each.init.method} ${each.url}`)).toEqual([
      'GET /v1/billing/offer',
      'GET /v1/billing/quote?products=sales%2Cpos&cycle=yearly',
    ]);
    for (const each of asked)
      expect(each.init.headers).toMatchObject({ 'x-business-id': BUSINESS });
  });

  it('chooses the products with the screen’s key', async () => {
    const { fetch, asked } = recordingFetch(
      json(200, {
        started: true,
        products: ['sales'],
        cycle: 'monthly',
        trialEndsAt: '2027-02-01T00:00:00.000Z',
        progress: { steps: [], next: null, complete: true },
      }),
    );
    const http = httpOnboarding(client(fetch));
    const request = { products: ['sales' as const], cycle: 'monthly' as const };
    expect(
      (await http.chooseProducts(place, request, 'products-key')).started,
    ).toBe(true);
    expect(`${asked[0]?.init.method} ${asked[0]?.url}`).toBe(
      'POST /v1/onboarding/products',
    );
    expect(asked[0]?.init.headers).toMatchObject({
      [IDEMPOTENCY_KEY_HEADER]: 'products-key',
    });
    expect(JSON.parse(String(asked[0]?.init.body))).toEqual(request);
  });
});

describe('the fake billing', () => {
  const billing = new FakeBilling({ [BUSINESS]: OFFER });

  it('prices the base, the products and a bundle, as core does', async () => {
    const quote = await billing.quote(place, {
      products: ['pos', 'sales', 'inventory'],
      cycle: 'monthly',
    });
    expect(quote.lines).toEqual([
      { kind: 'base', key: 'base', quantity: 1, amount: '5000' },
      { kind: 'product', key: 'sales', quantity: 1, amount: '10000' },
      { kind: 'product', key: 'inventory', quantity: 1, amount: '8000' },
      { kind: 'product', key: 'pos', quantity: 1, amount: '7000' },
      { kind: 'bundle', key: 'retail', quantity: 1, amount: '-2500' },
    ]);
    expect(quote).toMatchObject({
      monthly: '27500',
      total: '27500',
      included: { users: 3, warehouses: 1 },
    });
  });

  it('charges the months of a year the offer says', async () => {
    const quote = await billing.quote(place, {
      products: ['sales'],
      cycle: 'yearly',
    });
    expect(quote).toMatchObject({
      monthly: '15000',
      periodMonths: 12,
      monthsCharged: 10,
      total: '150000',
    });
  });

  it('refuses what core refuses', async () => {
    expect(
      await codeOf(() =>
        billing.quote(place, { products: ['payroll'], cycle: 'monthly' }),
      ),
    ).toBe('BILLING_PRODUCT_NOT_OFFERED');
    expect(
      await codeOf(() =>
        billing.quote(place, { products: ['pos', 'sales'], cycle: 'monthly' }),
      ),
    ).toBe('BILLING_REQUIREMENT_MISSING');
    expect(await codeOf(() => new FakeBilling().offer(place))).toBe(
      'BILLING_PRICE_BOOK_NOT_FOUND',
    );
  });
});

describe('the fake onboarding’s products', () => {
  it('starts the trials once, opens the business, and keeps the first choice', async () => {
    const core = new FakeCore([
      {
        business: {
          businessId: BUSINESS,
          tenantId: '01940000-0000-7000-8000-000000000009',
          name: 'Shop Example',
          country: 'XA',
          currency: 'XXX',
          status: 'SETUP',
          isOwner: true,
          roleKey: 'owner',
        },
        access: {
          isOwner: true,
          roleKey: 'owner',
          permissions: [],
          branchIds: null,
          homeFocus: 'owner',
        },
        entitlements: [],
        branches: [],
      },
    ]);
    const onboarding = new FakeOnboarding(core);
    const first = await onboarding.chooseProducts(
      place,
      { products: ['sales'], cycle: 'monthly' },
      'one',
    );
    expect(first).toMatchObject({
      started: true,
      products: ['sales'],
      trialEndsAt: '2027-02-01T00:00:00.000Z',
      progress: { complete: true },
    });
    expect(core.held(BUSINESS)?.business.status).toBe('ACTIVE');
    expect(core.held(BUSINESS)?.entitlements).toMatchObject([
      { product: 'sales', standing: 'TRIAL' },
    ]);
    const later = await onboarding.chooseProducts(
      place,
      { products: ['inventory', 'sales'], cycle: 'yearly' },
      'two',
    );
    expect(later).toMatchObject({
      started: false,
      products: ['sales'],
      cycle: 'monthly',
    });
    expect(onboarding.chosen).toHaveLength(1);
  });
});
