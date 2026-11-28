import { localizedText } from '@hk/platform/universal';
import type { Account } from './account';
import {
  planAccountChange,
  planArchive,
  planDelete,
  planNewAccount,
  planRestore,
  planRoleAssignment,
  type NewAccountContext,
  type NewAccountInput,
} from './changes';
import { ACCOUNT_ERRORS } from './errors';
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
 * FAILURE PATHS of changes to a chart (plan sections 8.2 and 8.3): what
 * must be refused when an account is added, changed, given a role,
 * archived, restored or deleted.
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

const failureOf = (result: {
  ok: boolean;
  error?: { code: string; details: unknown };
}) => (result.ok ? null : result.error);

const codeOf = (result: { ok: boolean; error?: { code: string } }) =>
  result.ok ? 'ok' : result.error?.code;

const NAME = localizedText('Petty cash', 'Petite caisse');

const input = (overrides: Partial<NewAccountInput> = {}): NewAccountInput => ({
  id: 'new-account',
  code: '139',
  name: NAME,
  parentId: IDS.stock,
  ...overrides,
});

/** Nothing has postings, nobody acts for a branch, no pattern. */
const QUIET: NewAccountContext = { parentHasPostings: false };

describe('adding an account', () => {
  const add = (
    overrides: Partial<NewAccountInput> = {},
    context: Partial<NewAccountContext> = {},
    chart: Account[] = createTestChart(),
  ) => planNewAccount(chart, input(overrides), { ...QUIET, ...context });

  describe('is refused when its own details are wrong', () => {
    it.failing.each([
      ['a code another account has', { code: '12' }, ACCOUNT_ERRORS.CODE_TAKEN],
      [
        'a code an archived account still has',
        { code: '62' },
        ACCOUNT_ERRORS.CODE_TAKEN,
      ],
      [
        'a code that is not a code',
        { code: '1 39' },
        ACCOUNT_ERRORS.CODE_INVALID,
      ],
      ['no code', { code: undefined }, ACCOUNT_ERRORS.CODE_INVALID],
      [
        'a name in one language',
        { name: { en: 'Petty cash' } },
        ACCOUNT_ERRORS.NAME_INVALID,
      ],
      [
        'a subtype in small letters',
        { subtype: 'cash' },
        ACCOUNT_ERRORS.SUBTYPE_INVALID,
      ],
      [
        'a currency that is not a code',
        { currency: 'francs' },
        ACCOUNT_ERRORS.CURRENCY_INVALID,
      ],
      [
        'a policy that does not exist',
        { branchPolicy: 'SOMETIMES' },
        ACCOUNT_ERRORS.BRANCH_POLICY_INVALID,
      ],
      [
        'a restricted account with no branches',
        { branchPolicy: 'BRANCH_RESTRICTED' },
        ACCOUNT_ERRORS.BRANCH_POLICY_INVALID,
      ],
      [
        'a list of branches without the policy that takes one',
        { allowedBranchIds: [TEST_BRANCH_1] },
        ACCOUNT_ERRORS.BRANCH_POLICY_INVALID,
      ],
    ])('%s', (_what, overrides, code) => {
      expect(codeOf(add(overrides as Partial<NewAccountInput>))).toBe(code);
    });

    it.failing('a code that breaks the country’s pattern', () => {
      expect(
        codeOf(add({ code: 'ST-139' }, { codePattern: TEST_CODE_PATTERN })),
      ).toBe(ACCOUNT_ERRORS.CODE_PATTERN);
    });
  });

  describe('is refused when it does not fit the chart', () => {
    it.failing('beneath an account that does not exist', () => {
      expect(codeOf(add({ parentId: 'nowhere' }))).toBe(
        ACCOUNT_ERRORS.PARENT_NOT_FOUND,
      );
    });

    it.failing('beneath an archived account', () => {
      expect(codeOf(add({ parentId: IDS.oldCosts }))).toBe(
        ACCOUNT_ERRORS.PARENT_ARCHIVED,
      );
    });

    it.failing('with a type other than its parent’s', () => {
      // A parent's type flows down: an expense cannot sit under assets.
      expect(codeOf(add({ type: 'EXPENSE' }))).toBe(
        ACCOUNT_ERRORS.TYPE_DIFFERS_FROM_PARENT,
      );
    });

    it.failing(
      'at the top level with no type, or one that is not a type',
      () => {
        for (const type of [undefined, 'REVENUE', 'asset', 7]) {
          expect(
            codeOf(add({ parentId: null, type, subtype: 'GENERAL' })),
          ).toBe(ACCOUNT_ERRORS.TYPE_INVALID);
        }
      },
    );

    it.failing('at the top level with no subtype', () => {
      expect(codeOf(add({ parentId: null, type: 'ASSET' }))).toBe(
        ACCOUNT_ERRORS.SUBTYPE_INVALID,
      );
    });

    it.failing('in another currency than the one its parent is kept in', () => {
      // The bank account is kept in XTS; a sub-account cannot be in XXX,
      // nor in no currency at all.
      for (const currency of ['XXX', null]) {
        expect(
          codeOf(add({ parentId: IDS.bank, currency, takesOverParent: true })),
        ).toBe(ACCOUNT_ERRORS.CURRENCY_INVALID);
      }
    });

    it.failing('deeper than twelve levels', () => {
      const chart: Account[] = [];
      for (let level = 0; level < 12; level += 1) {
        chart.push(
          testAccount({
            id: `level-${level}`,
            code: `L${level}`,
            parentId: level === 0 ? null : `level-${level - 1}`,
            isPostable: level === 11,
          }),
        );
      }
      expect(codeOf(add({ parentId: 'level-11' }, {}, chart))).toBe(
        ACCOUNT_ERRORS.TOO_DEEP,
      );
      // The twelfth level itself is allowed.
      expect(
        codeOf(add({ parentId: 'level-10' }, {}, chart.slice(0, 11))),
      ).toBe('ok');
    });

    it.failing('once the chart holds as many accounts as are allowed', () => {
      const full = Array.from({ length: 5000 }, (_, n) =>
        testAccount({ id: `full-${n}`, code: `F${n}` }),
      );
      const failure = failureOf(
        add({ parentId: null, type: 'ASSET', subtype: 'GENERAL' }, {}, full),
      );
      expect(failure?.code).toBe(ACCOUNT_ERRORS.CHART_INVALID);
      expect(failure?.details).toEqual({ max: 5000 });
    });
  });

  describe('beneath an account that is in use', () => {
    it.failing('is refused unless it takes over the parent’s postings', () => {
      // Stock has postings. A parent cannot be posted to, so its balance
      // would be stranded.
      const failure = failureOf(add({}, { parentHasPostings: true }));
      expect(failure?.code).toBe(ACCOUNT_ERRORS.PARENT_NEEDS_HEIR);
      expect(failure?.details).toEqual({ hasPostings: true, holdsRole: false });
    });

    it.failing('is refused unless it takes over the parent’s role', () => {
      // Receivables holds ar.trade. Products find the account by that
      // role, and a parent cannot be posted to.
      const failure = failureOf(add({ parentId: IDS.receivables }));
      expect(failure?.code).toBe(ACCOUNT_ERRORS.PARENT_NEEDS_HEIR);
      expect(failure?.details).toEqual({ hasPostings: false, holdsRole: true });
    });

    it.failing(
      'says both when the parent has postings and holds a role',
      () => {
        expect(
          failureOf(
            add({ parentId: IDS.receivables }, { parentHasPostings: true }),
          )?.details,
        ).toEqual({ hasPostings: true, holdsRole: true });
      },
    );

    it.failing(
      'cannot take over a parent that already has sub-accounts',
      () => {
        // Cash already has two tills. There is nothing left on it to take.
        expect(codeOf(add({ parentId: IDS.cash, takesOverParent: true }))).toBe(
          ACCOUNT_ERRORS.HEIR_NOT_NEEDED,
        );
      },
    );

    it.failing('cannot take over anything at the top level', () => {
      expect(
        codeOf(
          add({
            parentId: null,
            type: 'ASSET',
            subtype: 'GENERAL',
            takesOverParent: true,
          }),
        ),
      ).toBe(ACCOUNT_ERRORS.HEIR_NOT_NEEDED);
    });
  });

  describe('by someone acting for one branch', () => {
    const forBranch = (
      overrides: Partial<NewAccountInput>,
      branchId: string = TEST_BRANCH_1,
      context: Partial<NewAccountContext> = {},
    ) => add(overrides, { actingBranchId: branchId, ...context });

    it.failing.each([
      ['an account every branch uses but none may extend', IDS.expenses],
      ['an account restricted to that very branch', IDS.rent],
      ['an account hidden from branches', IDS.equity],
      ['another branch’s own account', IDS.akwaTill],
    ])('is refused beneath %s', (_what, parentId) => {
      const branchId =
        parentId === IDS.akwaTill ? TEST_BRANCH_2 : TEST_BRANCH_1;
      expect(codeOf(forBranch({ parentId }, branchId))).toBe(
        ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED,
      );
    });

    it.failing('is refused at the top level', () => {
      expect(
        codeOf(
          forBranch({ parentId: null, type: 'ASSET', subtype: 'GENERAL' }),
        ),
      ).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
    });

    it.failing('cannot give its own account a branch policy', () => {
      for (const overrides of [
        { branchPolicy: 'BRANCH_EXTENDABLE' },
        { branchPolicy: 'HIDDEN_IN_BRANCHES' },
        {
          branchPolicy: 'BRANCH_RESTRICTED',
          allowedBranchIds: [TEST_BRANCH_1],
        },
      ]) {
        expect(codeOf(forBranch({ parentId: IDS.cash, ...overrides }))).toBe(
          ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED,
        );
      }
    });

    it.failing('cannot take over an account the whole business uses', () => {
      // A chart where the till account has no sub-accounts yet, has
      // postings and holds the cash role.
      const chart = createTestChart()
        .filter(
          (account) =>
            account.id !== IDS.mainTill && account.id !== IDS.akwaTill,
        )
        .map((account) =>
          account.id === IDS.cash
            ? { ...account, isPostable: true, systemRole: 'cash.main' }
            : account,
        );
      expect(
        codeOf(
          planNewAccount(
            chart,
            input({ parentId: IDS.cash, takesOverParent: true }),
            { parentHasPostings: true, actingBranchId: TEST_BRANCH_1 },
          ),
        ),
      ).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
    });
  });

  it.failing(
    'gives a sub-account of a branch’s own account no policy of its own either',
    () => {
      // Even the business cannot: everything beneath a branch's account is
      // that branch's.
      const chart = testChartWith(IDS.akwaTill, { isPostable: true });
      expect(
        codeOf(
          planNewAccount(
            chart,
            input({
              parentId: IDS.akwaTill,
              branchPolicy: 'HIDDEN_IN_BRANCHES',
            }),
            QUIET,
          ),
        ),
      ).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
    },
  );
});

