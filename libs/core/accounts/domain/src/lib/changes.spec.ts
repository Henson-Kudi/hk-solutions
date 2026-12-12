import { localizedText } from '@hk/platform/universal';
import {
  ancestorsOf,
  childrenOf,
  depthOf,
  descendantsOf,
  type Account,
} from './account';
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
import { findChartIssues } from './chart-rules';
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
 * What changes to a chart allow, and what they leave behind. The refusals
 * are in changes.failure.spec.ts.
 *
 * Every chart and id here is invented.
 */

const NAME = localizedText('Petty cash', 'Petite caisse');

const input = (overrides: Partial<NewAccountInput> = {}): NewAccountInput => ({
  id: 'new-account',
  code: '139',
  name: NAME,
  parentId: IDS.stock,
  ...overrides,
});

const QUIET: NewAccountContext = { parentHasPostings: false };

/** The value of a result that must have succeeded. */
const valueOf = <T>(result: { ok: boolean; value?: T; error?: unknown }): T => {
  if (!result.ok) {
    throw new Error(`expected success, got ${JSON.stringify(result.error)}`);
  }
  return result.value as T;
};

/** The chart with accounts replaced or added, as a use case would save them. */
const saved = (
  chart: Account[],
  ...accounts: (Account | null)[]
): Account[] => {
  const next = [...chart];
  for (const account of accounts) {
    if (!account) continue;
    const at = next.findIndex((item) => item.id === account.id);
    if (at < 0) next.push(account);
    else next[at] = account;
  }
  return next;
};

const at = (chart: Account[], id: string): Account =>
  chart.find((account) => account.id === id) as Account;

describe('walking the chart', () => {
  const chart = createTestChart();

  it('finds what is above and beneath an account', () => {
    expect(
      ancestorsOf(chart, at(chart, IDS.mainTill)).map((item) => item.code),
    ).toEqual(['10', '1']);
    expect(depthOf(chart, at(chart, IDS.mainTill))).toBe(2);
    expect(depthOf(chart, at(chart, IDS.sales))).toBe(0);
    expect(childrenOf(chart, IDS.expenses).map((item) => item.code)).toEqual([
      '61',
      '62',
    ]);
    expect(
      descendantsOf(chart, IDS.assets)
        .map((item) => item.code)
        .sort(),
    ).toEqual(['10', '101', '102', '11', '12', '13']);
  });
});

