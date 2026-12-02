import { COUNTRY_CODES } from '@hk/country-packs/kernel';
import { isDomainError, type Result } from '@hk/platform/universal';
import type { PriceBook } from './pricing';

/**
 * Price books FOR TESTS. Every price here is invented: HK's real prices
 * are plan open item 7.
 */

// Country codes come from the packs' registry, never from a literal here.
const [CAMEROON, EMIRATES] = COUNTRY_CODES;

/** Cameroon, in francs: no minor unit. */
export const CM_BOOK: PriceBook = {
  id: 'book-cm-1',
  country: CAMEROON,
  currency: 'XAF',
  version: 1,
  tenantId: null,
  base: { monthly: '5000', included: { users: 2, branches: 1 } },
  products: {
    sales: { monthly: '10000', included: {} },
    purchases: { monthly: '6000', included: {} },
    inventory: { monthly: '8000', included: { warehouses: 1 } },
    pos: { monthly: '7000', included: { users: 1 } },
    hr: { monthly: '6000', included: {} },
    payroll: { monthly: '9000', included: { employees: 10 } },
  },
  meters: {
    users: [
      { upTo: 5, unitPrice: '1500' },
      { upTo: null, unitPrice: '1000' },
    ],
    branches: [{ upTo: null, unitPrice: '5000' }],
    warehouses: [{ upTo: null, unitPrice: '3000' }],
    employees: [{ upTo: null, unitPrice: '200' }],
  },
  bundles: [
    {
      key: 'retail',
      products: ['sales', 'inventory', 'pos'],
      discountPercent: '10',
    },
    { key: 'people', products: ['hr', 'payroll'], discountPercent: '20' },
  ],
  yearlyMonthsCharged: 10,
  trialDays: 30,
};

/** The UAE, in dirhams: two decimals. */
export const AE_BOOK: PriceBook = {
  id: 'book-ae-1',
  country: EMIRATES,
  currency: 'AED',
  version: 1,
  tenantId: null,
  base: { monthly: '49.00', included: { users: 2 } },
  products: {
    sales: { monthly: '99.50', included: {} },
    accounting: { monthly: '79.99', included: {} },
  },
  meters: { users: [{ upTo: null, unitPrice: '15.25' }] },
  bundles: [
    {
      key: 'books',
      products: ['sales', 'accounting'],
      discountPercent: '12.5',
    },
  ],
  yearlyMonthsCharged: 10,
  trialDays: 14,
};

/** A later version of the Cameroon book: Sales costs more. */
export const CM_BOOK_V2: PriceBook = {
  ...CM_BOOK,
  id: 'book-cm-2',
  version: 2,
  products: {
    ...CM_BOOK.products,
    sales: { monthly: '12000', included: {} },
  },
};

/** The value, or a thrown error naming the code, field and reason. */
export const valueOf = <T>(result: Result<T>): T => {
  if (result.ok) return result.value;
  throw new Error(`refused: ${outcomeOf(result)}`);
};

/** "ok", or the error's code with its field and reason. */
export const outcomeOf = (result: Result<unknown>): string => {
  if (result.ok) return 'ok';
  const error = result.error;
  return isDomainError(error)
    ? [error.code, error.details?.['field'], error.details?.['reason']]
        .filter(Boolean)
        .join(' ')
    : 'not a domain error';
};