describe('changing an account', () => {
  const change = (
    accountId: string,
    changes: Parameters<typeof planAccountChange>[2],
    context: Partial<Parameters<typeof planAccountChange>[3]> = {},
    chart: Account[] = createTestChart(),
  ) =>
    planAccountChange(chart, accountId, changes, {
      hasPostings: false,
      ...context,
    });

  it.failing('is refused for an account that does not exist', () => {
    expect(codeOf(change('nowhere', { name: NAME }))).toBe(
      ACCOUNT_ERRORS.ACCOUNT_NOT_FOUND,
    );
  });

  it.failing('is refused for an archived account', () => {
    expect(codeOf(change(IDS.oldCosts, { name: NAME }))).toBe(
      ACCOUNT_ERRORS.ARCHIVED,
    );
  });

  it.failing('never changes an account’s type', () => {
    expect(codeOf(change(IDS.stock, { type: 'EXPENSE' }))).toBe(
      ACCOUNT_ERRORS.TYPE_FIXED,
    );
  });

  it.failing.each([
    ['its code', { code: '119' }],
    ['its subtype', { subtype: 'CASH' }],
  ])('does not let a locked account change %s', (_what, changes) => {
    // The bank account is a system account.
    expect(codeOf(change(IDS.bank, changes))).toBe(ACCOUNT_ERRORS.LOCKED);
  });

  it.failing.each([
    ['a code another account has', { code: '12' }, ACCOUNT_ERRORS.CODE_TAKEN],
    ['a code that is not a code', { code: 'a b' }, ACCOUNT_ERRORS.CODE_INVALID],
    [
      'a name in one language',
      { name: { fr: 'Stocks' } },
      ACCOUNT_ERRORS.NAME_INVALID,
    ],
    [
      'a subtype in small letters',
      { subtype: 'stock' },
      ACCOUNT_ERRORS.SUBTYPE_INVALID,
    ],
    [
      'a currency that is not a code',
      { currency: 'yen' },
      ACCOUNT_ERRORS.CURRENCY_INVALID,
    ],
    [
      'a restricted policy with no branches',
      { branchPolicy: 'BRANCH_RESTRICTED' },
      ACCOUNT_ERRORS.BRANCH_POLICY_INVALID,
    ],
    [
      'a list of branches the policy does not take',
      { allowedBranchIds: [TEST_BRANCH_1] },
      ACCOUNT_ERRORS.BRANCH_POLICY_INVALID,
    ],
  ])('refuses %s', (_what, changes, code) => {
    expect(
      codeOf(
        change(IDS.stock, changes as Parameters<typeof planAccountChange>[2]),
      ),
    ).toBe(code);
  });

  it.failing('refuses a code that breaks the country’s pattern', () => {
    expect(
      codeOf(
        change(
          IDS.stock,
          { code: 'ST-13' },
          { codePattern: TEST_CODE_PATTERN },
        ),
      ),
    ).toBe(ACCOUNT_ERRORS.CODE_PATTERN);
  });

  it.failing(
    'does not change the currency of an account that has postings',
    () => {
      expect(
        codeOf(change(IDS.stock, { currency: 'XTS' }, { hasPostings: true })),
      ).toBe(ACCOUNT_ERRORS.CURRENCY_FIXED);
      expect(
        codeOf(change(IDS.bank, { currency: null }, { hasPostings: true })),
      ).toBe(ACCOUNT_ERRORS.CURRENCY_FIXED);
    },
  );

  it.failing(
    'keeps a sub-account in the currency its parent is kept in',
    () => {
      const chart = [
        ...testChartWith(IDS.bank, {
          isPostable: false,
          systemRole: null,
          locked: false,
        }),
        testAccount({
          id: 'bank-current',
          code: '111',
          parentId: IDS.bank,
          subtype: 'BANK',
          currency: 'XTS',
        }),
      ];
      expect(
        codeOf(change('bank-current', { currency: 'XXX' }, {}, chart)),
      ).toBe(ACCOUNT_ERRORS.CURRENCY_INVALID);
    },
  );

  it.failing(
    'does not close an account to branch sub-accounts while branches have some beneath it',
    () => {
      // Cash is extendable, and branch 1 has its own till beneath it.
      for (const branchPolicy of ['INHERIT', 'HIDDEN_IN_BRANCHES']) {
        expect(codeOf(change(IDS.cash, { branchPolicy }))).toBe(
          ACCOUNT_ERRORS.BRANCH_POLICY_IN_USE,
        );
      }
    },
  );

  it.failing('gives a branch’s own account no branch policy', () => {
    expect(
      codeOf(change(IDS.akwaTill, { branchPolicy: 'HIDDEN_IN_BRANCHES' })),
    ).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
  });

  describe('by someone acting for one branch', () => {
    it.failing(
      'is refused for an account that is not that branch’s own',
      () => {
        for (const [accountId, branchId] of [
          [IDS.stock, TEST_BRANCH_1],
          [IDS.mainTill, TEST_BRANCH_1],
          // Another branch's own account.
          [IDS.akwaTill, TEST_BRANCH_2],
        ]) {
          expect(
            codeOf(
              change(
                accountId as string,
                { name: NAME },
                { actingBranchId: branchId },
              ),
            ),
          ).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
        }
      },
    );
  });
});