describe('adding an account', () => {
  it('makes a sub-account that follows its parent, and turns the parent into one', () => {
    const chart = createTestChart();
    const plan = valueOf(planNewAccount(chart, input(), QUIET));
    expect(plan.account).toEqual({
      id: 'new-account',
      code: '139',
      name: NAME,
      // From the parent.
      type: 'ASSET',
      subtype: 'INVENTORY',
      frameworkClass: null,
      currency: null,
      parentId: IDS.stock,
      isPostable: true,
      systemRole: null,
      locked: false,
      branchPolicy: 'INHERIT',
      allowedBranchIds: null,
      ownerBranchId: null,
      status: 'ACTIVE',
      version: 1,
    });
    // Stock had nothing on it: it simply stops being posted to.
    expect(plan.parentAfter).toEqual({
      ...at(chart, IDS.stock),
      isPostable: false,
    });
    expect(plan.takeover).toBeNull();
    expect(
      findChartIssues(saved(chart, plan.account, plan.parentAfter)),
    ).toEqual([]);
  });

  it('leaves a parent that already has sub-accounts as it is', () => {
    const plan = valueOf(
      planNewAccount(
        createTestChart(),
        input({ parentId: IDS.expenses, code: '63' }),
        QUIET,
      ),
    );
    expect(plan.parentAfter).toBeNull();
    expect(plan.account.type).toBe('EXPENSE');
  });

  it('makes a top-level account of the type given', () => {
    const chart = createTestChart();
    const plan = valueOf(
      planNewAccount(
        chart,
        input({
          parentId: null,
          code: '2',
          type: 'LIABILITY',
          subtype: 'GENERAL',
        }),
        QUIET,
      ),
    );
    expect(plan.account).toMatchObject({
      type: 'LIABILITY',
      parentId: null,
      isPostable: true,
    });
    expect(plan.parentAfter).toBeNull();
    expect(findChartIssues(saved(chart, plan.account))).toEqual([]);
  });

  it('takes its own subtype and class when given, and the code in the pattern', () => {
    const plan = valueOf(
      planNewAccount(
        createTestChart(),
        input({ code: ' 139 ', subtype: 'RAW_MATERIALS', frameworkClass: '3' }),
        { ...QUIET, codePattern: TEST_CODE_PATTERN },
      ),
    );
    expect(plan.account).toMatchObject({
      code: '139',
      subtype: 'RAW_MATERIALS',
      frameworkClass: '3',
    });
  });

  it('is kept in its parent’s currency without being told', () => {
    const chart = createTestChart();
    const plan = valueOf(
      planNewAccount(
        chart,
        input({ parentId: IDS.bank, code: '111', takesOverParent: true }),
        QUIET,
      ),
    );
    expect(plan.account.currency).toBe('XTS');
  });

  it('can be restricted to some branches by the business', () => {
    const plan = valueOf(
      planNewAccount(
        createTestChart(),
        input({
          branchPolicy: 'BRANCH_RESTRICTED',
          allowedBranchIds: [TEST_BRANCH_1, TEST_BRANCH_2],
        }),
        QUIET,
      ),
    );
    expect(plan.account).toMatchObject({
      branchPolicy: 'BRANCH_RESTRICTED',
      allowedBranchIds: [TEST_BRANCH_1, TEST_BRANCH_2],
    });
  });

  describe('as the first sub-account of an account in use', () => {
    it('takes over the parent’s postings by a reclass, when it has some', () => {
      const chart = createTestChart();
      const plan = valueOf(
        planNewAccount(chart, input({ takesOverParent: true }), {
          parentHasPostings: true,
        }),
      );
      expect(plan.takeover).toEqual({
        fromAccountId: IDS.stock,
        toAccountId: 'new-account',
        role: null,
        reclassBalance: true,
      });
      expect(plan.parentAfter).toMatchObject({ isPostable: false });
      expect(
        findChartIssues(saved(chart, plan.account, plan.parentAfter)),
      ).toEqual([]);
    });

    it('takes over the parent’s role, so products still find an account they can post to', () => {
      const chart = createTestChart();
      const plan = valueOf(
        planNewAccount(
          chart,
          input({
            parentId: IDS.receivables,
            code: '121',
            takesOverParent: true,
          }),
          QUIET,
        ),
      );
      expect(plan.account.systemRole).toBe('ar.trade');
      expect(plan.parentAfter).toMatchObject({
        id: IDS.receivables,
        systemRole: null,
        isPostable: false,
      });
      expect(plan.takeover).toEqual({
        fromAccountId: IDS.receivables,
        toAccountId: 'new-account',
        role: 'ar.trade',
        // No postings: nothing to move.
        reclassBalance: false,
      });
      expect(
        findChartIssues(saved(chart, plan.account, plan.parentAfter)),
      ).toEqual([]);
    });

    it('stays as fixed as the parent was, when the parent was a locked account', () => {
      const chart = createTestChart();
      const plan = valueOf(
        planNewAccount(
          chart,
          input({ parentId: IDS.bank, code: '111', takesOverParent: true }),
          { parentHasPostings: true },
        ),
      );
      expect(plan.account).toMatchObject({
        systemRole: 'bank.main',
        locked: true,
        currency: 'XTS',
      });
      expect(plan.takeover).toMatchObject({
        role: 'bank.main',
        reclassBalance: true,
      });
      // The role cannot now be moved off the sub-account by hand either.
      const after = saved(chart, plan.account, plan.parentAfter);
      expect(
        planRoleAssignment(after, 'bank.main', IDS.stock, { requiredRoles: [] })
          .ok,
      ).toBe(false);
    });

    it('lets a second sub-account be added freely afterwards', () => {
      const chart = createTestChart();
      const first = valueOf(
        planNewAccount(
          chart,
          input({
            parentId: IDS.receivables,
            code: '121',
            takesOverParent: true,
          }),
          { parentHasPostings: true },
        ),
      );
      const after = saved(chart, first.account, first.parentAfter);
      // The ledger still says the parent has postings: its history stays.
      const second = valueOf(
        planNewAccount(
          after,
          input({ id: 'second', parentId: IDS.receivables, code: '122' }),
          { parentHasPostings: true },
        ),
      );
      expect(second.takeover).toBeNull();
      expect(second.parentAfter).toBeNull();
      expect(findChartIssues(saved(after, second.account))).toEqual([]);
    });

    it('accepts the flag where there is nothing to take over', () => {
      // Stock has no postings and no role: the flag is harmless.
      const plan = valueOf(
        planNewAccount(
          createTestChart(),
          input({ takesOverParent: true }),
          QUIET,
        ),
      );
      expect(plan.takeover).toBeNull();
    });

    it('counts a parent whose only sub-accounts are archived as in use again', () => {
      // Expenses, with Rent archived as well, is a leaf with postings.
      const chart = createTestChart().map((account) =>
        account.id === IDS.rent
          ? { ...account, status: 'ARCHIVED' as const, isPostable: false }
          : account.id === IDS.expenses
            ? { ...account, isPostable: true }
            : account,
      );
      const plan = valueOf(
        planNewAccount(
          chart,
          input({ parentId: IDS.expenses, code: '63', takesOverParent: true }),
          { parentHasPostings: true },
        ),
      );
      expect(plan.takeover).toMatchObject({ reclassBalance: true });
    });
  });

  describe('by someone acting for one branch', () => {
    it('makes the account that branch’s own, beneath an account open to it', () => {
      const chart = createTestChart();
      const plan = valueOf(
        planNewAccount(chart, input({ parentId: IDS.cash, code: '103' }), {
          ...QUIET,
          actingBranchId: TEST_BRANCH_2,
        }),
      );
      expect(plan.account).toMatchObject({
        ownerBranchId: TEST_BRANCH_2,
        branchPolicy: 'INHERIT',
        subtype: 'CASH',
      });
      expect(findChartIssues(saved(chart, plan.account))).toEqual([]);
    });

    it('can add beneath its own account, and what it adds stays its own', () => {
      const chart = testChartWith(IDS.akwaTill, {});
      const plan = valueOf(
        planNewAccount(chart, input({ parentId: IDS.akwaTill, code: '1021' }), {
          ...QUIET,
          actingBranchId: TEST_BRANCH_1,
        }),
      );
      expect(plan.account.ownerBranchId).toBe(TEST_BRANCH_1);
      expect(
        findChartIssues(saved(chart, plan.account, plan.parentAfter)),
      ).toEqual([]);
    });
  });

  it('gives a sub-account of a branch’s own account to that branch, even when the business adds it', () => {
    const plan = valueOf(
      planNewAccount(
        createTestChart(),
        input({ parentId: IDS.akwaTill, code: '1021' }),
        QUIET,
      ),
    );
    expect(plan.account.ownerBranchId).toBe(TEST_BRANCH_1);
  });
});

