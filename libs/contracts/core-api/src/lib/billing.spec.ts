import {
  BILLING_PREFIX,
  CORE_BILLING_ROUTES,
  ENTITLEMENTS_PREFIX,
  changeProductsRequest,
  entitlementView,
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