describe('giving a role to an account', () => {
  const assign = (
    role: unknown,
    accountId: string | null,
    requiredRoles: readonly string[] = [],
    chart: Account[] = createTestChart(),
  ) => planRoleAssignment(chart, role, accountId, { requiredRoles });

  it.failing('is refused for a role nobody registered', () => {
    for (const role of ['stock.imaginary', '', 7, null]) {
      expect(codeOf(assign(role, IDS.stock))).toBe(ACCOUNT_ERRORS.ROLE_UNKNOWN);
    }
  });

  it.failing('is refused for an account that does not exist', () => {
    expect(codeOf(assign('inventory.goods', 'nowhere'))).toBe(
      ACCOUNT_ERRORS.ACCOUNT_NOT_FOUND,
    );
  });

  it.failing.each([
    ['an account with sub-accounts', IDS.cash],
    ['an archived account', IDS.oldCosts],
  ])('is refused for %s', (_what, accountId) => {
    // Products post to the account that holds the role, so it must be one
    // that can be posted to.
    expect(codeOf(assign('inventory.goods', accountId))).toBe(
      ACCOUNT_ERRORS.ROLE_NEEDS_POSTABLE,
    );
  });

  it.failing('is refused for an account a branch added for itself', () => {
    expect(codeOf(assign('mobile_money.main', IDS.akwaTill))).toBe(
      ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED,
    );
  });

  it.failing(
    'is refused for an account that already holds another role',
    () => {
      expect(codeOf(assign('inventory.goods', IDS.receivables))).toBe(
        ACCOUNT_ERRORS.HOLDS_ROLE,
      );
    },
  );

  it.failing('does not move a role off a locked account', () => {
    // bank.main is on the locked bank account.
    expect(codeOf(assign('bank.main', IDS.stock))).toBe(
      ACCOUNT_ERRORS.ROLE_LOCKED,
    );
    expect(codeOf(assign('bank.main', null))).toBe(ACCOUNT_ERRORS.ROLE_LOCKED);
  });

  it.failing(
    'does not leave a role the business’s products need without an account',
    () => {
      expect(codeOf(assign('ar.trade', null, ['ar.trade', 'cash.main']))).toBe(
        ACCOUNT_ERRORS.ROLE_REQUIRED,
      );
    },
  );
});

