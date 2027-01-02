import {
  ACCOUNTS_PREFIX,
  CORE_ACCOUNT_ROUTES,
  addAccountRequest,
  changeAccountRequest,
  missingRolesQuery,
  missingRolesView,
  previewChartImportRequest,
} from './accounts';
import { CORE_PUBLIC_ROUTES } from './gateway';
import { IMPORTED_CHART_MAX_LENGTH } from './onboarding';

const name = { en: 'Second bank', fr: 'Deuxième banque' };

describe('the chart of accounts (ADR 0104)', () => {
  it('is all under one prefix, which needs a business', () => {
    for (const route of Object.values(CORE_ACCOUNT_ROUTES)) {
      expect(`${route}/`.startsWith(`${ACCOUNTS_PREFIX}/`)).toBe(true);
    }
    expect(CORE_PUBLIC_ROUTES).toContainEqual({
      prefix: ACCOUNTS_PREFIX,
      kind: 'business',
    });
  });

  it('takes a new account with a code and a name in both languages', () => {
    const body = { code: '522', name, type: 'ASSET' };
    expect(addAccountRequest.parse(body)).toEqual(body);
    for (const wrong of [
      { ...body, name: { en: 'Second bank' } },
      { ...body, code: '' },
      { ...body, systemRole: 'bank.main' },
      { ...body, locked: false },
    ]) {
      expect(addAccountRequest.safeParse(wrong).success).toBe(false);
    }
  });

  it('takes a change with the version that was read', () => {
    const body = { name, version: 3 };
    expect(changeAccountRequest.parse(body)).toEqual(body);
    // Null is a change: the account is no longer kept in one currency.
    expect(
      changeAccountRequest.safeParse({ currency: null, version: 1 }).success,
    ).toBe(true);
    for (const wrong of [
      { name },
      { version: 3 },
      { ...body, type: 'ASSET' },
      { ...body, parentId: null },
      { ...body, status: 'ARCHIVED' },
    ]) {
      expect(changeAccountRequest.safeParse(wrong).success).toBe(false);
    }
  });

  it('takes a file no larger than the one a chart is made from', () => {
    const file = (length: number) => ({ csv: 'x'.repeat(length) });
    expect(
      previewChartImportRequest.safeParse(file(IMPORTED_CHART_MAX_LENGTH))
        .success,
    ).toBe(true);
    expect(
      previewChartImportRequest.safeParse(file(IMPORTED_CHART_MAX_LENGTH + 1))
        .success,
    ).toBe(false);
  });

  it('asks which roles are missing for products, by key (ADR 0145)', () => {
    expect(missingRolesQuery.parse({ products: 'sales,inventory' })).toEqual({
      products: ['sales', 'inventory'],
    });
    for (const wrong of [{ products: '' }, { products: 'sales,cars' }, {}])
      expect(missingRolesQuery.safeParse(wrong).success).toBe(false);
    const answer = {
      roles: [
        { role: 'vat.output', template: { code: '4431', name } },
        { role: 'fx.loss.provision', template: null },
      ],
    };
    expect(missingRolesView.parse(answer)).toEqual(answer);
  });
});
