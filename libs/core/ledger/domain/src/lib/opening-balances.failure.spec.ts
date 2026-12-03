import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
  testAccount,
  type Account,
} from '@hk/core/accounts/domain';
import { isDomainError, localizedText } from '@hk/platform/universal';
import { LEDGER_ERRORS } from './errors';
import { findJournalIssues } from './journal';
import {
  OPENING_RULES,
  openingBalancesEventId,
  openingReversalEventId,
  planOpeningBalances,
  type OpeningBalanceLine,
  type OpeningBalancesInput,
} from './opening-balances';
import {
  TEST_CONTACT_IDS,
  TEST_FUNCTIONAL_CURRENCY,
  createTestLedgerChart,
  createTestPeriods,
  testPeriodId,
  testPostingContext,
} from './test-ledger';

/**
 * ⚑ FAILURE-PATH TESTS FOR A BUSINESS'S OPENING BALANCES (ADR 0035, ADR
 * 0058). Written, reviewed and merged before the implementation, marked
 * `it.failing`. When the implementation lands, `it.failing` becomes `it`
 * and nothing else in a test changes. If a test looks wrong, stop and raise
 * it. Do not edit it to make the code pass.
 *
 * Every name, amount and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const CUSTOMER = TEST_CONTACT_IDS.customer;
const OTHER_CUSTOMER = id(0xc099);
const CAPITAL = id(0x32);
const RESULT = id(0x33);

const chart = (): Account[] => [
  ...createTestLedgerChart(),
  testAccount({
    id: CAPITAL,
    code: '32',
    name: localizedText('Owner’s capital', 'Compte de l’exploitant'),
    type: 'EQUITY',
    parentId: IDS.equity,
  }),
  testAccount({
    id: RESULT,
    code: '33',
    name: localizedText('Result of the year', 'Résultat de l’exercice'),
    type: 'EQUITY',
    parentId: IDS.equity,
    systemRole: 'equity.current_year_result',
  }),
];

const context = (overrides: Parameters<typeof testPostingContext>[0] = {}) =>
  testPostingContext({ chart: chart(), ...overrides });

const debit = (
  accountId: string,
  amount: unknown,
  more: Partial<OpeningBalanceLine> = {},
): OpeningBalanceLine => ({
  accountId,
  debit: amount,
  credit: '0',
  branchId: TEST_BRANCH_1,
  ...more,
});

const credit = (
  accountId: string,
  amount: unknown,
  more: Partial<OpeningBalanceLine> = {},
): OpeningBalanceLine => ({
  accountId,
  debit: '0',
  credit: amount,
  branchId: TEST_BRANCH_1,
  ...more,
});

/** 500 in the bank, 300 of stock, 200 owed by a customer; 1,000 of capital. */
const BALANCED: OpeningBalanceLine[] = [
  debit(IDS.bank, '500.00'),
  debit(IDS.stock, '300.00'),
  debit(IDS.receivables, '200.00', { contactId: CUSTOMER }),
  credit(CAPITAL, '1000.00'),
];

const input = (
  overrides: Partial<OpeningBalancesInput> = {},
): OpeningBalancesInput => ({
  asOf: '2026-03-10',
  lines: BALANCED,
  difference: null,
  sequence: 1,
  heldBefore: false,
  ...overrides,
});

const plan = (
  overrides: Partial<OpeningBalancesInput> = {},
  options: Parameters<typeof testPostingContext>[0] = {},
) => planOpeningBalances(input(overrides), context(options));

const planned = (
  overrides: Partial<OpeningBalancesInput> = {},
  options: Parameters<typeof testPostingContext>[0] = {},
) => {
  const result = plan(overrides, options);
  if (!result.ok) throw result.error;
  return result.value;
};

const linesOf = (overrides: Partial<OpeningBalancesInput> = {}) =>
  planned(overrides).draft.lines.map((line) =>
    [line.accountId, line.debit, line.credit, line.contactId ?? '-'].join(' '),
  );

