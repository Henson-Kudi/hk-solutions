import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
} from '@hk/core/accounts/domain';
import { LEDGER_ERRORS } from './errors';
import {
  buildBalanceSheet,
  buildGeneralLedger,
  buildProfitAndLoss,
  buildTrialBalance,
  type LedgerLine,
  type PeriodBalance,
} from './reports';
import {
  createTestLedgerChart,
  createTestPeriods,
  testPeriodId,
} from './test-ledger';

/**
 * The reports every business has, over a made-up quarter small enough to
 * add up by hand.
 *
 * Every chart, amount and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const balance = (
  month: number,
  accountId: string,
  debit: string,
  credit: string,
  branchId: string = TEST_BRANCH_1,
): PeriodBalance => ({
  accountId,
  periodId: testPeriodId(month),
  branchId,
  debit,
  credit,
});

/**
 * January: a sale of 1,000 on credit.
 * February: 400 of it is paid into the till; 150 of rent is paid from the
 * till; branch 2 sells 70 for stock.
 * March: another sale of 200 on credit; the owner puts 500 in the bank.
 */
const QUARTER: PeriodBalance[] = [
  balance(1, IDS.receivables, '1000', '0'),
  balance(1, IDS.sales, '0', '1000'),
  balance(2, IDS.mainTill, '400', '150'),
  balance(2, IDS.receivables, '0', '400'),
  balance(2, IDS.rent, '150', '0'),
  balance(2, IDS.stock, '70', '0', TEST_BRANCH_2),
  balance(2, IDS.sales, '0', '70', TEST_BRANCH_2),
  balance(3, IDS.receivables, '200', '0'),
  balance(3, IDS.sales, '0', '200'),
  balance(3, IDS.bank, '500', '0'),
  balance(3, IDS.retained, '0', '500'),
];

const basics = {
  chart: createTestLedgerChart(),
  functionalCurrency: 'XTS',
  periods: createTestPeriods(),
  balances: QUARTER,
};

const valueOf = <T>(result: { ok: boolean; value?: T; error?: unknown }): T => {
  if (!result.ok) throw result.error;
  return result.value as T;
};

const reasonOf = (result: {
  ok: boolean;
  error?: { code: string; details?: Readonly<Record<string, unknown>> };
}): unknown =>
  result.ok
    ? 'ok'
    : [result.error?.code, result.error?.details?.['reason']].join(' ');

const REFUSED = (reason: string) => `${LEDGER_ERRORS.REPORT_INVALID} ${reason}`;

describe('a trial balance', () => {
  it('shows what each account held before, what moved, and what it holds after', () => {
    const report = valueOf(
      buildTrialBalance({ ...basics, from: '2026-02-01', to: '2026-03-31' }),
    );
    expect(
      report.rows.map((row) => [
        row.code,
        row.opening.debit,
        row.opening.credit,
        row.movement.debit,
        row.movement.credit,
        row.closing.debit,
        row.closing.credit,
      ]),
    ).toEqual([
      ['101', '0.00', '0.00', '400.00', '150.00', '250.00', '0.00'],
      ['11', '0.00', '0.00', '500.00', '0.00', '500.00', '0.00'],
      ['12', '1000.00', '0.00', '200.00', '400.00', '800.00', '0.00'],
      ['13', '0.00', '0.00', '70.00', '0.00', '70.00', '0.00'],
      ['31', '0.00', '0.00', '0.00', '500.00', '0.00', '500.00'],
      ['4', '0.00', '1000.00', '0.00', '270.00', '0.00', '1270.00'],
      ['61', '0.00', '0.00', '150.00', '0.00', '150.00', '0.00'],
    ]);
    expect(report.totals).toEqual({
      opening: { debit: '1000.00', credit: '1000.00' },
      movement: { debit: '1320.00', credit: '1320.00' },
      closing: { debit: '1770.00', credit: '1770.00' },
    });
    expect(report).toMatchObject({
      from: '2026-02-01',
      to: '2026-03-31',
      branchId: null,
      currency: 'XTS',
      balanced: true,
    });
  });

  it('is for one branch when asked, and that branch’s figures need not balance', () => {
    const report = valueOf(
      buildTrialBalance({
        ...basics,
        from: '2026-01-01',
        to: '2026-03-31',
        branchId: TEST_BRANCH_2,
      }),
    );
    expect(report.rows.map((row) => [row.code, row.closing])).toEqual([
      ['13', { debit: '70.00', credit: '0.00' }],
      ['4', { debit: '0.00', credit: '70.00' }],
    ]);
    expect(report.branchId).toBe(TEST_BRANCH_2);
  });

  it('says when the books do not balance, rather than hiding it', () => {
    const report = valueOf(
      buildTrialBalance({
        ...basics,
        balances: [...QUARTER, balance(3, IDS.stock, '0.01', '0')],
        from: '2026-01-01',
        to: '2026-03-31',
      }),
    );
    expect(report.balanced).toBe(false);
  });

  it('leaves out accounts that held nothing and did not move, and keeps one whose movement nets to nothing', () => {
    const report = valueOf(
      buildTrialBalance({
        ...basics,
        balances: [balance(1, IDS.stock, '5', '5')],
        from: '2026-01-01',
        to: '2026-01-31',
      }),
    );
    expect(
      report.rows.map((row) => [row.code, row.movement, row.closing]),
    ).toEqual([
      [
        '13',
        { debit: '5.00', credit: '5.00' },
        { debit: '0.00', credit: '0.00' },
      ],
    ]);
  });

  it.each([
    ['a date that is not one', 'soon', '2026-03-31', 'date_invalid'],
    ['an end before the start', '2026-03-01', '2026-01-31', 'range_invalid'],
    [
      'a start in the middle of a period',
      '2026-01-15',
      '2026-03-31',
      'not_period_start',
    ],
    [
      'an end in the middle of a period',
      '2026-01-01',
      '2026-03-30',
      'not_period_end',
    ],
    [
      'a start outside every fiscal year',
      '2025-12-01',
      '2026-03-31',
      'not_period_start',
    ],
  ])('is refused for %s', (_what, from, to, reason) => {
    expect(reasonOf(buildTrialBalance({ ...basics, from, to }))).toBe(
      REFUSED(reason),
    );
    expect(reasonOf(buildProfitAndLoss({ ...basics, from, to }))).toBe(
      REFUSED(reason),
    );
  });
});

