import {
  TEST_ACCOUNT_IDS,
  TEST_BRANCH_1,
  createTestChart,
  testAccount,
  type Account,
} from '@hk/core/accounts/domain';
import { localizedText } from '@hk/platform/universal';
import type { JournalDraft, JournalEntry } from './journal';
import type { Period, PeriodStatus } from './periods';
import type { JournalIntent, PostingContext, PostingRule } from './posting';

/**
 * A made-up ledger, FOR TESTS: the made-up chart of core/accounts, one
 * fiscal year, and posting rules for an event no product sends. Real
 * charts, rules and currencies can change without changing a test.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

/** The currency the made-up business keeps its books in: two decimals. */
export const TEST_FUNCTIONAL_CURRENCY = 'XTS';
/** A second currency, for documents in foreign money. */
export const TEST_FOREIGN_CURRENCY = 'XXA';

/**
 * Made-up contacts. A line on a customers' or suppliers' account names its
 * contact (ADR 0034), so the fixtures below name these.
 */
export const TEST_CONTACT_IDS = {
  customer: id(0xc0c1),
  otherCustomer: id(0xc0c2),
  supplier: id(0xc0f1),
} as const;

export const TEST_LEDGER_IDS = {
  rounding: id(0x65),
  fiscalYear: id(0xd000),
  journal: id(0xe001),
} as const;

/** The made-up chart, with an account for rounding differences. */
export const createTestLedgerChart = (): Account[] => [
  ...createTestChart(),
  testAccount({
    id: TEST_LEDGER_IDS.rounding,
    code: '65',
    name: localizedText('Rounding differences', 'Écarts d’arrondi'),
    type: 'EXPENSE',
    parentId: TEST_ACCOUNT_IDS.expenses,
    systemRole: 'rounding.difference',
  }),
];

const MONTH_ENDS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** The id of the period for a month of 2026: 1 for January. */
export const testPeriodId = (month: number): string => id(0xd000 + month);

/**
 * The twelve months of 2026, all open unless told otherwise: `statuses`
 * gives a status by month number.
 */
export const createTestPeriods = (
  statuses: Partial<Record<number, PeriodStatus>> = {},
): Period[] =>
  MONTH_ENDS.map((lastDay, index) => {
    const month = String(index + 1).padStart(2, '0');
    return {
      id: testPeriodId(index + 1),
      fiscalYearId: TEST_LEDGER_IDS.fiscalYear,
      index: index + 1,
      startDate: `2026-${month}-01`,
      endDate: `2026-${month}-${lastDay}`,
      status: statuses[index + 1] ?? 'OPEN',
    };
  });

/** The event the made-up rules are for. No product sends it. */
export const TEST_EVENT_TYPE = 'test.sale.issued';

export const TEST_POSTING_RULES: readonly PostingRule[] = [
  {
    eventType: TEST_EVENT_TYPE,
    lineKind: 'line.receivable',
    role: 'ar.trade',
    side: 'debit',
    dimensions: ['contact'],
  },
  {
    eventType: TEST_EVENT_TYPE,
    lineKind: 'line.cash',
    role: 'cash.main',
    side: 'debit',
  },
  {
    eventType: TEST_EVENT_TYPE,
    lineKind: 'line.bank',
    role: 'bank.main',
    side: 'debit',
  },
  {
    eventType: TEST_EVENT_TYPE,
    lineKind: 'line.revenue',
    role: 'income.sales.goods',
    side: 'credit',
    dimensions: ['department', 'project'],
  },
  // The made-up chart has no account for this role.
  {
    eventType: TEST_EVENT_TYPE,
    lineKind: 'line.tax',
    role: 'vat.output',
    side: 'credit',
  },
  // The same kind of line in another event: a rule is for one event only.
  {
    eventType: 'test.other.event',
    lineKind: 'line.other',
    role: 'cash.main',
    side: 'debit',
  },
];

export const testPostingContext = (
  overrides: Partial<PostingContext> = {},
): PostingContext => ({
  chart: createTestLedgerChart(),
  periods: createTestPeriods(),
  lockDate: null,
  mayPostToSoftClosed: false,
  functionalCurrency: TEST_FUNCTIONAL_CURRENCY,
  rules: TEST_POSTING_RULES,
  redirectClosedPeriods: false,
  ...overrides,
});

