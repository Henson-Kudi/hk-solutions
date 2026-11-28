import { localizedText } from '@hk/platform/universal';
import type { Account } from './account';
import {
  branchMayExtend,
  branchMayPostTo,
  isVisibleInBranch,
  judgePosting,
} from './branch';
import { findChartIssues, type ChartIssueKind } from './chart-rules';
import { ACCOUNT_ERRORS } from './errors';
import {
  parseAccountCode,
  parseAccountCurrency,
  parseAccountName,
  parseBranchPolicy,
  parseSubtype,
} from './fields';
import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
  TEST_CODE_PATTERN,
  createTestChart,
  testAccount,
  testChartWith,
} from './test-chart';

/**
 * FAILURE PATHS of the chart's rules (plan sections 8.2 and 8.3): what a
 * chart of accounts must refuse.
 *
 * FAILURE-PATH TESTS FOR A MONEY PATH (plan row 3.4). They were written
 * and reviewed before the implementation. Each is marked `it.failing`: Jest
 * reports it as passing only while its body fails, and fails the run if it
 * ever passes by accident. When the implementation lands, `it.failing`
 * becomes `it` and nothing else in a test changes. If a test looks wrong,
 * stop and raise it. Do not edit it to make the code pass.
 *
 * Every chart and id here is invented.
 */

const codeOf = (result: { ok: boolean; error?: { code: string } }) =>
  result.ok ? 'ok' : result.error?.code;

const accountIn = (chart: Account[], id: string): Account =>
  chart.find((account) => account.id === id) as Account;

describe('a field of an account', () => {
  it.failing.each([
    ['empty', ''],
    ['only spaces', '   '],
    ['longer than 20 characters', '1'.repeat(21)],
    ['with a space inside', '41 1'],
    ['with a slash', '41/1'],
    ['starting with a dot', '.411'],
    ['with a letter outside the plain alphabet', '41é'],
    ['a number, not text', 411],
    ['nothing at all', null],
  ])('refuses a code that is %s', (_what, input) => {
    expect(codeOf(parseAccountCode(input))).toBe(ACCOUNT_ERRORS.CODE_INVALID);
  });

  it.failing(
    'refuses a well-formed code that breaks the country’s pattern',
    () => {
      for (const code of ['A411', '4111111', '41-1']) {
        expect(codeOf(parseAccountCode(code, TEST_CODE_PATTERN))).toBe(
          ACCOUNT_ERRORS.CODE_PATTERN,
        );
      }
    },
  );

  it.failing(
    'gives the same answer every time for a pattern made to remember its place',
    () => {
      // A /g pattern keeps a cursor between calls. The check must not.
      const sticky = /^[0-9]+$/g;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        expect(codeOf(parseAccountCode('A1', sticky))).toBe(
          ACCOUNT_ERRORS.CODE_PATTERN,
        );
        expect(codeOf(parseAccountCode('411', sticky))).toBe('ok');
      }
    },
  );

  it.failing.each([
    ['no name', undefined],
    ['a plain string', 'Cash'],
    ['English only', { en: 'Cash' }],
    ['French only', { fr: 'Caisse' }],
    ['an empty English name', { en: ' ', fr: 'Caisse' }],
  ])('refuses %s as a name', (_what, input) => {
    expect(codeOf(parseAccountName(input))).toBe(ACCOUNT_ERRORS.NAME_INVALID);
  });

  it.failing.each([
    '',
    'bank',
    'Bank',
    'VAT OUTPUT',
    '1BANK',
    'B'.repeat(41),
    7,
    null,
  ])('refuses %j as a subtype', (input) => {
    expect(codeOf(parseSubtype(input))).toBe(ACCOUNT_ERRORS.SUBTYPE_INVALID);
  });

  it.failing.each(['xaf', 'XA', 'XAFF', 'X1F', 950, {}])(
    'refuses %j as a currency',
    (input) => {
      expect(codeOf(parseAccountCurrency(input))).toBe(
        ACCOUNT_ERRORS.CURRENCY_INVALID,
      );
    },
  );

  it.failing.each([
    ['an unknown policy', 'SOMETIMES', null],
    ['no policy', undefined, null],
    ['a restricted account with no branches', 'BRANCH_RESTRICTED', null],
    ['a restricted account with an empty list', 'BRANCH_RESTRICTED', []],
    ['the same branch twice', 'BRANCH_RESTRICTED', ['b1', 'b1']],
    ['a branch that is not text', 'BRANCH_RESTRICTED', ['b1', 7]],
    ['a blank branch', 'BRANCH_RESTRICTED', ['b1', ' ']],
    ['a list that is not a list', 'BRANCH_RESTRICTED', 'b1'],
    [
      'more branches than are allowed',
      'BRANCH_RESTRICTED',
      Array.from({ length: 201 }, (_, n) => `b${n}`),
    ],
    ['branches listed on an account every branch uses', 'INHERIT', ['b1']],
    ['branches listed on a hidden account', 'HIDDEN_IN_BRANCHES', ['b1']],
    ['branches listed on an extendable account', 'BRANCH_EXTENDABLE', ['b1']],
  ])('refuses %s', (_what, policy, branches) => {
    expect(codeOf(parseBranchPolicy(policy, branches))).toBe(
      ACCOUNT_ERRORS.BRANCH_POLICY_INVALID,
    );
  });
});

