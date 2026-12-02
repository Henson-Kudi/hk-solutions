import {
  BILLING_ERRORS,
  parsePriceBook,
  priceQuote,
  prorate,
  type PriceBook,
} from './pricing';
import { AE_BOOK, CM_BOOK, outcomeOf, valueOf } from './pricing.fixtures';

/**
 * ⚑ Money path: what a business pays (ADR 0046). These tests were written
 * before the code, against the contract in pricing.ts. Each is marked
 * `it.failing` until the implementation PR, which turns it into `it` and
 * changes nothing else here.
 *
 * Every price is invented.
 */

const INVALID = BILLING_ERRORS.FIELD_INVALID;

describe('a quote, worked by hand', () => {
  it.failing(
    'charges the base, the products, the bundle and the extras',
    () => {
      const quote = valueOf(
        priceQuote(
          CM_BOOK,
          { products: ['pos', 'sales', 'inventory'], cycle: 'monthly' },
          { users: 10, warehouses: 1, branches: 1 },
        ),
      );
      expect(quote).toEqual({
        currency: 'XAF',
        cycle: 'monthly',
        lines: [
          { kind: 'base', key: 'base', quantity: 1, amount: '5000' },
          { kind: 'product', key: 'sales', quantity: 1, amount: '10000' },
          { kind: 'product', key: 'inventory', quantity: 1, amount: '8000' },
          { kind: 'product', key: 'pos', quantity: 1, amount: '7000' },
          // 10% of 10 000 + 8 000 + 7 000.
          { kind: 'bundle', key: 'retail', quantity: 1, amount: '-2500' },
          // 3 users included (2 with the base, 1 with POS): 7 extra, the
          // first 5 at 1 500 and the next 2 at 1 000.
          { kind: 'extra', key: 'users', quantity: 7, amount: '9500' },
        ],
        monthly: '37000',
        periodMonths: 1,
        monthsCharged: 1,
        total: '37000',
        included: { users: 3, branches: 1, warehouses: 1 },
        extras: { users: 7 },
      });
    },
  );

  it.failing('charges ten months for a year', () => {
    const quote = valueOf(
      priceQuote(CM_BOOK, { products: ['sales'], cycle: 'yearly' }, {}),
    );
    expect(quote).toMatchObject({
      monthly: '15000',
      periodMonths: 12,
      monthsCharged: 10,
      total: '150000',
    });
  });

  it.failing('charges the base alone when nothing is selected', () => {
    const quote = valueOf(
      priceQuote(CM_BOOK, { products: [], cycle: 'monthly' }, { users: 2 }),
    );
    expect(quote.lines).toEqual([
      { kind: 'base', key: 'base', quantity: 1, amount: '5000' },
    ]);
    expect(quote.total).toBe('5000');
    expect(quote.extras).toEqual({});
  });

  it.failing(
    'keeps two decimals in dirhams, and rounds a bundle half up',
    () => {
      const quote = valueOf(
        priceQuote(
          AE_BOOK,
          { products: ['sales', 'accounting'], cycle: 'monthly' },
          { users: 3 },
        ),
      );
      // 12.5% of 179.49 is 22.43625: 22.44.
      expect(quote.lines).toEqual([
        { kind: 'base', key: 'base', quantity: 1, amount: '49.00' },
        { kind: 'product', key: 'accounting', quantity: 1, amount: '79.99' },
        { kind: 'product', key: 'sales', quantity: 1, amount: '99.50' },
        { kind: 'bundle', key: 'books', quantity: 1, amount: '-22.44' },
        { kind: 'extra', key: 'users', quantity: 1, amount: '15.25' },
      ]);
      expect(quote.monthly).toBe('221.30');
      expect(
        valueOf(
          priceQuote(
            AE_BOOK,
            { products: ['sales', 'accounting'], cycle: 'yearly' },
            { users: 3 },
          ),
        ).total,
      ).toBe('2213.00');
    },
  );

  it.failing(
    'applies two bundles that share no product, and counts a product named twice once',
    () => {
      const quote = valueOf(
        priceQuote(
          CM_BOOK,
          {
            products: ['sales', 'inventory', 'pos', 'hr', 'payroll', 'sales'],
            cycle: 'monthly',
          },
          {},
        ),
      );
      expect(quote.lines.filter((line) => line.kind === 'bundle')).toEqual([
        { kind: 'bundle', key: 'retail', quantity: 1, amount: '-2500' },
        { kind: 'bundle', key: 'people', quantity: 1, amount: '-3000' },
      ]);
      expect(quote.lines.filter((line) => line.key === 'sales')).toHaveLength(
        1,
      );
    },
  );

  it.failing('lets the first listed of two overlapping bundles win', () => {
    const book: PriceBook = {
      ...CM_BOOK,
      bundles: [
        { key: 'shop', products: ['sales', 'inventory'], discountPercent: '5' },
        ...CM_BOOK.bundles,
      ],
    };
    const quote = valueOf(
      priceQuote(
        book,
        { products: ['sales', 'inventory', 'pos'], cycle: 'monthly' },
        {},
      ),
    );
    expect(quote.lines.filter((line) => line.kind === 'bundle')).toEqual([
      { kind: 'bundle', key: 'shop', quantity: 1, amount: '-900' },
    ]);
  });

  it.failing(
    'charges no extra at or below what is included, and ignores a meter the book does not price',
    () => {
      const quote = valueOf(
        priceQuote(
          CM_BOOK,
          { products: ['sales'], cycle: 'monthly' },
          { users: 2, branches: 0, coffee: 99 },
        ),
      );
      expect(quote.lines.filter((line) => line.kind === 'extra')).toEqual([]);
      expect(quote.extras).toEqual({});
    },
  );
});

