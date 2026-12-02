import type { ProductKey } from '@hk/contracts/product-manifest';
import { Money } from '@hk/platform/universal';
import fc from 'fast-check';
import {
  priceQuote,
  prorate,
  type PriceBook,
  type ProductPrice,
  type Quote,
  type Selection,
} from './pricing';
import { valueOf } from './pricing.fixtures';

/**
 * ⚑ Money path: rules that hold for EVERY price book, selection and usage
 * (ADR 0046), checked on generated cases. Written before the code; each
 * is `it.failing` until the implementation PR turns it into `it` and
 * changes nothing else here.
 *
 * Amounts are compared as Money, never as JS numbers.
 */

/** Products that need no other, so every subset is a valid selection. */
const FREE_STANDING: readonly ProductKey[] = [
  'accounting',
  'sales',
  'purchases',
  'banking',
  'hr',
];

const xaf = (amount: string): Money => Money.of(amount, 'XAF');
const sum = (amounts: readonly string[]): Money =>
  Money.sum('XAF', amounts.map(xaf));

interface Case {
  book: PriceBook;
  products: ProductKey[];
  users: number;
}

const price = (min: number, max: number) =>
  fc.integer({ min, max }).map((value) => String(value));

/** A valid book in francs, a selection of what it offers, and a number of users. */
const cases: fc.Arbitrary<Case> = fc
  .record({
    base: price(0, 50_000),
    baseUsers: fc.integer({ min: 0, max: 5 }),
    offered: fc.subarray([...FREE_STANDING], { minLength: 1 }),
    prices: fc.array(price(1_000, 50_000), { minLength: 5, maxLength: 5 }),
    included: fc.array(fc.integer({ min: 0, max: 3 }), {
      minLength: 5,
      maxLength: 5,
    }),
    firstTier: fc.integer({ min: 1, max: 10 }),
    tierPrices: fc.tuple(price(0, 5_000), price(0, 5_000)),
    bundlePercent: fc.integer({ min: 1, max: 99 }),
    withBundle: fc.boolean(),
    monthsCharged: fc.integer({ min: 1, max: 12 }),
    users: fc.integer({ min: 0, max: 200 }),
    pick: fc.array(fc.boolean(), { minLength: 5, maxLength: 5 }),
  })
  .map((drawn) => {
    const products: Partial<Record<ProductKey, ProductPrice>> = {};
    drawn.offered.forEach((product, index) => {
      products[product] = {
        monthly: drawn.prices[index] ?? '1000',
        included: { users: drawn.included[index] ?? 0 },
      };
    });
    const [first, second] = drawn.offered;
    const bundles: PriceBook['bundles'][number][] = [];
    if (drawn.withBundle && first && second) {
      const a = xaf(products[first]?.monthly ?? '0');
      const b = xaf(products[second]?.monthly ?? '0');
      const cheapest = a.compare(b) <= 0 ? a : b;
      // Only a discount that takes off no more than the cheapest product.
      const discount = a
        .plus(b)
        .times(String(drawn.bundlePercent))
        .dividedBy('100');
      if (discount.compare(cheapest) <= 0) {
        bundles.push({
          key: 'pair',
          products: [first, second],
          discountPercent: String(drawn.bundlePercent),
        });
      }
    }
    const book: PriceBook = {
      id: 'generated',
      country: 'CM',
      currency: 'XAF',
      version: 1,
      tenantId: null,
      base: { monthly: drawn.base, included: { users: drawn.baseUsers } },
      products,
      meters: {
        users: [
          { upTo: drawn.firstTier, unitPrice: drawn.tierPrices[0] },
          { upTo: null, unitPrice: drawn.tierPrices[1] },
        ],
      },
      bundles,
      yearlyMonthsCharged: drawn.monthsCharged,
      trialDays: 30,
    };
    return {
      book,
      products: drawn.offered.filter((_product, index) => drawn.pick[index]),
      users: drawn.users,
    };
  });

const quoteOf = (
  each: Case,
  change: Partial<Selection> & { users?: number } = {},
): Quote =>
  valueOf(
    priceQuote(
      each.book,
      {
        products: change.products ?? each.products,
        cycle: change.cycle ?? 'monthly',
      },
      { users: change.users ?? each.users },
    ),
  );

const RUNS = { numRuns: 300 };