describe('a chart as a whole', () => {
  const kindsOf = (chart: Account[], pattern?: RegExp): ChartIssueKind[] =>
    findChartIssues(chart, { codePattern: pattern }).map((issue) => issue.kind);

  /** Breaks exactly one rule and expects exactly that rule reported, on that account. */
  const breaks: [string, ChartIssueKind, () => Account[], string | null][] = [
    [
      'a code that is not a code',
      'code_invalid',
      () => testChartWith(IDS.stock, { code: '1 3' }),
      IDS.stock,
    ],
    [
      'a code stored with spaces around it',
      'code_invalid',
      () => testChartWith(IDS.stock, { code: ' 13' }),
      IDS.stock,
    ],
    [
      'a name in one language only',
      'name_invalid',
      () =>
        testChartWith(IDS.stock, {
          name: { en: 'Stock', fr: '' },
        }),
      IDS.stock,
    ],
    [
      'a type that is not one of the five',
      'type_invalid',
      () => testChartWith(IDS.sales, { type: 'REVENUE' as Account['type'] }),
      IDS.sales,
    ],
    [
      'a subtype in small letters',
      'subtype_invalid',
      () => testChartWith(IDS.stock, { subtype: 'inventory' }),
      IDS.stock,
    ],
    [
      'a currency that is not a code',
      'currency_invalid',
      () => testChartWith(IDS.stock, { currency: 'francs' }),
      IDS.stock,
    ],
    [
      'a status that is neither active nor archived',
      'status_invalid',
      () =>
        testChartWith(IDS.stock, { status: 'DELETED' as Account['status'] }),
      IDS.stock,
    ],
    [
      'a parent that is not in the chart',
      'parent_missing',
      () => testChartWith(IDS.sales, { parentId: 'nowhere' }),
      IDS.sales,
    ],
    [
      'a sub-account of another type than its parent',
      'type_differs_from_parent',
      () => testChartWith(IDS.stock, { type: 'EXPENSE' }),
      IDS.stock,
    ],
    [
      'a parent marked as one that can be posted to',
      'parent_is_postable',
      () => testChartWith(IDS.expenses, { isPostable: true }),
      IDS.expenses,
    ],
    [
      'an active leaf marked as one that cannot be posted to',
      'leaf_not_postable',
      () => testChartWith(IDS.stock, { isPostable: false }),
      IDS.stock,
    ],
    [
      'a role nobody registered',
      'role_unknown',
      () => testChartWith(IDS.stock, { systemRole: 'stock.imaginary' }),
      IDS.stock,
    ],
    [
      'a role on an account a branch added for itself',
      'role_on_branch_account',
      () => testChartWith(IDS.akwaTill, { systemRole: 'mobile_money.main' }),
      IDS.akwaTill,
    ],
    [
      'a restricted account with no branches',
      'branch_policy_invalid',
      () => testChartWith(IDS.rent, { allowedBranchIds: null }),
      IDS.rent,
    ],
    [
      'a list of branches on an account every branch uses',
      'branch_policy_invalid',
      () => testChartWith(IDS.stock, { allowedBranchIds: [TEST_BRANCH_1] }),
      IDS.stock,
    ],
    [
      'an empty list where there should be none',
      'branch_policy_invalid',
      () => testChartWith(IDS.stock, { allowedBranchIds: [] }),
      IDS.stock,
    ],
    [
      'a branch’s own account with a policy of its own',
      'branch_account_has_policy',
      () => testChartWith(IDS.akwaTill, { branchPolicy: 'HIDDEN_IN_BRANCHES' }),
      IDS.akwaTill,
    ],
    [
      'a branch’s own account beneath an account closed to branches',
      'branch_account_misplaced',
      () => testChartWith(IDS.stock, { ownerBranchId: TEST_BRANCH_1 }),
      IDS.stock,
    ],
  ];

  it.failing.each(breaks)('reports %s', (_what, kind, build, accountId) => {
    expect(findChartIssues(build())).toEqual([{ kind, accountId }]);
  });

  it.failing(
    'reports a code that breaks the country’s pattern, only when there is a pattern',
    () => {
      const chart = testChartWith(IDS.stock, { code: 'ST-13' });
      expect(kindsOf(chart)).toEqual([]);
      expect(
        findChartIssues(chart, { codePattern: TEST_CODE_PATTERN }),
      ).toEqual([{ kind: 'code_pattern', accountId: IDS.stock }]);
    },
  );

  it.failing('reports both accounts that share a code', () => {
    const issues = findChartIssues(testChartWith(IDS.stock, { code: '12' }));
    expect(issues).toEqual([
      { kind: 'code_duplicate', accountId: IDS.receivables },
      { kind: 'code_duplicate', accountId: IDS.stock },
    ]);
  });

  it.failing('reports both accounts that hold the same role', () => {
    const issues = findChartIssues(
      testChartWith(IDS.stock, { systemRole: 'ar.trade' }),
    );
    expect(issues).toEqual([
      { kind: 'role_duplicate', accountId: IDS.receivables },
      { kind: 'role_duplicate', accountId: IDS.stock },
    ]);
  });

  it.failing('reports a role on an account that has sub-accounts', () => {
    expect(
      findChartIssues(
        testChartWith(IDS.cash, { systemRole: 'mobile_money.main' }),
      ),
    ).toEqual([{ kind: 'role_not_postable', accountId: IDS.cash }]);
  });

  it.failing('reports a role on an archived account', () => {
    expect(
      findChartIssues(
        testChartWith(IDS.oldCosts, { systemRole: 'expense.cogs' }),
      ),
    ).toEqual([{ kind: 'role_not_postable', accountId: IDS.oldCosts }]);
  });

  it.failing('reports an active account beneath an archived one', () => {
    const chart = [
      ...testChartWith(IDS.oldCosts, {}),
      testAccount({
        id: 'under-old',
        code: '621',
        type: 'EXPENSE',
        parentId: IDS.oldCosts,
      }),
    ];
    expect(kindsOf(chart)).toContain('active_under_archived');
  });

  it.failing('reports parents that lead round in a ring, however long', () => {
    // 13 → 12 → 13
    const pair = createTestChart().map((account) =>
      account.id === IDS.stock
        ? { ...account, parentId: IDS.receivables, isPostable: false }
        : account.id === IDS.receivables
          ? { ...account, parentId: IDS.stock, isPostable: false }
          : account,
    );
    const kinds = findChartIssues(pair)
      .filter((issue) => issue.kind === 'parent_cycle')
      .map((issue) => issue.accountId);
    expect(kinds).toEqual([IDS.receivables, IDS.stock]);
    // An account that is its own parent.
    expect(
      kindsOf(testChartWith(IDS.stock, { parentId: IDS.stock })),
    ).toContain('parent_cycle');
  });

  it.failing('ends, and reports, on a ring it was not started in', () => {
    // 13 is beneath a ring it is not part of.
    const chart = [
      ...createTestChart().map((account) =>
        account.id === IDS.stock ? { ...account, parentId: 'ring-a' } : account,
      ),
      testAccount({
        id: 'ring-a',
        code: 'RA',
        parentId: 'ring-b',
        isPostable: false,
      }),
      testAccount({
        id: 'ring-b',
        code: 'RB',
        parentId: 'ring-a',
        isPostable: false,
      }),
    ];
    expect(kindsOf(chart)).toContain('parent_cycle');
  });

  it.failing('reports sub-accounts nested deeper than twelve levels', () => {
    const chain: Account[] = [];
    for (let level = 0; level <= 12; level += 1) {
      chain.push(
        testAccount({
          id: `level-${level}`,
          code: `L${level}`,
          parentId: level === 0 ? null : `level-${level - 1}`,
          isPostable: level === 12,
        }),
      );
    }
    expect(findChartIssues(chain)).toEqual([
      { kind: 'too_deep', accountId: 'level-12' },
    ]);
    // Twelve levels is the most allowed.
    expect(
      findChartIssues(
        chain
          .slice(0, 12)
          .map((account, level) => ({ ...account, isPostable: level === 11 })),
      ),
    ).toEqual([]);
  });

  it.failing('reports a chart with more accounts than are allowed', () => {
    const many = Array.from({ length: 5001 }, (_, n) =>
      testAccount({ id: `many-${n}`, code: `M${n}` }),
    );
    expect(findChartIssues(many)).toEqual([
      { kind: 'too_many_accounts', accountId: null },
    ]);
  });

  it.failing('reports every broken rule, not only the first', () => {
    const chart = createTestChart().map((account) =>
      account.id === IDS.stock
        ? { ...account, code: 'bad code', subtype: 'x', currency: 'yen' }
        : account,
    );
    expect(kindsOf(chart)).toEqual([
      'code_invalid',
      'subtype_invalid',
      'currency_invalid',
    ]);
  });
});