describe('changing an account', () => {
  const change = (
    chart: Account[],
    accountId: string,
    changes: Parameters<typeof planAccountChange>[2],
    context: Partial<Parameters<typeof planAccountChange>[3]> = {},
  ) =>
    valueOf(
      planAccountChange(chart, accountId, changes, {
        hasPostings: false,
        ...context,
      }),
    );

  it('changes only what is given', () => {
    const chart = createTestChart();
    const renamed = change(chart, IDS.stock, {
      name: localizedText('Goods', 'Marchandises'),
    });
    expect(renamed).toEqual({
      ...at(chart, IDS.stock),
      name: localizedText('Goods', 'Marchandises'),
    });
  });

  it('renumbers an account without touching its role, so postings still find it', () => {
    const chart = createTestChart();
    const renumbered = change(chart, IDS.receivables, { code: '4110' });
    expect(renumbered).toMatchObject({ code: '4110', systemRole: 'ar.trade' });
    expect(findChartIssues(saved(chart, renumbered))).toEqual([]);
  });

  it('lets a locked account be renamed', () => {
    const renamed = change(createTestChart(), IDS.bank, {
      name: localizedText('Main bank', 'Banque principale'),
    });
    expect(renamed.name.en).toBe('Main bank');
  });

  it('accepts a locked account’s own code and subtype given back unchanged', () => {
    const chart = createTestChart();
    expect(change(chart, IDS.bank, { code: '11', subtype: 'BANK' })).toEqual(
      at(chart, IDS.bank),
    );
  });

  it('accepts an account’s own type given back unchanged', () => {
    const chart = createTestChart();
    expect(change(chart, IDS.stock, { type: 'ASSET' })).toEqual(
      at(chart, IDS.stock),
    );
  });

  it('sets or clears the currency of an account that has no postings', () => {
    const chart = createTestChart();
    expect(change(chart, IDS.stock, { currency: 'XTS' }).currency).toBe('XTS');
    // The same currency again is no change, postings or not.
    expect(
      change(chart, IDS.bank, { currency: 'XTS' }, { hasPostings: true })
        .currency,
    ).toBe('XTS');
  });

  it('changes the policy and its branches together', () => {
    const chart = createTestChart();
    const restricted = change(chart, IDS.stock, {
      branchPolicy: 'BRANCH_RESTRICTED',
      allowedBranchIds: [TEST_BRANCH_2],
    });
    expect(restricted).toMatchObject({
      branchPolicy: 'BRANCH_RESTRICTED',
      allowedBranchIds: [TEST_BRANCH_2],
    });
    // Changing only the list keeps the policy.
    expect(
      change(chart, IDS.rent, {
        allowedBranchIds: [TEST_BRANCH_1, TEST_BRANCH_2],
      }).allowedBranchIds,
    ).toEqual([TEST_BRANCH_1, TEST_BRANCH_2]);
    // Leaving a restricted policy drops its list.
    expect(change(chart, IDS.rent, { branchPolicy: 'INHERIT' })).toMatchObject({
      branchPolicy: 'INHERIT',
      allowedBranchIds: null,
    });
    expect(findChartIssues(saved(chart, restricted))).toEqual([]);
  });

  it('opens an account to branch sub-accounts, and closes one no branch has used', () => {
    const chart = createTestChart();
    expect(
      change(chart, IDS.expenses, { branchPolicy: 'BRANCH_EXTENDABLE' })
        .branchPolicy,
    ).toBe('BRANCH_EXTENDABLE');
    const unused = chart.filter((account) => account.id !== IDS.akwaTill);
    expect(
      change(unused, IDS.cash, { branchPolicy: 'INHERIT' }).branchPolicy,
    ).toBe('INHERIT');
  });

  it('lets a branch rename and renumber its own account', () => {
    const changed = change(
      createTestChart(),
      IDS.akwaTill,
      { code: '109', name: localizedText('Akwa cash', 'Caisse d’Akwa') },
      { actingBranchId: TEST_BRANCH_1 },
    );
    expect(changed).toMatchObject({
      code: '109',
      ownerBranchId: TEST_BRANCH_1,
    });
  });
});