describe('a profit and loss statement', () => {
  it('shows income and expenses as trees, and what is left', () => {
    const report = valueOf(
      buildProfitAndLoss({ ...basics, from: '2026-01-01', to: '2026-03-31' }),
    );
    expect(report.income).toEqual({
      type: 'INCOME',
      rows: [
        {
          accountId: IDS.sales,
          code: '4',
          name: expect.anything(),
          depth: 0,
          amount: '1270.00',
        },
      ],
      total: '1270.00',
    });
    // A parent shows what is beneath it.
    expect(
      report.expenses.rows.map((row) => [row.code, row.depth, row.amount]),
    ).toEqual([
      ['6', 0, '150.00'],
      ['61', 1, '150.00'],
    ]);
    expect(report.expenses.total).toBe('150.00');
    expect(report.result).toBe('1120.00');
  });

  it('counts only the periods asked', () => {
    const february = valueOf(
      buildProfitAndLoss({ ...basics, from: '2026-02-01', to: '2026-02-28' }),
    );
    expect([
      february.income.total,
      february.expenses.total,
      february.result,
    ]).toEqual(['70.00', '150.00', '-80.00']);
  });

  it('is for one branch when asked', () => {
    const report = valueOf(
      buildProfitAndLoss({
        ...basics,
        from: '2026-01-01',
        to: '2026-03-31',
        branchId: TEST_BRANCH_1,
      }),
    );
    expect([report.income.total, report.expenses.total, report.result]).toEqual(
      ['1200.00', '150.00', '1050.00'],
    );
  });

  it('shows a refund as less income, not as an expense', () => {
    const report = valueOf(
      buildProfitAndLoss({
        ...basics,
        balances: [balance(1, IDS.sales, '30', '100')],
        from: '2026-01-01',
        to: '2026-01-31',
      }),
    );
    expect([report.income.total, report.expenses.total]).toEqual([
      '70.00',
      '0.00',
    ]);
  });
});

describe('a balance sheet', () => {
  it('shows what is owned and owed at the end of a period, and balances', () => {
    const report = valueOf(
      buildBalanceSheet({ ...basics, asOf: '2026-03-31' }),
    );
    expect(
      report.assets.rows.map((row) => [row.code, row.depth, row.amount]),
    ).toEqual([
      ['1', 0, '1620.00'],
      ['10', 1, '250.00'],
      ['101', 2, '250.00'],
      ['11', 1, '500.00'],
      ['12', 1, '800.00'],
      ['13', 1, '70.00'],
    ]);
    expect(report.liabilities).toEqual({
      type: 'LIABILITY',
      rows: [],
      total: '0.00',
    });
    expect(report.equity.rows.map((row) => [row.code, row.amount])).toEqual([
      ['3', '500.00'],
      ['31', '500.00'],
    ]);
    expect(report).toMatchObject({
      asOf: '2026-03-31',
      // The quarter's profit, not yet carried to equity.
      resultNotClosed: '1120.00',
      totalAssets: '1620.00',
      totalLiabilitiesAndEquity: '1620.00',
      balanced: true,
    });
  });

  it('counts everything through the day asked, and nothing after', () => {
    const report = valueOf(
      buildBalanceSheet({ ...basics, asOf: '2026-01-31' }),
    );
    expect([
      report.totalAssets,
      report.resultNotClosed,
      report.balanced,
    ]).toEqual(['1000.00', '1000.00', true]);
  });

  it('shows an account that is overdrawn as a negative amount where it belongs', () => {
    const report = valueOf(
      buildBalanceSheet({
        ...basics,
        balances: [
          balance(1, IDS.mainTill, '0', '40'),
          balance(1, IDS.stock, '40', '0'),
        ],
        asOf: '2026-01-31',
      }),
    );
    expect(report.assets.rows.map((row) => [row.code, row.amount])).toEqual([
      ['1', '0.00'],
      ['10', '-40.00'],
      ['101', '-40.00'],
      ['13', '40.00'],
    ]);
  });

  it.each([
    ['a date that is not one', 'year end', 'date_invalid'],
    ['a day that is not the last of a period', '2026-03-30', 'not_period_end'],
    ['a day outside every fiscal year', '2027-01-31', 'not_period_end'],
  ])('is refused for %s', (_what, asOf, reason) => {
    expect(reasonOf(buildBalanceSheet({ ...basics, asOf }))).toBe(
      REFUSED(reason),
    );
  });
});

