import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
  findChartIssues,
  type Account,
} from '@hk/core/accounts/domain';
import { Decimal } from '@hk/platform/universal';
import { LEDGER_ERRORS } from './errors';
import {
  findJournalIssues,
  type JournalDraft,
  type LedgerContext,
} from './journal';
import { planReclass } from './reclass';
import { planRevaluation } from './revaluation';
import {
  TEST_FOREIGN_CURRENCY,
  TEST_FX_IDS,
  TEST_REVALUATION_CLASSES,
  createTestFxChart,
  createTestPeriods,
  testPeriodId,
  testPostingContext,
} from './test-ledger';
import { isZeroBalance, type AccountTotal } from './totals';

/**
 * FAILURE-PATH TESTS FOR THE LEDGER (plan row 3.6). They are written and
 * reviewed before the implementation. Each is marked `it.failing`: Jest
 * reports it as passing only while its body fails, and fails the run if it
 * ever passes by accident. When the implementation lands, `it.failing`
 * becomes `it` and nothing else in a test changes. If a test looks wrong,
 * stop and raise it. Do not edit it to make the code pass.
 *
 * Moving an account's balance to another, and revaluing what is held in
 * foreign money: what is refused, and that what is planned is exact.
 *
 * Every chart, amount, rate and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const XTS = 'XTS';
const XXA = TEST_FOREIGN_CURRENCY;

const context = (overrides: Partial<LedgerContext> = {}): LedgerContext => ({
  ...testPostingContext({ chart: createTestFxChart() }),
  ...overrides,
});

const total = (
  accountId: string,
  debit: string,
  credit: string,
  overrides: Partial<AccountTotal> = {},
): AccountTotal => ({
  accountId,
  branchId: TEST_BRANCH_1,
  currency: XTS,
  debit,
  credit,
  amountTxn: Decimal.from(debit).minus(credit).toString(),
  ...overrides,
});

const codeOf = (result: { ok: boolean; error?: { code: string } }): string =>
  result.ok ? 'ok' : (result.error?.code ?? '');

const detailOf = (
  result: {
    ok: boolean;
    error?: { details?: Readonly<Record<string, unknown>> };
  },
  key: string,
): unknown => (result.ok ? 'ok' : result.error?.details?.[key]);

describe('whether an account holds nothing', () => {
  it.failing.each([
    ['debits ahead of credits', [total(IDS.stock, '100.00', '40.00')]],
    ['credits ahead of debits', [total(IDS.stock, '0', '0.01')]],
    [
      'nothing in the books but something left in the documents’ money',
      [
        total(IDS.stock, '50.00', '50.00', {
          currency: XXA,
          amountTxn: '0.02',
        }),
      ],
    ],
    [
      'nothing in one currency and something in another',
      [
        total(IDS.stock, '50.00', '50.00'),
        total(IDS.stock, '70.00', '0', { currency: XXA, amountTxn: '1' }),
      ],
    ],
    [
      'two currencies whose book amounts cancel out',
      [
        total(IDS.stock, '70.00', '0'),
        total(IDS.stock, '0', '70.00', { currency: XXA, amountTxn: '-1' }),
      ],
    ],
  ])('says no with %s', (_what, totals) => {
    expect(isZeroBalance(totals)).toBe(false);
  });

  it.failing(
    'says yes when every currency is settled, taking branches together',
    () => {
      expect(isZeroBalance([])).toBe(true);
      expect(isZeroBalance([total(IDS.stock, '100.00', '100.00')])).toBe(true);
      // Two branches whose balances cancel: nothing is held overall.
      expect(
        isZeroBalance([
          total(IDS.stock, '100.00', '0'),
          total(IDS.stock, '0', '100.00', { branchId: TEST_BRANCH_2 }),
        ]),
      ).toBe(true);
    },
  );
});

describe('moving an account’s balance to another', () => {
  /** Receivables has just become a parent; `heir` is its first sub-account. */
  const HEIR = id(0x121);
  const afterTakeover = (): Account[] => {
    const chart = createTestFxChart();
    const receivables = chart.find(
      (account) => account.id === IDS.receivables,
    ) as Account;
    return [
      ...chart.map((account) =>
        account.id === IDS.receivables
          ? { ...account, isPostable: false, systemRole: null }
          : account,
      ),
      { ...receivables, id: HEIR, code: '121', parentId: IDS.receivables },
    ];
  };

  const move = (
    totals: AccountTotal[],
    options: {
      to?: string;
      from?: string;
      postingDate?: unknown;
      requestId?: string;
      context?: Partial<LedgerContext>;
    } = {},
  ) =>
    planReclass(
      totals,
      {
        fromAccountId: options.from ?? IDS.receivables,
        toAccountId: options.to ?? HEIR,
        postingDate: options.postingDate ?? '2026-03-20',
        requestId: options.requestId ?? 'takeover-1',
      },
      context({ chart: afterTakeover(), ...options.context }),
    );

  const owed = [total(IDS.receivables, '300.00', '100.00')];

  // Not a failure path: it checks the made-up chart these tests stand on.
  it('the made-up chart after a takeover breaks no rule', () => {
    expect(findChartIssues(afterTakeover())).toEqual([]);
  });

  it.failing.each([
    ['to the same account', { to: IDS.receivables }, 'same_account'],
    ['with no request id', { requestId: ' ' }, 'request_missing'],
    ['on a date that is not one', { postingDate: 'today' }, 'date_invalid'],
    [
      'from an account that is not in the chart',
      { from: id(0xdead) },
      'account_missing',
    ],
  ])('is refused %s', (_what, options, reason) => {
    const result = move('from' in options ? [] : owed, options);
    expect(codeOf(result)).toBe(LEDGER_ERRORS.RECLASS_INVALID);
    expect(detailOf(result, 'reason')).toBe(reason);
  });

  it.failing(
    'is refused when given another account’s totals: it moves what the account holds, nothing else',
    () => {
      const result = move([...owed, total(IDS.stock, '50.00', '0')]);
      expect(codeOf(result)).toBe(LEDGER_ERRORS.RECLASS_INVALID);
      expect(detailOf(result, 'reason')).toBe('totals_of_another_account');
    },
  );

  it.failing.each([
    ['is not in the chart', id(0xdead), 'account_not_found'],
    ['is archived', IDS.oldCosts, 'account_archived'],
    ['has sub-accounts of its own', IDS.expenses, 'account_not_postable'],
  ])('is refused when the account it moves to %s', (_what, to, kind) => {
    const result = move(owed, { to });
    expect(codeOf(result)).toBe(LEDGER_ERRORS.JOURNAL_INVALID);
    expect(detailOf(result, 'kind')).toBe(kind);
  });

  it.failing(
    'is refused when a branch whose balance moves may not use the account it moves to',
    () => {
      // Rent is for branch 1 only; part of the balance is branch 2's.
      const result = move(
        [
          total(IDS.receivables, '100.00', '0'),
          total(IDS.receivables, '50.00', '0', { branchId: TEST_BRANCH_2 }),
        ],
        { to: IDS.rent },
      );
      expect(codeOf(result)).toBe(LEDGER_ERRORS.JOURNAL_INVALID);
      expect(detailOf(result, 'kind')).toBe('branch_not_allowed');
    },
  );

  it.failing(
    'is refused when the account it moves to is kept in another currency than part of the balance',
    () => {
      const result = move(
        [
          total(IDS.receivables, '6500.00', '0', {
            currency: XXA,
            amountTxn: '10',
          }),
        ],
        { to: IDS.bank },
      );
      expect(codeOf(result)).toBe(LEDGER_ERRORS.JOURNAL_INVALID);
      expect(detailOf(result, 'kind')).toBe('currency_mismatch');
    },
  );

  it.failing.each([
    [
      'a closed period',
      {
        context: {
          periods: createTestPeriods({ 1: 'CLOSED', 2: 'CLOSED', 3: 'CLOSED' }),
        },
      },
      LEDGER_ERRORS.PERIOD_CLOSED,
    ],
    [
      'a period being closed',
      { context: { periods: createTestPeriods({ 3: 'SOFT_CLOSED' }) } },
      LEDGER_ERRORS.PERIOD_SOFT_CLOSED,
    ],
    [
      'a locked date',
      { context: { lockDate: '2026-03-20' } },
      LEDGER_ERRORS.DATE_LOCKED,
    ],
    [
      'a date with no period',
      { postingDate: '2027-01-05' },
      LEDGER_ERRORS.PERIOD_NOT_FOUND,
    ],
  ])('is refused when dated in %s', (_what, options, code) => {
    expect(codeOf(move(owed, options))).toBe(code);
  });

  it.failing('gives no journal for an account that holds nothing', () => {
    for (const totals of [[], [total(IDS.receivables, '100.00', '100.00')]]) {
      const result = move(totals);
      expect(result.ok && result.value).toEqual([]);
    }
  });

  it.failing(
    'moves a debit balance by a credit on the account it leaves and a debit where it arrives',
    () => {
      const result = move(owed);
      if (!result.ok) throw result.error;
      expect(result.value).toEqual([
        {
          journalType: 'GENERAL',
          postingDate: '2026-03-20',
          documentDate: '2026-03-20',
          periodId: testPeriodId(3),
          source: {
            product: 'core',
            documentType: 'account.reclass',
            documentId: HEIR,
            eventId: 'takeover-1:XTS',
          },
          currency: XTS,
          exchangeRate: '1',
          lines: [
            {
              accountId: IDS.receivables,
              debit: '0',
              credit: '200.00',
              amountTxn: '-200',
              branchId: TEST_BRANCH_1,
            },
            {
              accountId: HEIR,
              debit: '200.00',
              credit: '0',
              amountTxn: '200',
              branchId: TEST_BRANCH_1,
            },
          ],
        },
      ]);
    },
  );

  it.failing(
    'posts to the account it empties though that account is now a parent, and to no other parent',
    () => {
      const result = move(owed);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // Checked as any journal, the line on the emptied parent is the one
      // thing at fault: the exception is the reclass's, and its alone.
      expect(
        findJournalIssues(
          result.value[0] as JournalDraft,
          context({ chart: afterTakeover() }),
        ),
      ).toEqual([{ kind: 'account_not_postable', line: 1 }]);
    },
  );

  it.failing('moves a credit balance the other way round', () => {
    const result = move([total(IDS.receivables, '10.00', '75.50')]);
    if (!result.ok) throw result.error;
    expect(
      result.value[0]?.lines.map((line) => [
        line.accountId,
        line.debit,
        line.credit,
        line.amountTxn,
      ]),
    ).toEqual([
      [IDS.receivables, '65.50', '0', '65.5'],
      [HEIR, '0', '65.50', '-65.5'],
    ]);
  });

  it.failing(
    'keeps each branch’s balance with its branch, and leaves out a branch that holds nothing',
    () => {
      const result = move([
        total(IDS.receivables, '0', '40.00', { branchId: TEST_BRANCH_2 }),
        total(IDS.receivables, '100.00', '0'),
        total(IDS.receivables, '7.00', '7.00', { branchId: id(0xbb03) }),
      ]);
      if (!result.ok) throw result.error;
      expect(result.value).toHaveLength(1);
      expect(
        result.value[0]?.lines.map((line) => [
          line.branchId,
          line.accountId,
          line.debit,
          line.credit,
        ]),
      ).toEqual([
        [TEST_BRANCH_1, IDS.receivables, '0', '100.00'],
        [TEST_BRANCH_1, HEIR, '100.00', '0'],
        [TEST_BRANCH_2, IDS.receivables, '40.00', '0'],
        [TEST_BRANCH_2, HEIR, '0', '40.00'],
      ]);
    },
  );

  it.failing(
    'moves each currency in a journal of its own, with the amount in that currency',
    () => {
      const result = move([
        total(IDS.receivables, '6559.57', '0', {
          currency: XXA,
          amountTxn: '10',
        }),
        total(IDS.receivables, '200.00', '0'),
      ]);
      if (!result.ok) throw result.error;
      expect(
        result.value.map((journal) => [
          journal.currency,
          journal.exchangeRate,
          journal.source.eventId,
          journal.lines.map((line) => [
            line.debit,
            line.credit,
            line.amountTxn,
          ]),
        ]),
      ).toEqual([
        [
          XTS,
          '1',
          'takeover-1:XTS',
          [
            ['0', '200.00', '-200'],
            ['200.00', '0', '200'],
          ],
        ],
        [
          XXA,
          // What the balance was carried at: 6559.57 for 10.
          '655.957',
          'takeover-1:XXA',
          [
            ['0', '6559.57', '-10'],
            ['6559.57', '0', '10'],
          ],
        ],
      ]);
    },
  );

  it.failing(
    'moves the book amount alone when the documents’ amount points the other way',
    () => {
      const result = move([
        total(IDS.receivables, '30.00', '0', {
          currency: XXA,
          amountTxn: '-0.5',
        }),
      ]);
      if (!result.ok) throw result.error;
      expect(
        result.value[0]?.lines.map((line) => [
          line.debit,
          line.credit,
          line.amountTxn,
        ]),
      ).toEqual([
        ['0', '30.00', '0'],
        ['30.00', '0', '0'],
      ]);
    },
  );
});