describe('a selection that cannot be quoted', () => {
  it.failing('names a product the book does not offer', () => {
    expect(
      outcomeOf(
        priceQuote(CM_BOOK, { products: ['crm'], cycle: 'monthly' }, {}),
      ),
    ).toBe(BILLING_ERRORS.PRODUCT_NOT_OFFERED);
  });

  it.failing('lacks a product another one needs', () => {
    expect(
      outcomeOf(
        priceQuote(
          CM_BOOK,
          { products: ['pos', 'sales'], cycle: 'monthly' },
          {},
        ),
      ),
    ).toBe(BILLING_ERRORS.REQUIREMENT_MISSING);
    expect(
      outcomeOf(
        priceQuote(CM_BOOK, { products: ['payroll'], cycle: 'monthly' }, {}),
      ),
    ).toBe(BILLING_ERRORS.REQUIREMENT_MISSING);
  });

  it.failing(
    'has a cycle HK does not offer, or usage that is not a whole number from zero',
    () => {
      const quoteWith = (cycle: string, usage: Record<string, unknown>) =>
        outcomeOf(
          priceQuote(
            CM_BOOK,
            { products: ['sales'], cycle: cycle as 'monthly' },
            usage as Record<string, number>,
          ),
        );
      expect(quoteWith('weekly', {})).toBe(`${INVALID} cycle invalid`);
      for (const users of [
        -1,
        2.5,
        '3',
        Number.NaN,
        Number.POSITIVE_INFINITY,
      ]) {
        expect([users, quoteWith('monthly', { users })]).toEqual([
          users,
          `${INVALID} usage invalid`,
        ]);
      }
    },
  );
});

