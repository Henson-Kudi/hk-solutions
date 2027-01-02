import {
  PRODUCT_DEPENDENCIES,
  type ProductDependencies,
} from '@hk/contracts/product-manifest';
import { offerOf, type CountryProducts } from './offer';
import type { PriceBook } from './pricing';
import { AE_BOOK, CM_BOOK } from './pricing.fixtures';

/**
 * ⚑ Money path: what a business may choose, and at what price (ADR 0144).
 * These tests were written before the code, against the contract in
 * offer.ts, and are not changed when the code is built: only `it.failing`
 * becomes `it`.
 *
 * Every price is invented, and the countries are the tests' own.
 */

/** A country offering everything the test book of Cameroon prices but Payroll. */
const SHOPS: CountryProducts = {
  accounting: 'AVAILABLE',
  sales: 'AVAILABLE',
  purchases: 'AVAILABLE',
  inventory: 'AVAILABLE',
  pos: 'AVAILABLE',
  hr: 'BETA',
};

const keys = (offer: ReturnType<typeof offerOf>) =>
  offer.products.map((product) => product.key);

describe('what a book offers in a country', () => {
  it.failing(
    'offers what the book prices and the country has, with each price and status',
    () => {
      const offer = offerOf(CM_BOOK, SHOPS);
      expect(offer.products).toEqual([
        { key: 'sales', status: 'AVAILABLE', monthly: '10000', included: {} },
        {
          key: 'purchases',
          status: 'AVAILABLE',
          monthly: '6000',
          included: {},
        },
        {
          key: 'inventory',
          status: 'AVAILABLE',
          monthly: '8000',
          included: { warehouses: 1 },
        },
        {
          key: 'pos',
          status: 'AVAILABLE',
          monthly: '7000',
          included: { users: 1 },
        },
        { key: 'hr', status: 'BETA', monthly: '6000', included: {} },
      ]);
    },
  );

  it.failing(
    'leaves out what the country does not have, and what the book does not price',
    () => {
      const offer = offerOf(CM_BOOK, SHOPS);
      // Payroll is priced but not offered here; Accounting is offered but not priced.
      expect(keys(offer)).not.toContain('payroll');
      expect(keys(offer)).not.toContain('accounting');
      expect(keys(offer)).toContain('sales');
      expect(offerOf(CM_BOOK, {}).products).toEqual([]);
    },
  );

  it.failing('keeps only the bundles whose products are all offered', () => {
    expect(offerOf(CM_BOOK, SHOPS).bundles).toEqual([
      {
        key: 'retail',
        products: ['sales', 'inventory', 'pos'],
        discountPercent: '10',
      },
    ]);
    const { pos, ...noTills } = SHOPS;
    void pos;
    expect(offerOf(CM_BOOK, noTills).bundles).toEqual([]);
  });

  it.failing(
    'leaves out a product whose requirement cannot be had, and in turn what needed it',
    () => {
      // Point of sale needs Sales and Inventory.
      const { inventory, ...noStock } = SHOPS;
      void inventory;
      expect(keys(offerOf(CM_BOOK, noStock))).toEqual([
        'sales',
        'purchases',
        'hr',
      ]);
      // Inventory needs Sales or Purchases: without both, it goes, and Point of sale with it.
      expect(
        keys(
          offerOf(CM_BOOK, {
            inventory: 'AVAILABLE',
            pos: 'AVAILABLE',
            hr: 'BETA',
          }),
        ),
      ).toEqual(['hr']);
    },
  );

  it.failing('asks the requirements it is given', () => {
    const hrNeedsPurchases: ProductDependencies = {
      ...PRODUCT_DEPENDENCIES,
      hr: ['purchases'],
    };
    const { purchases, ...noBuying } = SHOPS;
    void purchases;
    expect(keys(offerOf(CM_BOOK, noBuying, hrNeedsPurchases))).toEqual([
      'sales',
      'inventory',
      'pos',
    ]);
  });

  it.failing(
    'lists products in catalog order, whatever the order of the book',
    () => {
      const reversed: PriceBook = {
        ...CM_BOOK,
        products: Object.fromEntries(
          Object.entries(CM_BOOK.products).reverse(),
        ),
      };
      expect(keys(offerOf(reversed, SHOPS))).toEqual([
        'sales',
        'purchases',
        'inventory',
        'pos',
        'hr',
      ]);
    },
  );

  it('gives the book’s currency, base, extras, yearly terms and trial', () => {
    const offer = offerOf(AE_BOOK, {
      sales: 'AVAILABLE',
      accounting: 'AVAILABLE',
    });
    expect(offer).toMatchObject({
      currency: 'AED',
      base: { monthly: '49.00', included: { users: 2 } },
      meters: { users: [{ upTo: null, unitPrice: '15.25' }] },
      yearlyMonthsCharged: 10,
      trialDays: 14,
    });
  });
});
