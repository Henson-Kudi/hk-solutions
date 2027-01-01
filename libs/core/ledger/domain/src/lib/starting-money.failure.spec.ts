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
  STARTING_MONEY_ROLES,
  STARTING_MONEY_RULES,
  planStartingMoney,
  startingMoneyEventId,
  startingMoneyReversalEventId,
  type StartingCapital,
  type StartingCost,
  type StartingMoneyInput,
} from './starting-money';
import {
  TEST_FUNCTIONAL_CURRENCY,
  createTestLedgerChart,
  createTestPeriods,
  testJournalDraft,
  testPeriodId,
  testPostingContext,
} from './test-ledger';

/**
 * ⚑ FAILURE-PATH TESTS FOR A NEW BUSINESS'S STARTING MONEY (ADR 0142).
 * Written, reviewed and merged before the implementation, marked
 * `it.failing`. When the implementation lands, `it.failing` becomes `it`
 * and nothing else in a test changes. If a test looks wrong, stop and raise
 * it. Do not edit it to make the code pass.
 *
 * Every name, amount and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHARE_CAPITAL = id(0x3101);
const OWNER_CAPITAL = id(0x3102);
const OWNER_ACCOUNT = id(0x3103);
const SHAREHOLDERS = id(0x2401);
const LIABILITIES = id(0x2);
const WALLETS = id(0x14);
const MTN_WALLET = id(0x141);
const INCOME = IDS.sales;

/** The made-up chart, with an account for each role of ADR 0142. */
const chart = (): Account[] => [
  ...createTestLedgerChart(),
  testAccount({
    id: SHARE_CAPITAL,
    code: '311',
    name: localizedText('Share capital', 'Capital social'),
    type: 'EQUITY',
    parentId: IDS.equity,
    systemRole: 'equity.capital',
  }),
  testAccount({
    id: OWNER_CAPITAL,
    code: '312',
    name: localizedText('Owner’s capital', 'Capital personnel'),
    type: 'EQUITY',
    parentId: IDS.equity,
    systemRole: 'equity.owner_capital',
  }),
  testAccount({
    id: OWNER_ACCOUNT,
    code: '313',
    name: localizedText('Owner’s account', 'Compte de l’exploitant'),
    type: 'EQUITY',
    parentId: IDS.equity,
    systemRole: 'equity.owner_account',
  }),
  testAccount({
    id: LIABILITIES,
    code: '2',
    name: localizedText('Liabilities', 'Dettes'),
    type: 'LIABILITY',
    isPostable: false,
  }),
  testAccount({
    id: SHAREHOLDERS,
    code: '24',
    name: localizedText('Shareholders’ accounts', 'Associés, comptes courants'),
    type: 'LIABILITY',
    parentId: LIABILITIES,
    systemRole: 'shareholders.current_account',
  }),
  // A mobile money wallet two levels down, as part c2 adds them.
  testAccount({
    id: WALLETS,
    code: '14',
    name: localizedText('Mobile money', 'Monnaie mobile'),
    subtype: 'MOBILE_MONEY',
    parentId: IDS.assets,
    isPostable: false,
  }),
  testAccount({
    id: MTN_WALLET,
    code: '1411',
    name: localizedText('MTN wallet', 'Portefeuille MTN'),
    subtype: 'MOBILE_MONEY',
    parentId: WALLETS,
  }),
];

/** The chart without the account holding a role. */
const chartWithout = (role: string): Account[] =>
  chart().filter((account) => account.systemRole !== role);

const context = (overrides: Parameters<typeof testPostingContext>[0] = {}) =>
  testPostingContext({ chart: chart(), ...overrides });

const capital = (
  accountId: string,
  amount: unknown,
  more: Partial<StartingCapital> = {},
): StartingCapital => ({
  accountId,
  branchId: TEST_BRANCH_1,
  amount,
  ...more,
});

const cost = (
  accountId: string,
  amount: unknown,
  more: Partial<StartingCost> = {},
): StartingCost => ({
  accountId,
  branchId: TEST_BRANCH_1,
  amount,
  ...more,
});