/** A sale of 100.00 on credit, in the functional currency, on 15 March 2026. */
export const testIntent = (
  overrides: Partial<JournalIntent> = {},
): JournalIntent => ({
  eventId: id(0xe101),
  eventType: TEST_EVENT_TYPE,
  product: 'test',
  documentType: 'test.sale',
  documentId: id(0xe201),
  journalType: 'SALES',
  documentDate: '2026-03-15',
  currency: TEST_FUNCTIONAL_CURRENCY,
  exchangeRate: '1',
  branchId: TEST_BRANCH_1,
  lines: [
    {
      kind: 'line.receivable',
      amount: '100.00',
      contactId: TEST_CONTACT_IDS.customer,
    },
    { kind: 'line.revenue', amount: '100.00' },
  ],
  ...overrides,
});

/** The journal of that sale: it breaks no rule. */
export const testJournalDraft = (
  overrides: Partial<JournalDraft> = {},
): JournalDraft => ({
  journalType: 'SALES',
  postingDate: '2026-03-15',
  documentDate: '2026-03-15',
  periodId: testPeriodId(3),
  source: {
    product: 'test',
    documentType: 'test.sale',
    documentId: id(0xe201),
    eventId: id(0xe101),
  },
  currency: TEST_FUNCTIONAL_CURRENCY,
  exchangeRate: '1',
  lines: [
    {
      accountId: TEST_ACCOUNT_IDS.receivables,
      debit: '100.00',
      credit: '0',
      amountTxn: '100',
      branchId: TEST_BRANCH_1,
      contactId: TEST_CONTACT_IDS.customer,
    },
    {
      accountId: TEST_ACCOUNT_IDS.sales,
      debit: '0',
      credit: '100.00',
      amountTxn: '-100',
      branchId: TEST_BRANCH_1,
    },
  ],
  ...overrides,
});

/** That journal, posted. */
export const testJournalEntry = (
  overrides: Partial<JournalEntry> = {},
): JournalEntry => ({
  ...testJournalDraft(),
  id: TEST_LEDGER_IDS.journal,
  number: 'SALES-000001',
  status: 'POSTED',
  ...overrides,
});

// ── Foreign money ───────────────────────────────────────────────────────────

export const TEST_FX_IDS = {
  /** A bank account kept in the foreign currency. */
  foreignBank: id(0x15),
  payables: id(0x2),
  gainTrade: id(0x71),
  gainFinancial: id(0x72),
  lossTrade: id(0x66),
  lossFinancial: id(0x67),
} as const;

/** Which made-up subtypes are revalued, and as what. */
export const TEST_REVALUATION_CLASSES = {
  trade: ['AR', 'AP'],
  financial: ['BANK', 'CASH'],
} as const;

/**
 * The made-up ledger chart with what a business that deals in foreign
 * money needs: a bank account kept in it, suppliers, and the four accounts
 * for exchange gains and losses.
 */
export const createTestFxChart = (): Account[] => [
  ...createTestLedgerChart(),
  testAccount({
    id: TEST_FX_IDS.foreignBank,
    code: '15',
    name: localizedText('Foreign bank', 'Banque en devises'),
    parentId: TEST_ACCOUNT_IDS.assets,
    subtype: 'BANK',
    currency: TEST_FOREIGN_CURRENCY,
  }),
  testAccount({
    id: TEST_FX_IDS.payables,
    code: '2',
    name: localizedText('Suppliers', 'Fournisseurs'),
    type: 'LIABILITY',
    subtype: 'AP',
    systemRole: 'ap.trade',
  }),
  testAccount({
    id: TEST_FX_IDS.gainTrade,
    code: '71',
    name: localizedText('Exchange gains, trade', 'Gains de change, tiers'),
    type: 'INCOME',
    systemRole: 'fx.gain.trade',
  }),
  testAccount({
    id: TEST_FX_IDS.gainFinancial,
    code: '72',
    name: localizedText('Exchange gains, cash', 'Gains de change, trésorerie'),
    type: 'INCOME',
    systemRole: 'fx.gain.financial',
  }),
  testAccount({
    id: TEST_FX_IDS.lossTrade,
    code: '66',
    name: localizedText('Exchange losses, trade', 'Pertes de change, tiers'),
    type: 'EXPENSE',
    parentId: TEST_ACCOUNT_IDS.expenses,
    systemRole: 'fx.loss.trade',
  }),
  testAccount({
    id: TEST_FX_IDS.lossFinancial,
    code: '67',
    name: localizedText(
      'Exchange losses, cash',
      'Pertes de change, trésorerie',
    ),
    type: 'EXPENSE',
    parentId: TEST_ACCOUNT_IDS.expenses,
    systemRole: 'fx.loss.financial',
  }),
];