describe('a price book', () => {
  it.failing('is accepted as written, and read back the same', () => {
    expect(valueOf(parsePriceBook(CM_BOOK))).toEqual(CM_BOOK);
    expect(valueOf(parsePriceBook(AE_BOOK))).toEqual(AE_BOOK);
  });

  /** A price book as loose data, to break one thing at a time. */
  interface Draft {
    base: { monthly: unknown; included: Record<string, unknown> };
    products: Record<string, { monthly: unknown; included: unknown }>;
    meters: Record<string, unknown>;
    bundles: { key: unknown; products: unknown; discountPercent: unknown }[];
    yearlyMonthsCharged: unknown;
    trialDays: unknown;
    currency: unknown;
    country: unknown;
    version: unknown;
  }
  const product = (book: Draft, key: string) =>
    book.products[key] as Draft['products'][string];
  const bundle = (book: Draft, index: number) =>
    book.bundles[index] as Draft['bundles'][number];

  const refused = (change: (book: Draft) => void): string => {
    const book = JSON.parse(JSON.stringify(CM_BOOK)) as Draft;
    change(book);
    return outcomeOf(parsePriceBook(book));
  };

  it.failing.each([
    [
      'a price with decimals in francs',
      (b: Draft) => (b.base.monthly = '5000.50'),
      'base amount_invalid',
    ],
    [
      'a negative price',
      (b: Draft) => (product(b, 'sales').monthly = '-1'),
      'products amount_invalid',
    ],
    [
      'a price that is a number',
      (b: Draft) => (product(b, 'sales').monthly = 10000),
      'products amount_invalid',
    ],
    [
      'a price in scientific notation',
      (b: Draft) => (product(b, 'sales').monthly = '1e4'),
      'products amount_invalid',
    ],
    [
      'a product HK does not sell',
      (b: Draft) => (b.products['billing'] = { monthly: '1', included: {} }),
      'products product_invalid',
    ],
    [
      'an included quantity below zero',
      (b: Draft) => (b.base.included['users'] = -1),
      'base included_invalid',
    ],
    [
      'a meter included but not priced',
      (b: Draft) => delete b.meters['warehouses'],
      'meters price_missing',
    ],
    [
      'tiers that do not rise',
      (b: Draft) =>
        (b.meters['users'] = [
          { upTo: 5, unitPrice: '1' },
          { upTo: 5, unitPrice: '1' },
          { upTo: null, unitPrice: '1' },
        ]),
      'meters tiers_invalid',
    ],
    [
      'a last tier that ends',
      (b: Draft) => (b.meters['users'] = [{ upTo: 5, unitPrice: '1' }]),
      'meters tiers_invalid',
    ],
    [
      'a meter with no tier',
      (b: Draft) => (b.meters['users'] = []),
      'meters tiers_invalid',
    ],
    [
      'a bundle of a product not offered',
      (b: Draft) => (bundle(b, 0).products = ['sales', 'crm']),
      'bundles product_not_offered',
    ],
    [
      'a bundle of one product',
      (b: Draft) => (bundle(b, 0).products = ['sales']),
      'bundles too_few',
    ],
    [
      'a bundle naming a product twice',
      (b: Draft) => (bundle(b, 0).products = ['sales', 'sales']),
      'bundles repeated',
    ],
    [
      'a bundle with no discount',
      (b: Draft) => (bundle(b, 0).discountPercent = '0'),
      'bundles discount_invalid',
    ],
    [
      'a bundle giving everything away',
      (b: Draft) => (bundle(b, 0).discountPercent = '100'),
      'bundles discount_invalid',
    ],
    [
      'a bundle taking off more than its cheapest product costs',
      (b: Draft) => (bundle(b, 0).discountPercent = '30'),
      'bundles discount_too_large',
    ],
    [
      'two bundles with one key',
      (b: Draft) => (bundle(b, 1).key = 'retail'),
      'bundles repeated',
    ],
    [
      'a year of no months',
      (b: Draft) => (b.yearlyMonthsCharged = 0),
      'yearlyMonthsCharged invalid',
    ],
    [
      'a year of thirteen months',
      (b: Draft) => (b.yearlyMonthsCharged = 13),
      'yearlyMonthsCharged invalid',
    ],
    [
      'a trial longer than a year',
      (b: Draft) => (b.trialDays = 367),
      'trialDays invalid',
    ],
    [
      'a currency that is not a three-letter code',
      (b: Draft) => (b.currency = 'francs'),
      'currency invalid',
    ],
    [
      'a country HK does not serve',
      (b: Draft) => (b.country = 'FR'),
      'country invalid',
    ],
    ['a version below one', (b: Draft) => (b.version = 0), 'version invalid'],
  ])('is refused with %s', (_what, change, reason) => {
    expect(refused(change)).toBe(`${INVALID} ${reason}`);
  });

  it.failing('is refused when it is not an object at all', () => {
    for (const input of [null, 'book', 42, []]) {
      expect(outcomeOf(parsePriceBook(input))).toBe(`${INVALID} book invalid`);
    }
  });
});

describe('the days left of a period', () => {
  const part = (
    amount: string,
    currency: string,
    daysLeft: number,
    daysInPeriod: number,
  ) => prorate({ amount, currency, daysLeft, daysInPeriod });

  it.failing('are charged in proportion, never rounding up', () => {
    // 10 000 × 20 ÷ 30 is 6 666.67: 6 666 francs.
    expect(valueOf(part('10000', 'XAF', 20, 30))).toBe('6666');
    // 100.00 × 10 ÷ 31 is 32.258: 32.25 dirhams.
    expect(valueOf(part('100.00', 'AED', 10, 31))).toBe('32.25');
    expect(valueOf(part('1', 'XAF', 29, 30))).toBe('0');
  });

  it.failing('are everything on the first day and nothing on the last', () => {
    expect(valueOf(part('10000', 'XAF', 30, 30))).toBe('10000');
    expect(valueOf(part('10000', 'XAF', 0, 30))).toBe('0');
    expect(valueOf(part('99.99', 'AED', 365, 365))).toBe('99.99');
    expect(valueOf(part('0', 'XAF', 15, 30))).toBe('0');
  });

  it.failing('are refused when the days or the amount make no sense', () => {
    for (const [daysLeft, daysInPeriod] of [
      [31, 30],
      [-1, 30],
      [1.5, 30],
      [0, 0],
      [10, 30.5],
      [Number.NaN, 30],
    ]) {
      expect([
        daysLeft,
        daysInPeriod,
        outcomeOf(part('10000', 'XAF', daysLeft ?? 0, daysInPeriod ?? 0)),
      ]).toEqual([daysLeft, daysInPeriod, `${INVALID} days invalid`]);
    }
    for (const amount of ['-1', '10.5', 'ten', '']) {
      expect([amount, outcomeOf(part(amount, 'XAF', 10, 30))]).toEqual([
        amount,
        `${INVALID} amount invalid`,
      ]);
    }
    expect(outcomeOf(part('10', 'xaf', 10, 30))).toBe(
      `${INVALID} currency invalid`,
    );
  });
});
