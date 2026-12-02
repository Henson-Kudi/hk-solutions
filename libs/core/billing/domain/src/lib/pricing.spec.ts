import { priceQuote, type PriceBook } from './pricing';
import { CM_BOOK, valueOf } from './pricing.fixtures';

/**
 * ⚑ Money path: cases added with the implementation of pricing (ADR 0046),
 * after breaking the code on purpose showed two things the tests written
 * first (pricing.failure.spec.ts, pricing.property.spec.ts) did not pin
 * down. Those files are unchanged. Every price is invented.
 */

describe('extras of several meters', () => {
  it('are listed by meter name, whatever order the book or the usage names them in', () => {
    const quote = valueOf(
      priceQuote(
        CM_BOOK,
        { products: ['sales', 'inventory'], cycle: 'monthly' },
        { warehouses: 3, users: 4, branches: 2 },
      ),
    );
    expect(quote.lines.filter((line) => line.kind === 'extra')).toEqual([
      { kind: 'extra', key: 'branches', quantity: 1, amount: '5000' },
      { kind: 'extra', key: 'users', quantity: 2, amount: '3000' },
      { kind: 'extra', key: 'warehouses', quantity: 2, amount: '6000' },
    ]);
    expect(quote.extras).toEqual({ branches: 1, users: 2, warehouses: 2 });
    // 5 000 + 10 000 + 8 000 + 5 000 + 3 000 + 6 000.
    expect(quote.monthly).toBe('37000');
  });
});

describe('extras priced in three tiers', () => {
  const book: PriceBook = {
    ...CM_BOOK,
    meters: {
      ...CM_BOOK.meters,
      users: [
        { upTo: 5, unitPrice: '1500' },
        { upTo: 10, unitPrice: '1000' },
        { upTo: null, unitPrice: '400' },
      ],
    },
  };
  const extraFor = (users: number) =>
    valueOf(
      priceQuote(book, { products: [], cycle: 'monthly' }, { users }),
    ).lines.find((line) => line.kind === 'extra');

  it('charge each tier for its own units only: the second tier is extras 6 to 10', () => {
    // 2 users included: 14 used is 12 extra, 5 at 1 500, 5 at 1 000, 2 at 400.
    expect(extraFor(14)).toEqual({
      kind: 'extra',
      key: 'users',
      quantity: 12,
      amount: '13300',
    });
  });

  it('stop exactly at each tier’s edge', () => {
    expect(extraFor(7)?.amount).toBe('7500');
    expect(extraFor(8)?.amount).toBe('8500');
    expect(extraFor(12)?.amount).toBe('12500');
    expect(extraFor(13)?.amount).toBe('12900');
  });
});