describe('a general ledger', () => {
  const line = (
    n: number,
    postingDate: string,
    accountId: string,
    debit: string,
    credit: string,
    overrides: Partial<LedgerLine> = {},
  ): LedgerLine => ({
    journalId: id(0xe000 + n),
    journalNumber: `SALES-${String(n).padStart(6, '0')}`,
    journalType: 'SALES',
    postingDate,
    documentType: 'test.sale',
    documentId: id(0xe200 + n),
    lineNo: 1,
    accountId,
    debit,
    credit,
    branchId: TEST_BRANCH_1,
    ...overrides,
  });

  const input = {
    chart: basics.chart,
    functionalCurrency: 'XTS',
    from: '2026-02-10',
    to: '2026-03-20',
    openings: [{ accountId: IDS.receivables, debit: '1000', credit: '0' }],
    lines: [
      // Given out of order: the report puts them in order.
      line(3, '2026-03-05', IDS.receivables, '200', '0', {
        contactId: id(0xc1),
        memo: 'Invoice 3',
      }),
      line(2, '2026-02-12', IDS.receivables, '0', '400'),
      line(2, '2026-02-12', IDS.mainTill, '400', '0', { lineNo: 2 }),
      line(3, '2026-03-05', IDS.sales, '0', '200', { lineNo: 2 }),
    ],
  };

  it('lists each account’s lines in order, with a running balance from its opening', () => {
    const report = valueOf(buildGeneralLedger(input));
    expect(report.accounts.map((account) => account.code)).toEqual([
      '101',
      '12',
      '4',
    ]);
    const receivables = report.accounts[1];
    expect(receivables).toMatchObject({
      accountId: IDS.receivables,
      opening: '1000.00',
      totalDebit: '200.00',
      totalCredit: '400.00',
      closing: '800.00',
    });
    expect(receivables?.entries).toEqual([
      {
        postingDate: '2026-02-12',
        journalId: id(0xe002),
        journalNumber: 'SALES-000002',
        journalType: 'SALES',
        documentType: 'test.sale',
        documentId: id(0xe202),
        branchId: TEST_BRANCH_1,
        contactId: null,
        memo: null,
        debit: '0.00',
        credit: '400.00',
        balance: '600.00',
      },
      {
        postingDate: '2026-03-05',
        journalId: id(0xe003),
        journalNumber: 'SALES-000003',
        journalType: 'SALES',
        documentType: 'test.sale',
        documentId: id(0xe203),
        branchId: TEST_BRANCH_1,
        contactId: id(0xc1),
        memo: 'Invoice 3',
        debit: '200.00',
        credit: '0.00',
        balance: '800.00',
      },
    ]);
    // An account that stands on the credit side runs negative.
    expect(report.accounts[2]).toMatchObject({
      opening: '0.00',
      closing: '-200.00',
    });
  });

  it('is an account statement when one account is asked, given even when it is empty', () => {
    const one = valueOf(
      buildGeneralLedger({ ...input, accountId: IDS.mainTill }),
    );
    expect(
      one.accounts.map((account) => [account.code, account.closing]),
    ).toEqual([['101', '400.00']]);
    const empty = valueOf(
      buildGeneralLedger({ ...input, accountId: IDS.stock }),
    );
    expect(empty.accounts).toEqual([
      expect.objectContaining({
        code: '13',
        opening: '0.00',
        entries: [],
        closing: '0.00',
      }),
    ]);
  });

  it('keeps the lines of one journal in the order they were written', () => {
    const report = valueOf(
      buildGeneralLedger({
        ...input,
        openings: [],
        lines: [
          line(5, '2026-03-01', IDS.stock, '0', '3', { lineNo: 12 }),
          line(5, '2026-03-01', IDS.stock, '10', '0', { lineNo: 2 }),
        ],
      }),
    );
    expect(report.accounts[0]?.entries.map((entry) => entry.balance)).toEqual([
      '10.00',
      '7.00',
    ]);
  });

  it.each([
    ['a date that is not one', { from: 'then' }, 'date_invalid'],
    ['an end before the start', { from: '2026-03-21' }, 'range_invalid'],
    [
      'an account that is not in the chart',
      { accountId: id(0xdead) },
      'account_missing',
    ],
  ])('is refused for %s', (_what, overrides, reason) => {
    expect(reasonOf(buildGeneralLedger({ ...input, ...overrides }))).toBe(
      REFUSED(reason),
    );
  });

  it('takes any two dates: it does not need whole periods', () => {
    expect(buildGeneralLedger({ ...input, from: '2026-02-11' }).ok).toBe(true);
  });
});
