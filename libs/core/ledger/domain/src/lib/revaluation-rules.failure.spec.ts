import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
} from '@hk/core/accounts/domain';
import { Decimal } from '@hk/platform/universal';
import { LEDGER_ERRORS } from './errors';
import {
  findJournalIssues,
  type JournalDraft,
  type JournalLine,
  type LedgerContext,
} from './journal';
import {
  planRevaluationWithReversals,
  type RevaluationClasses,
} from './revaluation';
import {
  TEST_CONTACT_IDS,
  TEST_CONVERSION_CLASSES,
  TEST_CONVERSION_IDS as CD,
  TEST_FOREIGN_CURRENCY,
  TEST_FX_IDS as FX,
  TEST_PROFIT_CLASSES,
  createTestConversionChart,
  createTestPeriods,
  testPeriodId,
  testPostingContext,
} from './test-ledger';
import type { AccountTotal } from './totals';

/**
 * ⚑ FAILURE-PATH TESTS FOR ADR 0118: revaluing foreign money by the
 * country's rules, and reversing what is owed the next day. Written and
 * merged before the implementation, marked `it.failing`. The implementation
 * PR turns each into `it` and changes nothing else in a test. If a test
 * looks wrong, stop and raise it. Do not edit it to make the code pass.
 *
 * - SYSCOHADA (AUDCIF Art. 54): a difference on a receivable or a payable
 *   goes to a conversion difference, never to the result; a probable loss
 *   takes a provision of the same amount.
 * - Cash (Art. 58), and everything under IFRS (IAS 21): to the result.
 * - What is owed is reversed the next day; money never is.
 *
 * Every chart, amount, rate and id here is invented.
 */

const XXA = TEST_FOREIGN_CURRENCY;

const context = (overrides: Partial<LedgerContext> = {}): LedgerContext => ({
  ...testPostingContext({ chart: createTestConversionChart() }),
  ...overrides,
});

const PARTY_OF: Readonly<Record<string, string>> = {
  [IDS.receivables]: TEST_CONTACT_IDS.customer,
  [FX.payables]: TEST_CONTACT_IDS.supplier,
};

/** What an account holds in XXA, booked at 650. */
const held = (
  accountId: string,
  amountTxn: string,
  overrides: Partial<AccountTotal> = {},
): AccountTotal => {
  const booked = Decimal.from(amountTxn).times('650');
  return {
    accountId,
    branchId: TEST_BRANCH_1,
    currency: XXA,
    ...(PARTY_OF[accountId] === undefined
      ? {}
      : { contactId: PARTY_OF[accountId] }),
    debit: booked.isPositive() ? booked.toFixed(2) : '0',
    credit: booked.isPositive() ? '0' : booked.abs().toFixed(2),
    amountTxn,
    ...overrides,
  };
};

/** 10 owed by a customer, 10 owed to a supplier, 4 in the bank, 20 borrowed. */
const RECEIVABLE = () => held(IDS.receivables, '10');
const PAYABLE = () => held(FX.payables, '-10');
const BANK = () => held(FX.foreignBank, '4');
const LOAN = () => held(CD.loan, '-20');

const plan = (
  totals: AccountTotal[],
  options: {
    asOf?: string;
    rates?: unknown;
    classes?: RevaluationClasses;
    context?: Partial<LedgerContext>;
  } = {},
) =>
  planRevaluationWithReversals(
    totals,
    {
      asOf: options.asOf ?? '2026-03-31',
      rates: options.rates ?? { [XXA]: '640' },
      requestId: 'reval-march',
      classes: options.classes ?? TEST_CONVERSION_CLASSES,
    },
    context(options.context),
  );

/** A journal's lines, in an order that does not matter to the tests. */
const linesOf = (journal: JournalDraft | undefined): string[] =>
  (journal?.lines ?? [])
    .map((line: JournalLine) =>
      [
        line.accountId,
        line.debit,
        line.credit,
        line.amountTxn,
        line.branchId,
        line.contactId ?? '-',
      ].join(' '),
    )
    .sort();

const line = (
  accountId: string,
  debit: string,
  credit: string,
  options: { branchId?: string; contactId?: string } = {},
): string =>
  [
    accountId,
    debit,
    credit,
    '0',
    options.branchId ?? TEST_BRANCH_1,
    options.contactId ?? '-',
  ].join(' ');

const customer = { contactId: TEST_CONTACT_IDS.customer };
const supplier = { contactId: TEST_CONTACT_IDS.supplier };

const planned = (result: ReturnType<typeof plan>) => {
  if (!result.ok) throw result.error;
  return result.value;
};