/** The error's code, with the reason or the kind its details give. */
const refusal = (
  overrides: Partial<OpeningBalancesInput> = {},
  options: Parameters<typeof testPostingContext>[0] = {},
): string => {
  const result = plan(overrides, options);
  if (result.ok) return 'planned';
  if (!isDomainError(result.error)) throw result.error;
  const details = result.error.details ?? {};
  const why = details['reason'] ?? details['kind'];
  return why === undefined
    ? result.error.code
    : `${result.error.code} ${String(why)}`;
};

const INVALID = LEDGER_ERRORS.OPENING_INVALID;

describe('the rules HK sets for every business', () => {
  it('lets opening balances be replaced once', () => {
    expect(OPENING_RULES.replacements).toBe(1);
  });
});

describe('planning opening balances', () => {
  it.failing('plans one OPENING journal dated the day given', () => {
    const { draft, difference } = planned();
    expect(draft).toMatchObject({
      journalType: 'OPENING',
      postingDate: '2026-03-10',
      documentDate: '2026-03-10',
      periodId: testPeriodId(3),
      currency: TEST_FUNCTIONAL_CURRENCY,
      exchangeRate: '1',
      source: {
        product: 'core',
        documentType: 'business.opening',
        eventId: openingBalancesEventId(1),
      },
    });
    expect(difference).toBe(null);
    // A journal like any other: it breaks none of the ledger's rules.
    expect(findJournalIssues(draft, context())).toEqual([]);
  });

  it.failing('keeps the lines in the order given, each on its side', () => {
    expect(linesOf()).toEqual([
      `${IDS.bank} 500.00 0 -`,
      `${IDS.stock} 300.00 0 -`,
      `${IDS.receivables} 200.00 0 ${CUSTOMER}`,
      `${CAPITAL} 0 1000.00 -`,
    ]);
  });

  it.failing('writes amounts to the currency’s decimals', () => {
    expect(
      linesOf({ lines: [debit(IDS.bank, '500'), credit(CAPITAL, '500.0')] }),
    ).toEqual([`${IDS.bank} 500.00 0 -`, `${CAPITAL} 0 500.00 -`]);
  });

  it.failing(
    'names the event after its sequence, so a replacement is another event',
    () => {
      expect(planned({ sequence: 2 }).draft.source.eventId).toBe(
        openingBalancesEventId(2),
      );
      expect(openingBalancesEventId(1)).not.toBe(openingBalancesEventId(2));
      expect(openingReversalEventId(1)).not.toBe(openingBalancesEventId(1));
    },
  );

  describe('the lines', () => {
    it.failing('refuses none, and more than HK allows', () => {
      expect(refusal({ lines: [] })).toBe(`${INVALID} no_lines`);
      const many = Array.from({ length: OPENING_RULES.maxLines }, (_, n) =>
        debit(IDS.receivables, '1.00', { contactId: id(0xc1000 + n) }),
      );
      expect(
        refusal({
          lines: [...many, credit(CAPITAL, `${OPENING_RULES.maxLines}.00`)],
        }),
      ).toBe(`${INVALID} too_many_lines`);
    });

    it.failing(
      'refuses an amount that is not a positive decimal of the currency',
      () => {
        for (const amount of ['-5.00', 'abc', '', '1.005', 500, null]) {
          expect(
            refusal({
              lines: [debit(IDS.bank, amount), credit(CAPITAL, '500.00')],
            }),
          ).toBe(`${INVALID} amount_invalid`);
        }
      },
    );

    it.failing('refuses a line with both sides, or neither', () => {
      expect(
        refusal({
          lines: [
            { ...debit(IDS.bank, '500.00'), credit: '500.00' },
            credit(CAPITAL, '500.00'),
          ],
        }),
      ).toBe(`${INVALID} one_side_only`);
      expect(
        refusal({
          lines: [debit(IDS.bank, '0'), credit(CAPITAL, '500.00')],
        }),
      ).toBe(`${INVALID} one_side_only`);
    });

    it.failing('refuses the same account, branch and contact twice', () => {
      expect(
        refusal({
          lines: [
            debit(IDS.bank, '300.00'),
            debit(IDS.bank, '200.00'),
            credit(CAPITAL, '500.00'),
          ],
        }),
      ).toBe(`${INVALID} line_repeated`);
      expect(
        refusal({
          lines: [
            debit(IDS.receivables, '300.00', { contactId: CUSTOMER }),
            debit(IDS.receivables, '200.00', { contactId: CUSTOMER }),
            credit(CAPITAL, '500.00'),
          ],
        }),
      ).toBe(`${INVALID} line_repeated`);
    });

    it.failing(
      'takes the same account for two customers, and for two branches',
      () => {
        expect(
          linesOf({
            lines: [
              debit(IDS.receivables, '300.00', { contactId: CUSTOMER }),
              debit(IDS.receivables, '200.00', { contactId: OTHER_CUSTOMER }),
              debit(IDS.bank, '50.00'),
              debit(IDS.bank, '50.00', { branchId: TEST_BRANCH_2 }),
              credit(CAPITAL, '600.00'),
            ],
          }),
        ).toHaveLength(5);
      },
    );
  });

  describe('on the first day of a fiscal year', () => {
    it.failing('takes a balance sheet', () => {
      expect(planned({ asOf: '2026-01-01' }).draft.periodId).toBe(
        testPeriodId(1),
      );
    });

    it.failing(
      'refuses an income or an expense account: the year has earned and spent nothing yet',
      () => {
        expect(
          refusal({
            asOf: '2026-01-01',
            lines: [debit(IDS.bank, '400.00'), credit(IDS.sales, '400.00')],
          }),
        ).toBe(`${INVALID} result_account_at_year_start`);
        expect(
          refusal({
            asOf: '2026-01-01',
            lines: [debit(IDS.rent, '150.00'), credit(CAPITAL, '150.00')],
          }),
        ).toBe(`${INVALID} result_account_at_year_start`);
      },
    );

    it.failing(
      'takes last year’s result, not yet shared out, as any equity account',
      () => {
        expect(
          linesOf({
            asOf: '2026-01-01',
            lines: [debit(IDS.bank, '400.00'), credit(RESULT, '400.00')],
          }),
        ).toEqual([`${IDS.bank} 400.00 0 -`, `${RESULT} 0 400.00 -`]);
      },
    );
  });

  describe('on any other day', () => {
    it.failing('takes the year’s income and expenses so far', () => {
      expect(
        linesOf({
          asOf: '2026-01-02',
          lines: [
            debit(IDS.bank, '750.00'),
            debit(IDS.rent, '150.00'),
            credit(IDS.sales, '400.00'),
            credit(CAPITAL, '500.00'),
          ],
        }),
      ).toEqual([
        `${IDS.bank} 750.00 0 -`,
        `${IDS.rent} 150.00 0 -`,
        `${IDS.sales} 0 400.00 -`,
        `${CAPITAL} 0 500.00 -`,
      ]);
    });
  });

  describe('when debits and credits differ', () => {
    /** 1,000 of assets against 900 of capital: 100 short on the credit side. */
    const SHORT_OF_CREDIT = [
      ...BALANCED.slice(0, 3),
      credit(CAPITAL, '900.00'),
    ];
    /** 1,000 of assets against 1,150.50: short on the debit side. */
    const SHORT_OF_DEBIT = [
      ...BALANCED.slice(0, 3),
      credit(CAPITAL, '1150.50'),
    ];

    it.failing(
      'refuses, and says how much is missing and on which side',
      () => {
        const result = plan({ lines: SHORT_OF_CREDIT });
        expect(result.ok).toBe(false);
        if (result.ok || !isDomainError(result.error)) return;
        expect(result.error.code).toBe(INVALID);
        expect(result.error.details).toMatchObject({
          reason: 'unbalanced',
          difference: '100.00',
          side: 'credit',
        });
        const other = plan({ lines: SHORT_OF_DEBIT });
        if (other.ok || !isDomainError(other.error)) {
          throw new Error('expected a refusal');
        }
        expect(other.error.details).toMatchObject({
          reason: 'unbalanced',
          difference: '150.50',
          side: 'debit',
        });
      },
    );

    it.failing(
      'puts the difference on the equity account the business names, last',
      () => {
        const made = planned({
          lines: SHORT_OF_CREDIT,
          difference: { accountId: IDS.retained, branchId: TEST_BRANCH_2 },
        });
        expect(made.difference).toEqual({ amount: '100.00', side: 'credit' });
        const last = made.draft.lines[made.draft.lines.length - 1];
        expect(last).toMatchObject({
          accountId: IDS.retained,
          debit: '0',
          credit: '100.00',
          branchId: TEST_BRANCH_2,
        });
        expect(made.draft.lines).toHaveLength(5);
        expect(findJournalIssues(made.draft, context())).toEqual([]);

        const debited = planned({
          lines: SHORT_OF_DEBIT,
          difference: { accountId: CAPITAL, branchId: TEST_BRANCH_2 },
        });
        expect(debited.difference).toEqual({ amount: '150.50', side: 'debit' });
        expect(
          debited.draft.lines[debited.draft.lines.length - 1],
        ).toMatchObject({ accountId: CAPITAL, debit: '150.50', credit: '0' });
      },
    );

    it.failing(
      'refuses an account for the difference that is not equity, or is the result of the year',
      () => {
        for (const accountId of [IDS.bank, IDS.sales, RESULT, id(0xdead)]) {
          expect(
            refusal({
              lines: SHORT_OF_CREDIT,
              difference: { accountId, branchId: TEST_BRANCH_1 },
            }),
          ).toBe(`${INVALID} difference_account_invalid`);
        }
      },
    );

    it.failing('adds nothing when the lines balance by themselves', () => {
      const made = planned({
        difference: { accountId: IDS.retained, branchId: TEST_BRANCH_1 },
      });
      expect(made.difference).toBe(null);
      expect(made.draft.lines).toHaveLength(4);
    });
  });

  describe('what the books already hold', () => {
    it.failing(
      'refuses when the accounts held something before that day',
      () => {
        expect(refusal({ heldBefore: true })).toBe(`${INVALID} held_before`);
      },
    );
  });

  describe('the ledger’s own rules', () => {
    it.failing('refuses a customers’ account that names no customer', () => {
      expect(
        refusal({
          lines: [debit(IDS.receivables, '200.00'), credit(CAPITAL, '200.00')],
        }),
      ).toBe(`${LEDGER_ERRORS.JOURNAL_INVALID} contact_missing`);
    });

    it.failing(
      'refuses an account that does not exist, or takes no postings',
      () => {
        expect(
          refusal({
            lines: [debit(id(0xdead), '200.00'), credit(CAPITAL, '200.00')],
          }),
        ).toBe(`${LEDGER_ERRORS.JOURNAL_INVALID} account_not_found`);
        expect(
          refusal({
            lines: [debit(IDS.assets, '200.00'), credit(CAPITAL, '200.00')],
          }),
        ).toBe(`${LEDGER_ERRORS.JOURNAL_INVALID} account_not_postable`);
      },
    );

    it.failing('refuses a day that is not a date', () => {
      expect(refusal({ asOf: '10/03/2026' })).toBe(
        `${LEDGER_ERRORS.JOURNAL_INVALID} date_invalid`,
      );
    });

    it.failing(
      'refuses a day no fiscal year holds, and a day in a closed period',
      () => {
        expect(refusal({ asOf: '2027-03-10' })).toBe(
          `${LEDGER_ERRORS.PERIOD_NOT_FOUND} period_missing`,
        );
        expect(
          refusal({}, { periods: createTestPeriods({ 3: 'CLOSED' }) }),
        ).toBe(`${LEDGER_ERRORS.PERIOD_CLOSED} period_closed`);
      },
    );
  });
});