describe('archiving an account', () => {
  const archive = (
    accountId: string,
    balanceIsZero = true,
    chart: Account[] = createTestChart(),
  ) => planArchive(chart, accountId, { balanceIsZero });

  it.failing('is refused for an account that does not exist', () => {
    expect(codeOf(archive('nowhere'))).toBe(ACCOUNT_ERRORS.ACCOUNT_NOT_FOUND);
  });

  it.failing('is refused while the balance is not zero', () => {
    expect(codeOf(archive(IDS.stock, false))).toBe(
      ACCOUNT_ERRORS.BALANCE_NOT_ZERO,
    );
  });

  it.failing('is refused for an account that holds a role', () => {
    expect(codeOf(archive(IDS.receivables))).toBe(ACCOUNT_ERRORS.HOLDS_ROLE);
  });

  it.failing('is refused for a locked account', () => {
    expect(codeOf(archive(IDS.bank))).toBe(ACCOUNT_ERRORS.LOCKED);
    // Locked, with or without a role on it.
    expect(
      codeOf(
        archive(IDS.stock, true, testChartWith(IDS.stock, { locked: true })),
      ),
    ).toBe(ACCOUNT_ERRORS.LOCKED);
  });

  it.failing('is refused while it has active sub-accounts', () => {
    expect(codeOf(archive(IDS.cash))).toBe(ACCOUNT_ERRORS.HAS_CHILDREN);
  });
});