describe('giving a role to an account', () => {
  const assign = (
    chart: Account[],
    role: string,
    accountId: string | null,
    requiredRoles: readonly string[] = [],
  ) => valueOf(planRoleAssignment(chart, role, accountId, { requiredRoles }));

  it('puts a role nobody holds on an account', () => {
    const chart = createTestChart();
    const plan = assign(chart, 'inventory.goods', IDS.stock);
    expect(plan).toEqual({
      previous: null,
      holder: { ...at(chart, IDS.stock), systemRole: 'inventory.goods' },
    });
    expect(findChartIssues(saved(chart, plan.holder))).toEqual([]);
  });

  it('moves a role from the account that held it, even one the products need', () => {
    const chart = createTestChart();
    const plan = assign(chart, 'ar.trade', IDS.stock, ['ar.trade']);
    expect(plan.previous).toEqual({
      ...at(chart, IDS.receivables),
      systemRole: null,
    });
    expect(plan.holder?.systemRole).toBe('ar.trade');
    expect(findChartIssues(saved(chart, plan.previous, plan.holder))).toEqual(
      [],
    );
  });

  it('changes nothing when the account already holds the role', () => {
    expect(assign(createTestChart(), 'ar.trade', IDS.receivables)).toEqual({
      previous: null,
      holder: null,
    });
    // Even on a locked account: nothing is being moved.
    expect(assign(createTestChart(), 'bank.main', IDS.bank)).toEqual({
      previous: null,
      holder: null,
    });
  });

  it('takes a role off altogether when no product needs it', () => {
    const chart = createTestChart();
    const plan = assign(chart, 'ar.trade', null, ['cash.main']);
    expect(plan).toEqual({
      previous: { ...at(chart, IDS.receivables), systemRole: null },
      holder: null,
    });
  });

  it('has nothing to do when a role nobody holds is taken off', () => {
    expect(assign(createTestChart(), 'inventory.goods', null)).toEqual({
      previous: null,
      holder: null,
    });
  });
});