describe('revaluing what is held in foreign money', () => {
  /** 10 owed by customers, booked at 650; 4 in the foreign bank, booked at 650. */
  const held = (): AccountTotal[] => [
    total(IDS.receivables, '6500.00', '0', { currency: XXA, amountTxn: '10' }),
    total(TEST_FX_IDS.foreignBank, '2600.00', '0', {
      currency: XXA,
      amountTxn: '4',
    }),
  ];

  const revalue = (
    totals: AccountTotal[] = held(),
    options: {
      asOf?: unknown;
      rates?: unknown;
      requestId?: string;
      context?: Partial<LedgerContext>;
    } = {},
  ) =>
    planRevaluation(
      totals,
      {
        asOf: options.asOf ?? '2026-03-31',
        rates: options.rates ?? { [XXA]: '660' },
        requestId: options.requestId ?? 'reval-march',
        classes: TEST_REVALUATION_CLASSES,
      },
      context(options.context),
    );

  it.failing.each([
    ['no request id', { requestId: '' }, 'request_missing'],
    ['a date that is not one', { asOf: 'month end' }, 'date_invalid'],
    [
      'a date that is not the last day of a period',
      { asOf: '2026-03-30' },
      'not_period_end',
    ],
    ['rates that are not a table', { rates: '660' }, 'rates_invalid'],
    ['rates given as a list', { rates: ['660'] }, 'rates_invalid'],
    ['a rate of zero', { rates: { [XXA]: '0' } }, 'rates_invalid'],
    ['a negative rate', { rates: { [XXA]: '-660' } }, 'rates_invalid'],
    [
      'a rate that is not a number',
      { rates: { [XXA]: 'par' } },
      'rates_invalid',
    ],
    [
      'a rate given as a JavaScript number',
      { rates: { [XXA]: 660 } },
      'rates_invalid',
    ],
    [
      'a rate for something that is not a currency',
      { rates: { [XXA]: '660', euros: '1' } },
      'rates_invalid',
    ],
    [
      'a rate for the books’ own currency',
      { rates: { [XXA]: '660', [XTS]: '2' } },
      'rates_invalid',
    ],
    ['no rate for a currency that is held', { rates: {} }, 'rate_missing'],
  ])('is refused with %s', (_what, options, reason) => {
    const result = revalue(held(), options);
    expect(codeOf(result)).toBe(LEDGER_ERRORS.REVALUATION_INVALID);
    expect(detailOf(result, 'reason')).toBe(reason);
  });

  it.failing('names the currency whose rate is missing', () => {
    expect(detailOf(revalue(held(), { rates: {} }), 'subject')).toBe(XXA);
  });

  it.failing.each([
    [
      'a closed period',
      {
        context: {
          periods: createTestPeriods({ 1: 'CLOSED', 2: 'CLOSED', 3: 'CLOSED' }),
        },
      },
      LEDGER_ERRORS.PERIOD_CLOSED,
    ],
    [
      'a period being closed',
      { context: { periods: createTestPeriods({ 3: 'SOFT_CLOSED' }) } },
      LEDGER_ERRORS.PERIOD_SOFT_CLOSED,
    ],
    [
      'a locked date',
      { context: { lockDate: '2026-03-31' } },
      LEDGER_ERRORS.DATE_LOCKED,
    ],
    [
      'a date with no period',
      { asOf: '2027-01-31' },
      LEDGER_ERRORS.PERIOD_NOT_FOUND,
    ],
  ])('is refused when dated in %s', (_what, options, code) => {
    expect(codeOf(revalue(held(), options))).toBe(code);
  });

  it.failing(
    'is refused when a difference must be posted and no account holds its gain or loss role',
    () => {
      const without = (accountId: string) =>
        createTestFxChart().filter((account) => account.id !== accountId);
      const gain = revalue(held(), {
        context: { chart: without(TEST_FX_IDS.gainTrade) },
      });
      expect(codeOf(gain)).toBe(LEDGER_ERRORS.REVALUATION_INVALID);
      expect([detailOf(gain, 'reason'), detailOf(gain, 'subject')]).toEqual([
        'role_unheld',
        'fx.gain.trade',
      ]);
      // A fall in the rate needs the loss accounts instead.
      const loss = revalue(held(), {
        rates: { [XXA]: '640' },
        context: { chart: without(TEST_FX_IDS.lossFinancial) },
      });
      expect(detailOf(loss, 'subject')).toBe('fx.loss.financial');
      // With no difference to post, the missing account is not missed.
      expect(
        revalue(held(), {
          rates: { [XXA]: '650' },
          context: { chart: without(TEST_FX_IDS.gainTrade) },
        }),
      ).toEqual({ ok: true, value: [] });
    },
  );

  it.failing(
    'never revalues an account that is not money or an amount owed, nor asks a rate for it',
    () => {
      // Sales and stock hold foreign documents too: they stay as booked.
      const result = revalue(
        [
          total(IDS.sales, '0', '6500.00', { currency: XXA, amountTxn: '-10' }),
          total(IDS.stock, '1300.00', '0', { currency: XXA, amountTxn: '2' }),
        ],
        { rates: {} },
      );
      expect(result).toEqual({ ok: true, value: [] });
    },
  );

  it.failing('never revalues what is held in the books’ own currency', () => {
    expect(
      revalue([total(IDS.receivables, '500.00', '0')], { rates: {} }),
    ).toEqual({ ok: true, value: [] });
  });

  it.failing(
    'books a rise in the rate as a debit on what is owned and a gain, by class',
    () => {
      const result = revalue();
      if (!result.ok) throw result.error;
      expect(result.value).toEqual([
        {
          journalType: 'FX',
          postingDate: '2026-03-31',
          documentDate: '2026-03-31',
          periodId: testPeriodId(3),
          source: {
            product: 'core',
            documentType: 'fx.revaluation',
            documentId: '2026-03-31',
            eventId: `reval-march:${XXA}`,
          },
          currency: XXA,
          exchangeRate: '660',
          lines: [
            // 10 at 660 is 6600, booked 6500.
            {
              accountId: IDS.receivables,
              debit: '100.00',
              credit: '0',
              amountTxn: '0',
              branchId: TEST_BRANCH_1,
            },
            // 4 at 660 is 2640, booked 2600.
            {
              accountId: TEST_FX_IDS.foreignBank,
              debit: '40.00',
              credit: '0',
              amountTxn: '0',
              branchId: TEST_BRANCH_1,
            },
            {
              accountId: TEST_FX_IDS.gainFinancial,
              debit: '0',
              credit: '40.00',
              amountTxn: '0',
              branchId: TEST_BRANCH_1,
            },
            {
              accountId: TEST_FX_IDS.gainTrade,
              debit: '0',
              credit: '100.00',
              amountTxn: '0',
              branchId: TEST_BRANCH_1,
            },
          ],
        },
      ]);
      expect(
        findJournalIssues(result.value[0] as JournalDraft, context()),
      ).toEqual([]);
    },
  );

  it.failing(
    'books a rise in the rate on what is owed as a credit and a loss',
    () => {
      // 10 owed to suppliers, booked 6500: at 660 it is 6600 to pay.
      const result = revalue([
        total(TEST_FX_IDS.payables, '0', '6500.00', {
          currency: XXA,
          amountTxn: '-10',
        }),
      ]);
      if (!result.ok) throw result.error;
      expect(
        result.value[0]?.lines.map((line) => [
          line.accountId,
          line.debit,
          line.credit,
        ]),
      ).toEqual([
        [TEST_FX_IDS.payables, '0', '100.00'],
        [TEST_FX_IDS.lossTrade, '100.00', '0'],
      ]);
    },
  );

  it.failing(
    'does not net a gain against a loss: each goes to its own account',
    () => {
      const result = revalue([
        total(IDS.receivables, '6500.00', '0', {
          currency: XXA,
          amountTxn: '10',
        }),
        total(TEST_FX_IDS.payables, '0', '6500.00', {
          currency: XXA,
          amountTxn: '-10',
        }),
      ]);
      if (!result.ok) throw result.error;
      expect(
        result.value[0]?.lines.map((line) => [
          line.accountId,
          line.debit,
          line.credit,
        ]),
      ).toEqual([
        [TEST_FX_IDS.payables, '0', '100.00'],
        [IDS.receivables, '100.00', '0'],
        [TEST_FX_IDS.gainTrade, '0', '100.00'],
        [TEST_FX_IDS.lossTrade, '100.00', '0'],
      ]);
    },
  );

  it.failing('keeps each branch’s gain or loss with its branch', () => {
    const result = revalue([
      total(IDS.receivables, '6500.00', '0', {
        currency: XXA,
        amountTxn: '10',
      }),
      total(IDS.receivables, '1300.00', '0', {
        currency: XXA,
        amountTxn: '2',
        branchId: TEST_BRANCH_2,
      }),
    ]);
    if (!result.ok) throw result.error;
    expect(
      result.value[0]?.lines.map((line) => [
        line.branchId,
        line.accountId,
        line.debit,
        line.credit,
      ]),
    ).toEqual([
      [TEST_BRANCH_1, IDS.receivables, '100.00', '0'],
      [TEST_BRANCH_2, IDS.receivables, '20.00', '0'],
      [TEST_BRANCH_1, TEST_FX_IDS.gainTrade, '0', '100.00'],
      [TEST_BRANCH_2, TEST_FX_IDS.gainTrade, '0', '20.00'],
    ]);
  });

  it.failing('changes nothing the second time at the same rate', () => {
    // After the first revaluation the books show 6600 and 2640.
    const after = [
      total(IDS.receivables, '6600.00', '0', {
        currency: XXA,
        amountTxn: '10',
      }),
      total(TEST_FX_IDS.foreignBank, '2640.00', '0', {
        currency: XXA,
        amountTxn: '4',
      }),
    ];
    expect(revalue(after)).toEqual({ ok: true, value: [] });
  });

  it.failing(
    'clears what the books still show for foreign money that is all gone',
    () => {
      // Nothing is held any more, and 5.00 is left in the books: a loss.
      const result = revalue([
        total(TEST_FX_IDS.foreignBank, '2605.00', '2600.00', {
          currency: XXA,
          amountTxn: '0',
        }),
      ]);
      if (!result.ok) throw result.error;
      expect(
        result.value[0]?.lines.map((line) => [
          line.accountId,
          line.debit,
          line.credit,
        ]),
      ).toEqual([
        [TEST_FX_IDS.foreignBank, '0', '5.00'],
        [TEST_FX_IDS.lossFinancial, '5.00', '0'],
      ]);
    },
  );

  it.failing(
    'rounds the revalued amount to the smallest unit, a half to the even one',
    () => {
      // 0.5 at 1.01 is 0.505: to the even unit, 0.50. Booked 0.48.
      const result = revalue(
        [
          total(IDS.receivables, '0.48', '0', {
            currency: XXA,
            amountTxn: '0.5',
          }),
        ],
        { rates: { [XXA]: '1.01' } },
      );
      if (!result.ok) throw result.error;
      expect(result.value[0]?.lines[0]).toMatchObject({
        debit: '0.02',
        credit: '0',
      });
    },
  );

  it.failing('revalues each currency in a journal of its own', () => {
    const result = revalue(
      [
        ...held(),
        total(IDS.receivables, '100.00', '0', {
          currency: 'XXB',
          amountTxn: '50',
        }),
      ],
      { rates: { [XXA]: '660', XXB: '3' } },
    );
    if (!result.ok) throw result.error;
    expect(
      result.value.map((journal) => [
        journal.currency,
        journal.exchangeRate,
        journal.source.eventId,
        journal.lines.length,
      ]),
    ).toEqual([
      [XXA, '660', `reval-march:${XXA}`, 4],
      ['XXB', '3', 'reval-march:XXB', 2],
    ]);
  });
});