describe('a branch and the chart', () => {
  const chart = createTestChart();
  const at = (id: string) => accountIn(chart, id);

  it.failing(
    'keeps a restricted account from branches it does not list',
    () => {
      expect(branchMayPostTo(chart, at(IDS.rent), TEST_BRANCH_2)).toBe(false);
      expect(isVisibleInBranch(chart, at(IDS.rent), TEST_BRANCH_2)).toBe(false);
    },
  );

  it.failing('keeps a branch’s own account from every other branch', () => {
    expect(branchMayPostTo(chart, at(IDS.akwaTill), TEST_BRANCH_2)).toBe(false);
    expect(isVisibleInBranch(chart, at(IDS.akwaTill), TEST_BRANCH_2)).toBe(
      false,
    );
  });

  it.failing(
    'hides a hidden account, and everything beneath it, from a branch’s view',
    () => {
      expect(isVisibleInBranch(chart, at(IDS.equity), TEST_BRANCH_1)).toBe(
        false,
      );
      // Retained earnings has no policy of its own: its parent's covers it.
      expect(isVisibleInBranch(chart, at(IDS.retained), TEST_BRANCH_1)).toBe(
        false,
      );
    },
  );

  it.failing(
    'applies a restriction to everything beneath the restricted account',
    () => {
      const deeper = [
        ...chart.map((account) =>
          account.id === IDS.rent ? { ...account, isPostable: false } : account,
        ),
        testAccount({
          id: 'rent-shop',
          code: '611',
          type: 'EXPENSE',
          parentId: IDS.rent,
        }),
      ];
      const shop = accountIn(deeper, 'rent-shop');
      expect(branchMayPostTo(deeper, shop, TEST_BRANCH_2)).toBe(false);
      expect(
        judgePosting(deeper, 'rent-shop', { branchId: TEST_BRANCH_2 }),
      ).toEqual({ allowed: false, reason: 'branch' });
    },
  );

  it.failing(
    'does not let a branch add accounts where it has not been invited',
    () => {
      // Stock is open to every branch to use, but not to extend.
      expect(branchMayExtend(chart, at(IDS.stock), TEST_BRANCH_1)).toBe(false);
      // Rent is restricted to branch 1, and still not open to extending.
      expect(branchMayExtend(chart, at(IDS.rent), TEST_BRANCH_1)).toBe(false);
      // Equity is hidden from branches altogether.
      expect(branchMayExtend(chart, at(IDS.equity), TEST_BRANCH_1)).toBe(false);
      // Another branch's own till, though it is beneath an extendable account.
      expect(branchMayExtend(chart, at(IDS.akwaTill), TEST_BRANCH_2)).toBe(
        false,
      );
    },
  );

  describe('posting a line', () => {
    it.failing.each([
      ['an account that does not exist', 'nowhere', TEST_BRANCH_1, 'not_found'],
      ['an archived account', IDS.oldCosts, TEST_BRANCH_1, 'archived'],
      ['an account with sub-accounts', IDS.cash, TEST_BRANCH_1, 'not_postable'],
      [
        'a restricted account, from a branch it does not list',
        IDS.rent,
        TEST_BRANCH_2,
        'branch',
      ],
      ['another branch’s own account', IDS.akwaTill, TEST_BRANCH_2, 'branch'],
    ])('is refused for %s', (_what, accountId, branchId, reason) => {
      expect(judgePosting(chart, accountId, { branchId })).toEqual({
        allowed: false,
        reason,
      });
    });

    it.failing('is refused in a currency the account is not kept in', () => {
      expect(
        judgePosting(chart, IDS.bank, {
          branchId: TEST_BRANCH_1,
          currency: 'XXX',
        }),
      ).toEqual({ allowed: false, reason: 'currency' });
    });

    it.failing(
      'says an archived account is archived before anything else about it',
      () => {
        const archivedParent = testChartWith(IDS.expenses, {
          status: 'ARCHIVED',
        });
        expect(
          judgePosting(archivedParent, IDS.expenses, {
            branchId: TEST_BRANCH_1,
          }),
        ).toEqual({ allowed: false, reason: 'archived' });
      },
    );
  });
});

describe('the made-up chart these tests break', () => {
  it.failing('breaks no rule to begin with', () => {
    expect(findChartIssues(createTestChart())).toEqual([]);
    expect(
      findChartIssues(createTestChart(), { codePattern: TEST_CODE_PATTERN }),
    ).toEqual([]);
    expect(
      createTestChart().every(
        (account) =>
          account.name.en ===
          localizedText(account.name.en, account.name.fr).en,
      ),
    ).toBe(true);
  });
});