describe('archiving, restoring and deleting', () => {
  it('archives a leaf with a zero balance, and keeps its parent a parent while others remain', () => {
    const chart = createTestChart();
    const plan = valueOf(
      planArchive(chart, IDS.stock, { balanceIsZero: true }),
    );
    expect(plan.account).toEqual({
      ...at(chart, IDS.stock),
      status: 'ARCHIVED',
      isPostable: false,
    });
    expect(plan.parentAfter).toBeNull();
    expect(findChartIssues(saved(chart, plan.account))).toEqual([]);
  });

  it('makes the parent postable again when its last active sub-account is archived', () => {
    const chart = createTestChart();
    const plan = valueOf(planArchive(chart, IDS.rent, { balanceIsZero: true }));
    expect(plan.parentAfter).toEqual({
      ...at(chart, IDS.expenses),
      isPostable: true,
    });
    expect(
      findChartIssues(saved(chart, plan.account, plan.parentAfter)),
    ).toEqual([]);
  });

  it('changes nothing when an archived account is archived again', () => {
    const chart = createTestChart();
    expect(
      valueOf(planArchive(chart, IDS.oldCosts, { balanceIsZero: false })),
    ).toEqual({ account: at(chart, IDS.oldCosts), parentAfter: null });
  });

  it('archives a parent whose sub-accounts are all archived already', () => {
    const chart = createTestChart().map((account) =>
      account.id === IDS.rent
        ? { ...account, status: 'ARCHIVED' as const, isPostable: false }
        : account.id === IDS.expenses
          ? { ...account, isPostable: true }
          : account,
    );
    const plan = valueOf(
      planArchive(chart, IDS.expenses, { balanceIsZero: true }),
    );
    expect(plan.account.status).toBe('ARCHIVED');
    expect(findChartIssues(saved(chart, plan.account))).toEqual([]);
  });

  it('restores an archived account, and its parent stops being posted to', () => {
    const archived = createTestChart().map((account) =>
      account.id === IDS.rent
        ? { ...account, status: 'ARCHIVED' as const, isPostable: false }
        : account.id === IDS.expenses
          ? { ...account, isPostable: true }
          : account,
    );
    const plan = valueOf(
      planRestore(archived, IDS.rent, { parentHasPostings: false }),
    );
    expect(plan.account).toMatchObject({ status: 'ACTIVE', isPostable: true });
    expect(plan.parentAfter).toMatchObject({
      id: IDS.expenses,
      isPostable: false,
    });
    expect(
      findChartIssues(saved(archived, plan.account, plan.parentAfter)),
    ).toEqual([]);
  });

  it('restores under a parent that still has other sub-accounts, whatever the parent’s history', () => {
    const chart = createTestChart();
    const plan = valueOf(
      planRestore(chart, IDS.oldCosts, { parentHasPostings: true }),
    );
    expect(plan.account.status).toBe('ACTIVE');
    expect(plan.parentAfter).toBeNull();
    expect(findChartIssues(saved(chart, plan.account))).toEqual([]);
  });

  it('changes nothing when an active account is restored', () => {
    const chart = createTestChart();
    expect(
      valueOf(planRestore(chart, IDS.stock, { parentHasPostings: true })),
    ).toEqual({ account: at(chart, IDS.stock), parentAfter: null });
  });

  it('deletes an account that was never used', () => {
    const chart = createTestChart();
    expect(
      valueOf(planDelete(chart, IDS.stock, { hasPostings: false })),
    ).toEqual({ parentAfter: null });
    const without = chart.filter((account) => account.id !== IDS.stock);
    expect(findChartIssues(without)).toEqual([]);
  });

  it('makes the parent postable again when its only sub-account is deleted', () => {
    const chart = [
      ...testChartWith(IDS.stock, { isPostable: false }),
      testAccount({ id: 'only-child', code: '131', parentId: IDS.stock }),
    ];
    const plan = valueOf(
      planDelete(chart, 'only-child', { hasPostings: false }),
    );
    expect(plan.parentAfter).toMatchObject({ id: IDS.stock, isPostable: true });
    expect(
      findChartIssues(
        saved(
          chart.filter((account) => account.id !== 'only-child'),
          plan.parentAfter,
        ),
      ),
    ).toEqual([]);
  });

  it('deletes an archived account that has no postings', () => {
    expect(
      planDelete(createTestChart(), IDS.oldCosts, { hasPostings: false }).ok,
    ).toBe(true);
  });
});

describe('the kind of a refusal (ADR 0104)', () => {
  const kindOf = (result: { ok: boolean; error?: { kind: string } }) =>
    result.ok ? 'accepted' : result.error?.kind;
  const chart = createTestChart();

  it('is a conflict when the chart, not the request, is in the way', () => {
    const taken = chart.find((account) => account.id === IDS.stock)?.code;
    expect(kindOf(planNewAccount(chart, input({ code: taken }), QUIET))).toBe(
      'conflict',
    );
  });

  it('is not-found, forbidden or a wrong value for the others', () => {
    expect(
      kindOf(planArchive(chart, 'no-such-account', { balanceIsZero: true })),
    ).toBe('not-found');
    expect(
      kindOf(
        planNewAccount(chart, input(), {
          ...QUIET,
          actingBranchId: TEST_BRANCH_1,
        }),
      ),
    ).toBe('forbidden');
    expect(kindOf(planNewAccount(chart, input({ code: '' }), QUIET))).toBe(
      'validation',
    );
  });
});
