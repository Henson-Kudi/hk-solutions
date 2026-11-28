import type { ChartTemplate } from '@hk/country-packs/kernel';
import { localizedText } from '@hk/platform/universal';
import type { Account } from './account';

/**
 * A made-up chart and a made-up template, FOR TESTS ONLY.
 *
 * The chart's tests must not depend on any country's real chart: when the
 * SYSCOHADA template gains an account, these tests should not change. So
 * they run against a small chart invented here, which has one of
 * everything the rules talk about.
 *
 *   1    Assets                      parent
 *   10     Cash                      parent, open to branch sub-accounts
 *   101      Main till               holds cash.main
 *   102      Akwa till               branch BRANCH_1's own
 *   11     Bank                      holds bank.main, locked, kept in XTS
 *   12     Receivables               holds ar.trade
 *   13     Stock                     no role
 *   3    Equity                      parent, hidden in branches
 *   31     Retained earnings         holds equity.retained_earnings, locked
 *   4    Sales                       top-level, holds income.sales.goods
 *   6    Expenses                    parent
 *   61     Rent                      restricted to BRANCH_1
 *   62     Old costs                 archived
 */
const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

export const TEST_BRANCH_1 = id(0xbb01);
export const TEST_BRANCH_2 = id(0xbb02);

export const TEST_ACCOUNT_IDS = {
  assets: id(0x1),
  cash: id(0x10),
  mainTill: id(0x101),
  akwaTill: id(0x102),
  bank: id(0x11),
  receivables: id(0x12),
  stock: id(0x13),
  equity: id(0x3),
  retained: id(0x31),
  sales: id(0x4),
  expenses: id(0x6),
  rent: id(0x61),
  oldCosts: id(0x62),
} as const;

const IDS = TEST_ACCOUNT_IDS;

/** An account with every field filled in, valid unless overridden. */
export const testAccount = (overrides: Partial<Account> = {}): Account => ({
  id: id(0x999),
  code: '999',
  name: localizedText('Test account', 'Compte de test'),
  type: 'ASSET',
  subtype: 'GENERAL',
  frameworkClass: null,
  parentId: null,
  isPostable: true,
  systemRole: null,
  locked: false,
  branchPolicy: 'INHERIT',
  allowedBranchIds: null,
  ownerBranchId: null,
  currency: null,
  status: 'ACTIVE',
  version: 1,
  ...overrides,
});

const make = (
  accountId: string,
  code: string,
  english: string,
  french: string,
  overrides: Partial<Account> = {},
): Account =>
  testAccount({
    id: accountId,
    code,
    name: localizedText(english, french),
    ...overrides,
  });

/** A fresh copy of the made-up chart. It breaks no rule. */
export const createTestChart = (): Account[] => [
  make(IDS.assets, '1', 'Assets', 'Actifs', { isPostable: false }),
  make(IDS.cash, '10', 'Cash', 'Caisse', {
    parentId: IDS.assets,
    subtype: 'CASH',
    isPostable: false,
    branchPolicy: 'BRANCH_EXTENDABLE',
  }),
  make(IDS.mainTill, '101', 'Main till', 'Caisse principale', {
    parentId: IDS.cash,
    subtype: 'CASH',
    systemRole: 'cash.main',
  }),
  make(IDS.akwaTill, '102', 'Akwa till', 'Caisse Akwa', {
    parentId: IDS.cash,
    subtype: 'CASH',
    ownerBranchId: TEST_BRANCH_1,
  }),
  make(IDS.bank, '11', 'Bank', 'Banque', {
    parentId: IDS.assets,
    subtype: 'BANK',
    systemRole: 'bank.main',
    locked: true,
    currency: 'XTS',
  }),
  make(IDS.receivables, '12', 'Receivables', 'Clients', {
    parentId: IDS.assets,
    subtype: 'AR',
    systemRole: 'ar.trade',
  }),
  make(IDS.stock, '13', 'Stock', 'Stocks', {
    parentId: IDS.assets,
    subtype: 'INVENTORY',
  }),
  make(IDS.equity, '3', 'Equity', 'Capitaux propres', {
    type: 'EQUITY',
    isPostable: false,
    branchPolicy: 'HIDDEN_IN_BRANCHES',
  }),
  make(IDS.retained, '31', 'Retained earnings', 'Report à nouveau', {
    type: 'EQUITY',
    parentId: IDS.equity,
    systemRole: 'equity.retained_earnings',
    locked: true,
  }),
  make(IDS.sales, '4', 'Sales', 'Ventes', {
    type: 'INCOME',
    systemRole: 'income.sales.goods',
  }),
  make(IDS.expenses, '6', 'Expenses', 'Charges', {
    type: 'EXPENSE',
    isPostable: false,
  }),
  make(IDS.rent, '61', 'Rent', 'Loyers', {
    type: 'EXPENSE',
    parentId: IDS.expenses,
    branchPolicy: 'BRANCH_RESTRICTED',
    allowedBranchIds: [TEST_BRANCH_1],
  }),
  make(IDS.oldCosts, '62', 'Old costs', 'Anciennes charges', {
    type: 'EXPENSE',
    parentId: IDS.expenses,
    isPostable: false,
    status: 'ARCHIVED',
  }),
];

