import { fakeChartFromTemplate } from '@hk/client/data-client';
import type { AccountView } from '@hk/contracts/core-api';

// Made up, for the tests and stories: no country's chart, no one's business.
export const SAMPLE_BUSINESS = '01940000-0000-7000-8000-0000000000b7';
export const SAMPLE_BRANCHES = [
  { id: '01940000-0000-7000-8000-0000000000e1', name: 'Harbour Road' },
  { id: '01940000-0000-7000-8000-0000000000e2', name: 'Hill Market' },
];

const named = (en: string, fr: string) => ({ en, fr });

/** A small chart: five groups, a few accounts HK posts to, a sub-account. */
export function sampleChart(): AccountView[] {
  return fakeChartFromTemplate([
    {
      code: '1',
      name: named('Capital and reserves', 'Capitaux propres'),
      type: 'EQUITY',
      subtype: 'GROUP',
    },
    {
      code: '101',
      name: named('Share capital', 'Capital social'),
      type: 'EQUITY',
      subtype: 'CAPITAL',
      parentCode: '1',
      systemRole: 'equity.capital',
    },
    {
      code: '4',
      name: named('Third parties', 'Tiers'),
      type: 'ASSET',
      subtype: 'GROUP',
    },
    {
      code: '411',
      name: named('Customers', 'Clients'),
      type: 'ASSET',
      subtype: 'RECEIVABLE',
      parentCode: '4',
      systemRole: 'ar.trade',
    },
    {
      code: '5',
      name: named('Cash and banks', 'Trésorerie'),
      type: 'ASSET',
      subtype: 'GROUP',
    },
    {
      code: '521',
      name: named('Banks', 'Banques'),
      type: 'ASSET',
      subtype: 'BANK',
      parentCode: '5',
    },
    {
      code: '571',
      name: named('Cash', 'Caisse'),
      type: 'ASSET',
      subtype: 'CASH',
      parentCode: '5',
      systemRole: 'cash.main',
      locked: false,
    },
    {
      code: '6',
      name: named('Expenses', 'Charges'),
      type: 'EXPENSE',
      subtype: 'GROUP',
    },
    {
      code: '601',
      name: named('Purchases of goods', 'Achats de marchandises'),
      type: 'EXPENSE',
      subtype: 'PURCHASES',
      parentCode: '6',
    },
    {
      code: '622',
      name: named('Rent', 'Locations'),
      type: 'EXPENSE',
      subtype: 'RENT',
      parentCode: '6',
    },
    {
      code: '6222',
      name: named('Shop rent', 'Loyer de la boutique'),
      type: 'EXPENSE',
      subtype: 'RENT',
      parentCode: '622',
    },
    {
      code: '7',
      name: named('Income', 'Produits'),
      type: 'INCOME',
      subtype: 'GROUP',
    },
    {
      code: '701',
      name: named('Sales of goods', 'Ventes de marchandises'),
      type: 'INCOME',
      subtype: 'SALES',
      parentCode: '7',
      systemRole: 'revenue.sales',
    },
  ]);
}