const input = (
  overrides: Partial<StartingMoneyInput> = {},
): StartingMoneyInput => ({
  date: '2026-03-10',
  ownership: 'company',
  capital: [capital(IDS.bank, '1000.00')],
  costs: [cost(IDS.rent, '150.00', { memo: 'Notary’s fees' })],
  sequence: 1,
  today: '2026-03-20',
  ...overrides,
});

const plan = (
  overrides: Partial<StartingMoneyInput> = {},
  options: Parameters<typeof testPostingContext>[0] = {},
) => planStartingMoney(input(overrides), context(options));

const planned = (
  overrides: Partial<StartingMoneyInput> = {},
  options: Parameters<typeof testPostingContext>[0] = {},
) => {
  const result = plan(overrides, options);
  if (!result.ok) throw result.error;
  return result.value;
};

const linesOf = (
  overrides: Partial<StartingMoneyInput> = {},
  options: Parameters<typeof testPostingContext>[0] = {},
) =>
  planned(overrides, options).draft.lines.map((line) =>
    [line.accountId, line.debit, line.credit, line.branchId].join(' '),
  );

/** The error's code, with the reason or the kind its details give. */
const refusal = (
  overrides: Partial<StartingMoneyInput> = {},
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

const INVALID = LEDGER_ERRORS.STARTING_MONEY_INVALID;
const B1 = TEST_BRANCH_1;

describe('the rules HK sets for every business', () => {
  it('lets the starting money be replaced once', () => {
    expect(STARTING_MONEY_RULES.replacements).toBe(1);
  });

  it('posts it as its own event, and its undoing as another', () => {
    expect(startingMoneyEventId(1)).toBe('core:business:starting_money:1');
    expect(startingMoneyReversalEventId(1)).toBe(
      'core:business:starting_money:1:reversal',
    );
  });

  it('sends a sole trader’s money to 103 and 104, a company’s to 101 and 462, by role', () => {
    expect(STARTING_MONEY_ROLES).toEqual({
      sole: { capital: 'equity.owner_capital', owed: 'equity.owner_account' },
      company: {
        capital: 'equity.capital',
        owed: 'shareholders.current_account',
      },
    });
  });
});

describe('the made-up chart these tests use', () => {
  it('takes a journal on each account of the four roles, by hand', () => {
    const line = (accountId: string, debit: string, credit: string) => ({
      accountId,
      debit,
      credit,
      amountTxn: debit === '0' ? `-${credit}` : debit,
      branchId: B1,
    });
    const draft = testJournalDraft({
      journalType: 'GENERAL',
      postingDate: '2026-03-10',
      documentDate: '2026-03-10',
      lines: [
        line(MTN_WALLET, '40.00', '0'),
        line(IDS.bank, '60.00', '0'),
        line(SHARE_CAPITAL, '0', '10.00'),
        line(OWNER_CAPITAL, '0', '20.00'),
        line(OWNER_ACCOUNT, '0', '30.00'),
        line(SHAREHOLDERS, '0', '40.00'),
      ],
    });
    expect(findJournalIssues(draft, context())).toEqual([]);
  });
});

describe('planning the starting money', () => {
  it.failing(
    'posts a company’s capital to its capital, and the costs a shareholder paid to what it owes them',
    () => {
      expect(linesOf()).toEqual([
        `${IDS.bank} 1000.00 0 ${B1}`,
        `${SHARE_CAPITAL} 0 1000.00 ${B1}`,
        `${IDS.rent} 150.00 0 ${B1}`,
        `${SHAREHOLDERS} 0 150.00 ${B1}`,
      ]);
    },
  );

  it.failing(
    'posts a sole trader’s capital to their capital, and the costs they paid to their own account',
    () => {
      expect(linesOf({ ownership: 'sole' })).toEqual([
        `${IDS.bank} 1000.00 0 ${B1}`,
        `${OWNER_CAPITAL} 0 1000.00 ${B1}`,
        `${IDS.rent} 150.00 0 ${B1}`,
        `${OWNER_ACCOUNT} 0 150.00 ${B1}`,
      ]);
    },
  );

  it.failing(
    'makes one GENERAL journal from core, on the day given, that any journal check passes',
    () => {
      const { draft, capital: paidIn, costs } = planned();
      expect(draft).toMatchObject({
        journalType: 'GENERAL',
        postingDate: '2026-03-10',
        documentDate: '2026-03-10',
        periodId: testPeriodId(3),
        currency: TEST_FUNCTIONAL_CURRENCY,
        exchangeRate: '1',
        source: {
          product: 'core',
          documentType: 'core.starting_money',
          eventId: startingMoneyEventId(1),
        },
      });
      expect(draft.reversalOf).toBeUndefined();
      expect(findJournalIssues(draft, context())).toEqual([]);
      expect(paidIn).toBe('1000.00');
      expect(costs).toBe('150.00');
    },
  );

  it.failing('signs each line’s document amount: positive for a debit', () => {
    expect(planned().draft.lines.map((line) => line.amountTxn)).toEqual([
      '1000.00',
      '-1000.00',
      '150.00',
      '-150.00',
    ]);
  });

  it.failing('carries a cost’s note on both of its lines', () => {
    const [, , costLine, owedLine] = planned().draft.lines;
    expect(costLine?.memo).toBe('Notary’s fees');
    expect(owedLine?.memo).toBe('Notary’s fees');
  });

  it.failing(
    'keeps the pairs in the order given, each pair on its own branch',
    () => {
      expect(
        linesOf({
          capital: [
            capital(IDS.bank, '700.00'),
            capital(MTN_WALLET, '300.00', { branchId: TEST_BRANCH_2 }),
          ],
          costs: [],
        }),
      ).toEqual([
        `${IDS.bank} 700.00 0 ${B1}`,
        `${SHARE_CAPITAL} 0 700.00 ${B1}`,
        `${MTN_WALLET} 300.00 0 ${TEST_BRANCH_2}`,
        `${SHARE_CAPITAL} 0 300.00 ${TEST_BRANCH_2}`,
      ]);
    },
  );

  it.failing('takes capital alone, and costs alone', () => {
    expect(linesOf({ costs: [] })).toHaveLength(2);
    expect(linesOf({ capital: [] })).toHaveLength(2);
    expect(planned({ capital: [] }).capital).toBe('0.00');
  });

  it.failing(
    'takes capital into any cash, bank or mobile money account, at any depth',
    () => {
      for (const accountId of [
        IDS.mainTill,
        IDS.akwaTill,
        IDS.bank,
        MTN_WALLET,
      ]) {
        expect(
          refusal({ capital: [capital(accountId, '10.00')], costs: [] }),
        ).toBe('planned');
      }
    },
  );

  it.failing(
    'takes a cost on an asset that is not money: equipment, a first stock',
    () => {
      expect(refusal({ costs: [cost(IDS.stock, '80.00')] })).toBe('planned');
    },
  );

  it.failing('numbers the replacement’s event after the first', () => {
    expect(planned({ sequence: 2 }).draft.source.eventId).toBe(
      startingMoneyEventId(2),
    );
  });

  it.failing(
    'accepts the business’s today, the first day of its books, and the day the money came in',
    () => {
      expect(refusal({ date: '2026-03-20' })).toBe('planned');
      expect(refusal({ date: '2026-01-01' })).toBe('planned');
    },
  );

  describe('refuses', () => {
    it.failing('nothing at all', () => {
      expect(refusal({ capital: [], costs: [] })).toBe(`${INVALID} nothing`);
    });

    it.failing('more capital lines and costs than a journal holds', () => {
      const many = Array.from(
        { length: STARTING_MONEY_RULES.maxItems + 1 },
        (_, n) => cost(IDS.rent, '1.00', { memo: `Cost ${n}` }),
      );
      expect(refusal({ capital: [], costs: many })).toBe(
        `${INVALID} too_many_lines`,
      );
    });

    it.failing(
      'an amount that is zero, negative, a number, or finer than the currency',
      () => {
        for (const amount of ['0', '0.00', '-5.00', 12, '1.234', 'ten', '']) {
          expect(
            refusal({ capital: [capital(IDS.bank, amount)], costs: [] }),
          ).toBe(`${INVALID} amount_invalid`);
          expect(refusal({ costs: [cost(IDS.rent, amount)] })).toBe(
            `${INVALID} amount_invalid`,
          );
        }
      },
    );

    it.failing('the same account and branch twice in a list', () => {
      expect(
        refusal({
          capital: [capital(IDS.bank, '10.00'), capital(IDS.bank, '20.00')],
        }),
      ).toBe(`${INVALID} line_repeated`);
    });

    it.failing('capital paid into an account that is not money', () => {
      for (const accountId of [IDS.rent, IDS.stock, SHARE_CAPITAL, INCOME]) {
        expect(refusal({ capital: [capital(accountId, '10.00')] })).toBe(
          `${INVALID} not_a_money_account`,
        );
      }
    });

    it.failing('a cost on money, equity, a debt or income', () => {
      for (const accountId of [
        IDS.bank,
        MTN_WALLET,
        OWNER_ACCOUNT,
        SHAREHOLDERS,
        INCOME,
      ]) {
        expect(refusal({ costs: [cost(accountId, '10.00')] })).toBe(
          `${INVALID} cost_account_invalid`,
        );
      }
    });

    it.failing(
      'a chart without the account its ownership needs, and names the role',
      () => {
        const missing = (
          role: string,
          overrides: Partial<StartingMoneyInput>,
        ) => {
          const result = planStartingMoney(
            input(overrides),
            context({ chart: chartWithout(role) }),
          );
          return result.ok || !isDomainError(result.error)
            ? 'planned'
            : `${result.error.code} ${String(result.error.details?.['reason'])} ${String(result.error.details?.['role'])}`;
        };
        expect(missing('equity.capital', {})).toBe(
          `${INVALID} role_missing equity.capital`,
        );
        expect(missing('shareholders.current_account', {})).toBe(
          `${INVALID} role_missing shareholders.current_account`,
        );
        expect(missing('equity.owner_capital', { ownership: 'sole' })).toBe(
          `${INVALID} role_missing equity.owner_capital`,
        );
        expect(missing('equity.owner_account', { ownership: 'sole' })).toBe(
          `${INVALID} role_missing equity.owner_account`,
        );
      },
    );

    it.failing(
      'never falls back to another account for a role that is missing',
      () => {
        // A company whose chart has only a sole trader's accounts.
        expect(refusal({}, { chart: chartWithout('equity.capital') })).toBe(
          `${INVALID} role_missing`,
        );
      },
    );

    it.failing('asks for no role it does not need', () => {
      // Capital alone needs no account for what is owed.
      expect(
        refusal(
          { costs: [] },
          { chart: chartWithout('shareholders.current_account') },
        ),
      ).toBe('planned');
    });

    it.failing('a date that is not a date', () => {
      for (const date of ['10/03/2026', '2026-02-30', '', 20260310]) {
        expect(refusal({ date })).toBe(`${INVALID} date_invalid`);
      }
    });

    it.failing('a date after the business’s today', () => {
      expect(refusal({ date: '2026-03-21' })).toBe(`${INVALID} date_in_future`);
    });

    it.failing('a date before the first day of the business’s books', () => {
      expect(refusal({ date: '2025-12-31' })).toBe(`${INVALID} before_books`);
      expect(refusal({}, { periods: [] })).toBe(`${INVALID} before_books`);
    });

    it.failing('a day in a closed period, as every journal is', () => {
      expect(refusal({}, { periods: createTestPeriods({ 3: 'CLOSED' }) })).toBe(
        `${LEDGER_ERRORS.PERIOD_CLOSED} period_closed`,
      );
    });

    it.failing(
      'an account the line’s branch may not use, as every journal is',
      () => {
        // Rent is kept for branch 1 only.
        expect(
          refusal({
            costs: [cost(IDS.rent, '10.00', { branchId: TEST_BRANCH_2 })],
          }),
        ).toBe(`${LEDGER_ERRORS.JOURNAL_INVALID} branch_not_allowed`);
      },
    );
  });
});