/** The made-up chart with one account replaced, for breaking one rule at a time. */
export const testChartWith = (
  accountId: string,
  change: Partial<Account>,
): Account[] =>
  createTestChart().map((account) =>
    account.id === accountId ? { ...account, ...change } : account,
  );

/**
 * A made-up template, shaped like a pack's. Codes are digits, as a
 * framework might demand; TEST_CODE_PATTERN is the pattern that goes with it.
 */
export const TEST_CODE_PATTERN = /^[0-9]{1,6}$/;

export const TEST_CHART_TEMPLATE: ChartTemplate = {
  key: 'test.standard',
  name: localizedText('Test chart', 'Plan de test'),
  framework: 'TEST',
  accounts: [
    {
      code: '1',
      name: localizedText('Assets', 'Actifs'),
      type: 'ASSET',
      subtype: 'GENERAL',
      frameworkClass: '1',
    },
    {
      code: '10',
      name: localizedText('Cash', 'Caisse'),
      type: 'ASSET',
      subtype: 'CASH',
      parentCode: '1',
      branchPolicy: 'BRANCH_EXTENDABLE',
    },
    {
      code: '101',
      name: localizedText('Main till', 'Caisse principale'),
      type: 'ASSET',
      subtype: 'CASH',
      parentCode: '10',
      systemRole: 'cash.main',
    },
    {
      code: '11',
      name: localizedText('Bank', 'Banque'),
      type: 'ASSET',
      subtype: 'BANK',
      parentCode: '1',
      systemRole: 'bank.main',
      locked: true,
      currency: 'XTS',
    },
    {
      code: '12',
      name: localizedText('Receivables', 'Clients'),
      type: 'ASSET',
      subtype: 'AR',
      parentCode: '1',
      systemRole: 'ar.trade',
    },
    {
      code: '14',
      name: localizedText('Mobile money', 'Monnaie mobile'),
      type: 'ASSET',
      subtype: 'MOBILE_MONEY',
      parentCode: '1',
    },
    {
      code: '141',
      name: localizedText('Wallets', 'Portefeuilles'),
      type: 'ASSET',
      subtype: 'MOBILE_MONEY',
      parentCode: '14',
      systemRole: 'mobile_money.main',
    },
    {
      code: '3',
      name: localizedText('Equity', 'Capitaux propres'),
      type: 'EQUITY',
      subtype: 'GENERAL',
      branchPolicy: 'HIDDEN_IN_BRANCHES',
    },
    {
      code: '31',
      name: localizedText('Retained earnings', 'Report à nouveau'),
      type: 'EQUITY',
      subtype: 'GENERAL',
      parentCode: '3',
      systemRole: 'equity.retained_earnings',
      locked: true,
    },
    {
      code: '4',
      name: localizedText('Sales', 'Ventes'),
      type: 'INCOME',
      subtype: 'GENERAL',
      systemRole: 'income.sales.goods',
    },
  ],
};

/** Ids that count up, so a test can tell which account was made when. */
export const countingIds = (start = 0x5000): (() => string) => {
  let next = start;
  return () => {
    next += 1;
    return id(next);
  };
};