describe('every quote', () => {
  it.failing(
    'adds up: the lines make the month, the month makes the total, and nothing is negative or fractional',
    () => {
      fc.assert(
        fc.property(
          cases,
          fc.constantFrom('monthly' as const, 'yearly' as const),
          (each, cycle) => {
            const quote = quoteOf(each, { cycle });
            expect(
              sum(quote.lines.map((line) => line.amount)).equals(
                xaf(quote.monthly),
              ),
            ).toBe(true);
            expect(
              xaf(quote.monthly)
                .times(String(quote.monthsCharged))
                .equals(xaf(quote.total)),
            ).toBe(true);
            expect(xaf(quote.total).isNegative()).toBe(false);
            for (const amount of [
              quote.monthly,
              quote.total,
              ...quote.lines.map((line) => line.amount),
            ]) {
              expect(amount).toMatch(/^-?\d+$/);
            }
          },
        ),
        RUNS,
      );
    },
  );

  it.failing('is the same whatever order the products are named in', () => {
    fc.assert(
      fc.property(cases, (each) => {
        expect(
          quoteOf(each, { products: [...each.products].reverse() }),
        ).toEqual(quoteOf(each));
      }),
      RUNS,
    );
  });

  it.failing(
    'counts as extra exactly what is past the included, and charges nothing below it',
    () => {
      fc.assert(
        fc.property(cases, (each) => {
          const quote = quoteOf(each);
          const included = quote.included['users'] ?? 0;
          const extra = Math.max(0, each.users - included);
          expect(quote.extras['users'] ?? 0).toBe(extra);
          const line = quote.lines.find(
            (candidate) => candidate.kind === 'extra',
          );
          expect(line?.quantity ?? 0).toBe(extra);
          if (extra === 0) expect(line).toBeUndefined();
        }),
        RUNS,
      );
    },
  );

  it.failing('never costs less for using more', () => {
    fc.assert(
      fc.property(cases, fc.integer({ min: 0, max: 50 }), (each, more) => {
        const fewer = xaf(quoteOf(each).total);
        const greater = xaf(quoteOf(each, { users: each.users + more }).total);
        expect(greater.compare(fewer)).toBeGreaterThanOrEqual(0);
      }),
      RUNS,
    );
  });

  it.failing('never costs less for adding a product, bundle or not', () => {
    fc.assert(
      fc.property(cases, (each) => {
        const offered = Object.keys(each.book.products) as ProductKey[];
        const missing = offered.find(
          (product) => !each.products.includes(product),
        );
        if (!missing) return;
        // More may be included with the product, so compare with no usage.
        const before = xaf(quoteOf(each, { users: 0 }).total);
        const after = xaf(
          quoteOf(each, { users: 0, products: [...each.products, missing] })
            .total,
        );
        expect(after.compare(before)).toBeGreaterThanOrEqual(0);
      }),
      RUNS,
    );
  });

  it.failing(
    'charges for a year the months the book says, and never more than twelve',
    () => {
      fc.assert(
        fc.property(cases, (each) => {
          const monthly = quoteOf(each);
          const yearly = quoteOf(each, { cycle: 'yearly' });
          expect(yearly.periodMonths).toBe(12);
          expect(yearly.monthsCharged).toBe(each.book.yearlyMonthsCharged);
          expect(yearly.monthly).toBe(monthly.monthly);
          expect(
            xaf(yearly.total).compare(xaf(monthly.monthly).times('12')),
          ).toBeLessThanOrEqual(0);
        }),
        RUNS,
      );
    },
  );

  it.failing('takes off for a bundle no more than its products cost', () => {
    fc.assert(
      fc.property(cases, (each) => {
        const quote = quoteOf(each);
        for (const line of quote.lines.filter(
          (candidate) => candidate.kind === 'bundle',
        )) {
          const bundle = each.book.bundles.find(
            (candidate) => candidate.key === line.key,
          );
          const products = sum(
            (bundle?.products ?? []).map(
              (product) => each.book.products[product]?.monthly ?? '0',
            ),
          );
          expect(
            xaf(line.amount).isNegative() || xaf(line.amount).isZero(),
          ).toBe(true);
          expect(xaf(line.amount).abs().compare(products)).toBeLessThanOrEqual(
            0,
          );
          expect(
            bundle?.products.every((product) =>
              each.products.includes(product),
            ),
          ).toBe(true);
        }
      }),
      RUNS,
    );
  });
});

describe('every part of a period', () => {
  const periods = fc
    .record({
      amount: fc.integer({ min: 0, max: 5_000_000 }),
      daysInPeriod: fc.integer({ min: 1, max: 366 }),
      share: fc.double({ min: 0, max: 1, noNaN: true }),
    })
    .map((drawn) => ({
      amount: String(drawn.amount),
      daysInPeriod: drawn.daysInPeriod,
      daysLeft: Math.floor(drawn.share * drawn.daysInPeriod),
    }));

  const part = (
    amount: string,
    daysLeft: number,
    daysInPeriod: number,
  ): Money =>
    xaf(valueOf(prorate({ amount, currency: 'XAF', daysLeft, daysInPeriod })));

  it.failing('is between nothing and the whole, in whole francs', () => {
    fc.assert(
      fc.property(periods, ({ amount, daysLeft, daysInPeriod }) => {
        const owed = part(amount, daysLeft, daysInPeriod);
        expect(owed.isNegative()).toBe(false);
        expect(owed.compare(xaf(amount))).toBeLessThanOrEqual(0);
        expect(owed.isInMinorUnits()).toBe(true);
      }),
      RUNS,
    );
  });

  it.failing('is the whole for every day, and never less for more days', () => {
    fc.assert(
      fc.property(periods, ({ amount, daysLeft, daysInPeriod }) => {
        expect(
          part(amount, daysInPeriod, daysInPeriod).equals(xaf(amount)),
        ).toBe(true);
        if (daysLeft < daysInPeriod) {
          expect(
            part(amount, daysLeft + 1, daysInPeriod).compare(
              part(amount, daysLeft, daysInPeriod),
            ),
          ).toBeGreaterThanOrEqual(0);
        }
      }),
      RUNS,
    );
  });

  it.failing(
    'never charges two halves more than the whole, nor loses more than a franc',
    () => {
      fc.assert(
        fc.property(periods, ({ amount, daysLeft, daysInPeriod }) => {
          const both = part(amount, daysLeft, daysInPeriod).plus(
            part(amount, daysInPeriod - daysLeft, daysInPeriod),
          );
          expect(both.compare(xaf(amount))).toBeLessThanOrEqual(0);
          expect(xaf(amount).minus(both).compare(xaf('1'))).toBeLessThanOrEqual(
            0,
          );
        }),
        RUNS,
      );
    },
  );
});
