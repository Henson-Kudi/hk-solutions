import {
  BILLING_PREFIX,
  CORE_BILLING_ROUTES,
  ENTITLEMENTS_PREFIX,
  changeProductsRequest,
  entitlementView,
  offerView,
  quoteQuery,
  switchCycleRequest,
} from './billing';
import { CORE_PUBLIC_ROUTES } from './gateway';

describe('the routes of billing (ADR 0101)', () => {
  it('are under prefixes that need a business', () => {
    for (const prefix of [BILLING_PREFIX, ENTITLEMENTS_PREFIX]) {
      expect(CORE_PUBLIC_ROUTES).toContainEqual({ prefix, kind: 'business' });
    }
    for (const route of Object.values(CORE_BILLING_ROUTES)) {
      expect(
        [BILLING_PREFIX, ENTITLEMENTS_PREFIX].some((prefix) =>
          `${route}/`.startsWith(`${prefix}/`),
        ),
      ).toBe(true);
    }
  });
});

describe('the question of a price', () => {
  it('reads the products from one value', () => {
    expect(
      quoteQuery.parse({ products: 'sales,pos', cycle: 'yearly' }),
    ).toEqual({ products: ['sales', 'pos'], cycle: 'yearly' });
  });

  it.each([
    ['no products', { cycle: 'monthly' }],
    ['an empty list', { products: '', cycle: 'monthly' }],
    ['a product HK does not have', { products: 'sales,x', cycle: 'monthly' }],
    ['core, which is not chosen', { products: 'core', cycle: 'monthly' }],
    ['another cycle', { products: 'sales', cycle: 'weekly' }],
    ['no cycle', { products: 'sales' }],
    ['usage of its own', { products: 'sales', cycle: 'monthly', users: '1' }],
  ])('refuses %s', (_what, query) => {
    expect(quoteQuery.safeParse(query).success).toBe(false);
  });
});

describe('what a business is offered', () => {
  const offer = {
    currency: 'XTS',
    base: { monthly: '5000', included: { users: 2 } },
    products: [
      { key: 'sales', status: 'AVAILABLE', monthly: '10000', included: {} },
    ],
    bundles: [],
    meters: { users: [{ upTo: null, unitPrice: '1500' }] },
    yearlyMonthsCharged: 10,
    trialDays: 30,
  };

  it('reads an offer', () => {
    expect(offerView.parse(offer)).toEqual(offer);
  });

  it('never offers core, nor a product the country does not have', () => {
    for (const product of [
      { ...offer.products[0], key: 'core' },
      { ...offer.products[0], status: 'UNAVAILABLE' },
    ]) {
      expect(
        offerView.safeParse({ ...offer, products: [product] }).success,
      ).toBe(false);
    }
  });
});

it('shows core among the products a business has', () => {
  const core = {
    product: 'core',
    standing: 'ACTIVE',
    endsAt: null,
    nextChangeAt: null,
    included: { users: 2 },
  };
  expect(entitlementView.parse(core)).toEqual(core);
});

describe('the requests that change a subscription (ADR 0103)', () => {
  it('name products HK sells, or a cycle, and nothing else', () => {
    const body = { products: ['sales', 'pos'] };
    expect(changeProductsRequest.parse(body)).toEqual(body);
    for (const wrong of [
      { products: [] },
      { products: ['core'] },
      { ...body, collection: 'automatic' },
      {},
    ]) {
      expect(changeProductsRequest.safeParse(wrong).success).toBe(false);
    }
    expect(switchCycleRequest.safeParse({ cycle: 'weekly' }).success).toBe(
      false,
    );
  });
});
