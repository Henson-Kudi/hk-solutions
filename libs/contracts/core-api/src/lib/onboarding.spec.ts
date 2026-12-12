import { CORE_PUBLIC_ROUTES } from './gateway';
import {
  CORE_ONBOARDING_ROUTES,
  IMPORTED_CHART_MAX_LENGTH,
  ONBOARDING_PREFIX,
  chooseProductsRequest,
  setUpBooksRequest,
  startBusinessRequest,
} from './onboarding';

describe('the routes of setting a business up (ADR 0098)', () => {
  it('are all under /onboarding, which needs a business', () => {
    for (const route of Object.values(CORE_ONBOARDING_ROUTES)) {
      expect(`${route}/`.startsWith(`${ONBOARDING_PREFIX}/`)).toBe(true);
    }
    expect(CORE_PUBLIC_ROUTES).toContainEqual({
      prefix: ONBOARDING_PREFIX,
      kind: 'business',
    });
  });
});

describe('the requests', () => {
  const least = { country: 'CM', name: 'Ada Boutique', legalForm: 'sarl' };

  it('to create a business need its country, name and legal form', () => {
    expect(startBusinessRequest.parse(least)).toEqual(least);
    for (const key of Object.keys(least)) {
      expect(
        startBusinessRequest.safeParse({ ...least, [key]: undefined }).success,
      ).toBe(false);
    }
  });

  it.each([
    ['an owner of its own choosing', { userId: 'someone' }],
    ['a status', { status: 'ACTIVE' }],
    ['a month that is not one', { fiscalYearStartMonth: 13 }],
    ['a registration number that is not text', { registration: { niu: 1 } }],
  ])('to create a business are refused with %s', (_label, extra) => {
    expect(startBusinessRequest.safeParse({ ...least, ...extra }).success).toBe(
      false,
    );
  });

  it('for the books take the template, or a file', () => {
    const csv = 'code,name,type\n57,Cash,ASSET';
    for (const chart of [
      { from: 'template' },
      { from: 'import', csv, roleMapping: { CASH: '57' } },
    ]) {
      expect(setUpBooksRequest.parse({ chart })).toEqual({ chart });
    }
    for (const chart of [
      { from: 'template', csv },
      { from: 'import' },
      { from: 'import', csv: 'x'.repeat(IMPORTED_CHART_MAX_LENGTH + 1) },
    ]) {
      expect(setUpBooksRequest.safeParse({ chart }).success).toBe(false);
    }
  });

  it('for the products name at least one there is', () => {
    const body = { products: ['sales'], cycle: 'monthly' };
    expect(chooseProductsRequest.parse(body)).toEqual(body);
    for (const wrong of [
      { ...body, products: [] },
      { ...body, products: ['core'] },
      { ...body, cycle: 'weekly' },
    ]) {
      expect(chooseProductsRequest.safeParse(wrong).success).toBe(false);
    }
  });
});