describe('restoring an archived account', () => {
  it.failing('is refused for an account that does not exist', () => {
    expect(
      codeOf(
        planRestore(createTestChart(), 'nowhere', { parentHasPostings: false }),
      ),
    ).toBe(ACCOUNT_ERRORS.ACCOUNT_NOT_FOUND);
  });

  it.failing('is refused while the account above it is archived', () => {
    const chart = testChartWith(IDS.expenses, { status: 'ARCHIVED' }).map(
      (account) =>
        account.id === IDS.rent
          ? { ...account, status: 'ARCHIVED' as const, isPostable: false }
          : account,
    );
    expect(
      codeOf(planRestore(chart, IDS.oldCosts, { parentHasPostings: false })),
    ).toBe(ACCOUNT_ERRORS.PARENT_ARCHIVED);
  });

  it.failing(
    'is refused when the account above it has since come into use on its own',
    () => {
      // Expenses, with Rent archived too, is a leaf again. If it has been
      // posted to since, bringing a sub-account back would strand that.
      const leafAgain = createTestChart().map((account) =>
        account.id === IDS.rent
          ? { ...account, status: 'ARCHIVED' as const, isPostable: false }
          : account.id === IDS.expenses
            ? { ...account, isPostable: true }
            : account,
      );
      const failure = failureOf(
        planRestore(leafAgain, IDS.oldCosts, { parentHasPostings: true }),
      );
      expect(failure?.code).toBe(ACCOUNT_ERRORS.PARENT_NEEDS_HEIR);
      expect(failure?.details).toEqual({ hasPostings: true, holdsRole: false });

      const withRole = leafAgain.map((account) =>
        account.id === IDS.expenses
          ? { ...account, systemRole: 'expense.cogs' }
          : account,
      );
      expect(
        failureOf(
          planRestore(withRole, IDS.oldCosts, { parentHasPostings: false }),
        )?.details,
      ).toEqual({ hasPostings: false, holdsRole: true });
    },
  );
});