const codeOf = (result: { ok: boolean; error?: { code: string } }): string =>
  result.ok ? 'ok' : (result.error?.code ?? '');

const detailOf = (
  result: {
    ok: boolean;
    error?: { details?: Readonly<Record<string, unknown>> };
  },
  key: string,
): unknown => (result.ok ? 'ok' : result.error?.details?.[key]);

describe('revaluing by SYSCOHADA: what is owed goes to a conversion difference', () => {
  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'books a fall in a receivable as a conversion difference, with a provision of the same amount',
    () => {
      // 10 at 640 is 6400, booked 6500: a probable loss of 100.
      const { journals } = planned(plan([RECEIVABLE()]));
      expect(journals).toHaveLength(1);
      expect(linesOf(journals[0])).toEqual(
        [
          line(IDS.receivables, '0', '100.00', customer),
          line(CD.lossReceivables, '100.00', '0'),
          line(CD.provisionCharge, '100.00', '0'),
          line(CD.provision, '0', '100.00'),
        ].sort(),
      );
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing('keeps a rise in a receivable out of the result entirely', () => {
    const { journals } = planned(
      plan([RECEIVABLE()], { rates: { [XXA]: '660' } }),
    );
    expect(linesOf(journals[0])).toEqual(
      [
        line(IDS.receivables, '100.00', '0', customer),
        line(CD.gainReceivables, '0', '100.00'),
      ].sort(),
    );
  });

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'books a rise in a payable as a conversion difference, with a provision',
    () => {
      // 10 owed at 660 is 6600, booked 6500: a probable loss of 100.
      const { journals } = planned(
        plan([PAYABLE()], { rates: { [XXA]: '660' } }),
      );
      expect(linesOf(journals[0])).toEqual(
        [
          line(FX.payables, '0', '100.00', supplier),
          line(CD.lossPayables, '100.00', '0'),
          line(CD.provisionCharge, '100.00', '0'),
          line(CD.provision, '0', '100.00'),
        ].sort(),
      );
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing('keeps a fall in a payable out of the result entirely', () => {
    const { journals } = planned(plan([PAYABLE()]));
    expect(linesOf(journals[0])).toEqual(
      [
        line(FX.payables, '100.00', '0', supplier),
        line(CD.gainPayables, '0', '100.00'),
      ].sort(),
    );
  });

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'never posts a difference on what is owed to an exchange gain or loss account',
    () => {
      for (const rate of ['640', '660']) {
        const { journals } = planned(
          plan([RECEIVABLE(), PAYABLE()], { rates: { [XXA]: rate } }),
        );
        const accounts = journals.flatMap((journal) =>
          journal.lines.map((entry) => entry.accountId),
        );
        for (const fxAccount of [
          FX.gainTrade,
          FX.lossTrade,
          FX.gainFinancial,
          FX.lossFinancial,
        ]) {
          expect(accounts).not.toContain(fxAccount);
        }
      }
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'does not net a gain against a loss, nor a provision against a gain',
    () => {
      // At 660 the receivable gains 100 and the payable loses 100.
      const { journals } = planned(
        plan([RECEIVABLE(), PAYABLE()], { rates: { [XXA]: '660' } }),
      );
      expect(linesOf(journals[0])).toEqual(
        [
          line(IDS.receivables, '100.00', '0', customer),
          line(CD.gainReceivables, '0', '100.00'),
          line(FX.payables, '0', '100.00', supplier),
          line(CD.lossPayables, '100.00', '0'),
          line(CD.provisionCharge, '100.00', '0'),
          line(CD.provision, '0', '100.00'),
        ].sort(),
      );
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'takes a difference on cash straight to the result, as before',
    () => {
      // 4 at 640 is 2560, booked 2600: a loss of 40, realised.
      const { journals } = planned(plan([BANK()]));
      expect(linesOf(journals[0])).toEqual(
        [
          line(FX.foreignBank, '0', '40.00'),
          line(FX.lossFinancial, '40.00', '0'),
        ].sort(),
      );
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing('keeps each branch’s provision with its branch', () => {
    const { journals } = planned(
      plan([
        RECEIVABLE(),
        held(IDS.receivables, '2', { branchId: TEST_BRANCH_2 }),
      ]),
    );
    expect(linesOf(journals[0])).toEqual(
      [
        line(IDS.receivables, '0', '100.00', customer),
        line(CD.lossReceivables, '100.00', '0'),
        line(CD.provisionCharge, '100.00', '0'),
        line(CD.provision, '0', '100.00'),
        line(IDS.receivables, '0', '20.00', {
          ...customer,
          branchId: TEST_BRANCH_2,
        }),
        line(CD.lossReceivables, '20.00', '0', { branchId: TEST_BRANCH_2 }),
        line(CD.provisionCharge, '20.00', '0', { branchId: TEST_BRANCH_2 }),
        line(CD.provision, '0', '20.00', { branchId: TEST_BRANCH_2 }),
      ].sort(),
    );
  });

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing.each([
    ['fx.unrealised.loss.receivables', CD.lossReceivables, '640'],
    ['fx.loss.provision', CD.provision, '640'],
    ['fx.loss.provision.charge', CD.provisionCharge, '640'],
    ['fx.unrealised.gain.receivables', CD.gainReceivables, '660'],
  ])(
    'is refused, whole, when no account holds %s and it is needed',
    (role, accountId, rate) => {
      const result = plan([RECEIVABLE()], {
        rates: { [XXA]: rate },
        context: {
          chart: createTestConversionChart().filter(
            (account) => account.id !== accountId,
          ),
        },
      });
      expect(codeOf(result)).toBe(LEDGER_ERRORS.REVALUATION_INVALID);
      expect([detailOf(result, 'reason'), detailOf(result, 'subject')]).toEqual(
        ['role_unheld', role],
      );
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'does not miss the provision accounts when there is no loss to provide for',
    () => {
      const chart = createTestConversionChart().filter(
        (account) =>
          account.id !== CD.provision && account.id !== CD.provisionCharge,
      );
      expect(
        plan([RECEIVABLE()], { rates: { [XXA]: '660' }, context: { chart } })
          .ok,
      ).toBe(true);
    },
  );
});

describe('what is owed is reversed the next day; money never is', () => {
  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'reverses what is owed line for line, dated the next day, and never the cash',
    () => {
      const { journals, reversals } = planned(plan([RECEIVABLE(), BANK()]));
      expect(journals).toHaveLength(1);
      expect(linesOf(journals[0])).toEqual(
        [
          line(IDS.receivables, '0', '100.00', customer),
          line(CD.lossReceivables, '100.00', '0'),
          line(CD.provisionCharge, '100.00', '0'),
          line(CD.provision, '0', '100.00'),
          line(FX.foreignBank, '0', '40.00'),
          line(FX.lossFinancial, '40.00', '0'),
        ].sort(),
      );
      expect(reversals).toHaveLength(1);
      expect({ ...reversals[0], lines: [] }).toEqual({
        journalType: 'FX',
        postingDate: '2026-04-01',
        documentDate: '2026-04-01',
        periodId: testPeriodId(4),
        source: {
          product: 'core',
          documentType: 'fx.revaluation.reversal',
          documentId: '2026-03-31',
          eventId: `reval-march:${XXA}:reversal`,
        },
        currency: XXA,
        exchangeRate: '640',
        lines: [],
      });
      expect(linesOf(reversals[0])).toEqual(
        [
          line(IDS.receivables, '100.00', '0', customer),
          line(CD.lossReceivables, '0', '100.00'),
          line(CD.provisionCharge, '0', '100.00'),
          line(CD.provision, '100.00', '0'),
        ].sort(),
      );
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'plans no reversal for a currency in which only money is held',
    () => {
      expect(planned(plan([BANK()])).reversals).toEqual([]);
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'reverses each currency’s journal in a reversal of its own',
    () => {
      const { reversals } = planned(
        plan(
          [
            RECEIVABLE(),
            held(IDS.receivables, '50', { currency: 'XXB', debit: '100.00' }),
          ],
          {
            rates: { [XXA]: '640', XXB: '3' },
          },
        ),
      );
      expect(
        reversals.map((reversal) => [
          reversal.currency,
          reversal.exchangeRate,
          reversal.source.eventId,
        ]),
      ).toEqual([
        [XXA, '640', `reval-march:${XXA}:reversal`],
        ['XXB', '3', 'reval-march:XXB:reversal'],
      ]);
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'plans journals and reversals that each pass the journal checks',
    () => {
      const { journals, reversals } = planned(
        plan([RECEIVABLE(), PAYABLE(), BANK()], { rates: { [XXA]: '660' } }),
      );
      for (const journal of [...journals, ...reversals]) {
        expect(findJournalIssues(journal, context())).toEqual([]);
      }
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing('plans nothing the second time at the same rate', () => {
    // Through the period end the books already show 6400.
    expect(
      planned(
        plan([
          held(IDS.receivables, '10', { debit: '6500.00', credit: '100.00' }),
        ]),
      ),
    ).toEqual({ journals: [], reversals: [], notRevalued: [] });
  });

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing.each([
    ['closed', 'CLOSED' as const, LEDGER_ERRORS.PERIOD_CLOSED],
    ['being closed', 'SOFT_CLOSED' as const, LEDGER_ERRORS.PERIOD_SOFT_CLOSED],
  ])(
    'is refused, whole, when the next day is in a period %s and something owed must be reversed',
    (_what, status, code) => {
      const periods = createTestPeriods({ 4: status });
      expect(
        codeOf(plan([RECEIVABLE(), BANK()], { context: { periods } })),
      ).toBe(code);
      // With only money held there is nothing to reverse: the next day does not matter.
      expect(plan([BANK()], { context: { periods } }).ok).toBe(true);
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'is refused when no period holds the next day and something owed must be reversed',
    () => {
      // The made-up books have 2026 only: the application opens the next year first.
      expect(codeOf(plan([RECEIVABLE()], { asOf: '2026-12-31' }))).toBe(
        LEDGER_ERRORS.PERIOD_NOT_FOUND,
      );
      expect(plan([BANK()], { asOf: '2026-12-31' }).ok).toBe(true);
    },
  );
});

describe('what the pack leaves out is listed, never passed over', () => {
  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'does not revalue a loan the pack leaves out, and lists it with its reason',
    () => {
      const { journals, notRevalued } = planned(plan([RECEIVABLE(), LOAN()]));
      const accounts = journals.flatMap((journal) =>
        journal.lines.map((entry) => entry.accountId),
      );
      expect(accounts).not.toContain(CD.loan);
      expect(notRevalued).toEqual([
        { accountId: CD.loan, currency: XXA, reason: 'spread_over_term' },
      ]);
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing('asks no rate for what is only left out', () => {
    expect(planned(plan([LOAN()], { rates: {} }))).toEqual({
      journals: [],
      reversals: [],
      notRevalued: [
        { accountId: CD.loan, currency: XXA, reason: 'spread_over_term' },
      ],
    });
  });

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing('still refuses a missing rate for what is revalued', () => {
    const result = plan([RECEIVABLE()], { rates: {} });
    expect(codeOf(result)).toBe(LEDGER_ERRORS.REVALUATION_INVALID);
    expect(detailOf(result, 'reason')).toBe('rate_missing');
  });
});

describe('revaluing by IFRS: every difference to the result, what is owed reversed', () => {
  const ifrs = { classes: TEST_PROFIT_CLASSES };

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'takes a rise in a receivable to the gain, and reverses it the next day',
    () => {
      const { journals, reversals } = planned(
        plan([RECEIVABLE()], { ...ifrs, rates: { [XXA]: '660' } }),
      );
      expect(linesOf(journals[0])).toEqual(
        [
          line(IDS.receivables, '100.00', '0', customer),
          line(FX.gainTrade, '0', '100.00'),
        ].sort(),
      );
      expect(linesOf(reversals[0])).toEqual(
        [
          line(IDS.receivables, '0', '100.00', customer),
          line(FX.gainTrade, '100.00', '0'),
        ].sort(),
      );
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing('revalues a loan as financial, and reverses it', () => {
    // 20 owed at 660 is 13200, booked 13000: a loss of 200.
    const { journals, reversals, notRevalued } = planned(
      plan([LOAN()], { ...ifrs, rates: { [XXA]: '660' } }),
    );
    expect(notRevalued).toEqual([]);
    expect(linesOf(journals[0])).toEqual(
      [
        line(CD.loan, '0', '200.00'),
        line(FX.lossFinancial, '200.00', '0'),
      ].sort(),
    );
    expect(linesOf(reversals[0])).toEqual(
      [
        line(CD.loan, '200.00', '0'),
        line(FX.lossFinancial, '0', '200.00'),
      ].sort(),
    );
  });

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'keeps a loan’s gain apart from the cash’s, so only the loan’s is reversed',
    () => {
      // An overdraft of 4 and a loan of 20, both falling at 640: two gains
      // on the same account, on two lines.
      const overdraft = held(FX.foreignBank, '-4');
      const { journals, reversals } = planned(plan([overdraft, LOAN()], ifrs));
      expect(linesOf(journals[0])).toEqual(
        [
          line(FX.foreignBank, '40.00', '0'),
          line(CD.loan, '200.00', '0'),
          line(FX.gainFinancial, '0', '40.00'),
          line(FX.gainFinancial, '0', '200.00'),
        ].sort(),
      );
      expect(linesOf(reversals[0])).toEqual(
        [
          line(CD.loan, '0', '200.00'),
          line(FX.gainFinancial, '200.00', '0'),
        ].sort(),
      );
    },
  );
});