describe('deleting an account', () => {
  const remove = (
    accountId: string,
    hasPostings = false,
    chart: Account[] = createTestChart(),
  ) => planDelete(chart, accountId, { hasPostings });

  it.failing('is refused for an account that does not exist', () => {
    expect(codeOf(remove('nowhere'))).toBe(ACCOUNT_ERRORS.ACCOUNT_NOT_FOUND);
  });

  it.failing(
    'is refused for an account with postings: it is archived, never deleted',
    () => {
      expect(codeOf(remove(IDS.stock, true))).toBe(ACCOUNT_ERRORS.HAS_POSTINGS);
      // An archived account with postings is no different.
      expect(codeOf(remove(IDS.oldCosts, true))).toBe(
        ACCOUNT_ERRORS.HAS_POSTINGS,
      );
    },
  );

  it.failing('is refused for a locked account', () => {
    expect(codeOf(remove(IDS.bank))).toBe(ACCOUNT_ERRORS.LOCKED);
  });

  it.failing('is refused for an account that holds a role', () => {
    expect(codeOf(remove(IDS.receivables))).toBe(ACCOUNT_ERRORS.HOLDS_ROLE);
  });

  it.failing(
    'is refused while it has sub-accounts, archived ones included',
    () => {
      expect(codeOf(remove(IDS.cash))).toBe(ACCOUNT_ERRORS.HAS_CHILDREN);
      // Expenses with only its archived sub-account left.
      const chart = createTestChart().filter(
        (account) => account.id !== IDS.rent,
      );
      expect(codeOf(remove(IDS.expenses, false, chart))).toBe(
        ACCOUNT_ERRORS.HAS_CHILDREN,
      );
    },
  );
});
