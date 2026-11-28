import {
  ACCOUNT_ERRORS,
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
  TEST_CHART_TEMPLATE,
  createTestChart,
  type Account,
} from '@hk/core/accounts/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError, localizedText } from '@hk/platform/universal';
import {
  createChartOfAccounts,
  type ChartOfAccountsService,
} from './chart-of-accounts';
import { accountRepositoryFailureConformance } from './conformance';
import {
  TEST_CHART_PROFILE,
  byCode,
  createFakeAccountLedger,
  createFakeBusinessGate,
  createFixedChartProfiles,
  createInMemoryAccountsStore,
  createRecordingAccountsAudit,
} from './in-memory';
import type { Actor, BusinessScope, ChartProfile } from './ports';

/**
 * FAILURE-PATH TESTS FOR A MONEY PATH (plan row 3.4). They are written and
 * reviewed before the implementation. Each is marked `it.failing`: Jest
 * reports it as passing only while its body fails, and fails the run if it
 * ever passes by accident. When the implementation lands, `it.failing`
 * becomes `it` and nothing else in a test changes. If a test looks wrong,
 * stop and raise it. Do not edit it to make the code pass.
 *
 * What the use cases of a chart of accounts refuse, and what a refusal
 * leaves behind: nothing. The rules themselves are tested in
 * core/accounts/domain; these tests are about who may ask, where the facts
 * come from, and that a change is whole or not made.
 *
 * Every name, file and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };
const BRANCH_CLOSED = id(0xbb09);

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const accountant: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: [
    'accounts:view',
    'accounts:create',
    'accounts:update',
    'accounts:archive',
  ],
};
const viewer: Actor = {
  userId: id(0xa3),
  isOwner: false,
  permissions: ['accounts:view'],
};
const stranger: Actor = { userId: id(0xa4), isOwner: false, permissions: [] };
/** May do everything to the chart, but only for branch 2. */
const branchTwoManager: Actor = { ...accountant, branchIds: [TEST_BRANCH_2] };

const NAME = localizedText('Petty cash', 'Petite caisse');

const GOOD_CSV = [
  'code,name,type,parent,role',
  '1,Assets,ASSET,,',
  '10,Cash,ASSET,1,cash.main',
  '12,Receivables,ASSET,1,ar.trade',
].join('\n');

const world = (
  options: { profile?: ChartProfile; inSetup?: boolean; seeded?: boolean } = {},
) => {
  const store = createInMemoryAccountsStore();
  const ledger = createFakeAccountLedger();
  const audit = createRecordingAccountsAudit();
  const chart = createChartOfAccounts({
    ...store,
    ledger,
    audit,
    profiles: createFixedChartProfiles(options.profile),
    gate: createFakeBusinessGate({
      openBranchIds: [TEST_BRANCH_1, TEST_BRANCH_2],
      inSetup: options.inSetup,
    }),
    newId: sequentialIds(0x7),
  });
  const stored = (scope: BusinessScope = SHOP): Promise<Account[]> =>
    store.unitOfWork.tenant(scope, () => store.accounts.list());
  return { store, ledger, audit, chart, stored };
};

type World = ReturnType<typeof world>;

/** A world whose shop already has the made-up chart. */
const seeded = async (
  options: Parameters<typeof world>[0] = {},
): Promise<World> => {
  const made = world(options);
  await made.store.unitOfWork.tenant(SHOP, () =>
    made.store.accounts.insertMany(createTestChart()),
  );
  return made;
};

const SEED = [...createTestChart()].sort(byCode);

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

/** The refusal left the chart, the ledger and the audit trail as they were. */
const expectNothingDone = async (
  made: World,
  before: Account[] = SEED,
): Promise<void> => {
  expect(await made.stored()).toEqual(before);
  expect(made.ledger.reclasses).toEqual([]);
  expect(made.audit.events).toEqual([]);
};

const at = (chart: Account[], accountId: string): Account =>
  chart.find((account) => account.id === accountId) as Account;

/** Every use case that changes something, asked by `actor`. */
const everyChange = (
  chart: ChartOfAccountsService,
  actor: Actor,
  actingBranchId?: string,
): [string, () => Promise<unknown>][] => [
  [
    'createChartFromTemplate',
    () => chart.createChartFromTemplate({ scope: SHOP, actor }),
  ],
  [
    'previewChartImport',
    () => chart.previewChartImport({ scope: SHOP, actor, csv: GOOD_CSV }),
  ],
  [
    'importChart',
    () => chart.importChart({ scope: SHOP, actor, csv: GOOD_CSV }),
  ],
  [
    'addAccount',
    () =>
      chart.addAccount({
        scope: SHOP,
        actor,
        actingBranchId,
        account: { code: '139', name: NAME, parentId: IDS.stock },
      }),
  ],
  [
    'changeAccount',
    () =>
      chart.changeAccount({
        scope: SHOP,
        actor,
        actingBranchId,
        accountId: IDS.stock,
        changes: { code: '138' },
      }),
  ],
  [
    'assignRole',
    () =>
      chart.assignRole({
        scope: SHOP,
        actor,
        role: 'inventory.goods',
        accountId: IDS.stock,
      }),
  ],
  [
    'archiveAccount',
    () =>
      chart.archiveAccount({
        scope: SHOP,
        actor,
        actingBranchId,
        accountId: IDS.stock,
      }),
  ],
  [
    'restoreAccount',
    () =>
      chart.restoreAccount({
        scope: SHOP,
        actor,
        actingBranchId,
        accountId: IDS.oldCosts,
      }),
  ],
  [
    'deleteAccount',
    () =>
      chart.deleteAccount({
        scope: SHOP,
        actor,
        actingBranchId,
        accountId: IDS.stock,
      }),
  ],
];

const CHANGES = [
  'createChartFromTemplate',
  'previewChartImport',
  'importChart',
  'addAccount',
  'changeAccount',
  'assignRole',
  'archiveAccount',
  'restoreAccount',
  'deleteAccount',
];

describe('the in-memory storage refuses what every storage refuses', () => {
  for (const testCase of accountRepositoryFailureConformance) {
    it.failing(testCase.name, () =>
      testCase.run(createInMemoryAccountsStore()),
    );
  }
});

describe('who may touch the chart', () => {
  it.failing.each(CHANGES)(
    '%s is refused to someone with no permission for it',
    async (name) => {
      for (const actor of [stranger, viewer]) {
        const made = await seeded();
        const action = everyChange(made.chart, actor).find(
          ([which]) => which === name,
        )?.[1] as () => Promise<unknown>;
        expect(await errorOf(action)).toBe(ACCOUNT_ERRORS.ACCESS_DENIED);
        await expectNothingDone(made);
      }
    },
  );

  it.failing(
    'listing is refused to someone who may not see the chart',
    async () => {
      const made = await seeded();
      expect(
        await errorOf(() =>
          made.chart.listAccounts({ scope: SHOP, actor: stranger }),
        ),
      ).toBe(ACCOUNT_ERRORS.ACCESS_DENIED);
    },
  );

  it.failing.each([
    [
      'accounts:create',
      [
        'changeAccount',
        'assignRole',
        'archiveAccount',
        'restoreAccount',
        'deleteAccount',
      ],
    ],
    [
      'accounts:update',
      [
        'createChartFromTemplate',
        'importChart',
        'addAccount',
        'archiveAccount',
        'restoreAccount',
        'deleteAccount',
      ],
    ],
    [
      'accounts:archive',
      [
        'createChartFromTemplate',
        'importChart',
        'addAccount',
        'changeAccount',
        'assignRole',
      ],
    ],
  ] as const)(
    'the permission %s does not stretch to the others',
    async (permission, refused) => {
      const actor: Actor = { ...stranger, permissions: [permission] };
      for (const name of refused) {
        const made = await seeded();
        const action = everyChange(made.chart, actor).find(
          ([which]) => which === name,
        )?.[1] as () => Promise<unknown>;
        expect([name, await errorOf(action)]).toEqual([
          name,
          ACCOUNT_ERRORS.ACCESS_DENIED,
        ]);
        await expectNothingDone(made);
      }
    },
  );

  it.failing.each([...CHANGES, 'listAccounts'])(
    '%s is refused to everyone but the owner while the business is being set up',
    async (name) => {
      const made = await seeded({ inSetup: true });
      const action =
        name === 'listAccounts'
          ? () => made.chart.listAccounts({ scope: SHOP, actor: accountant })
          : (everyChange(made.chart, accountant).find(
              ([which]) => which === name,
            )?.[1] as () => Promise<unknown>);
      expect(await errorOf(action)).toBe('TEST_BUSINESS_IN_SETUP');
      await expectNothingDone(made);
    },
  );

  it.failing(
    'one business’s chart cannot be changed through another business',
    async () => {
      const made = await seeded();
      for (const action of [
        () =>
          made.chart.changeAccount({
            scope: DEPOT,
            actor: owner,
            accountId: IDS.stock,
            changes: { code: '138' },
          }),
        () =>
          made.chart.archiveAccount({
            scope: DEPOT,
            actor: owner,
            accountId: IDS.stock,
          }),
        () =>
          made.chart.deleteAccount({
            scope: DEPOT,
            actor: owner,
            accountId: IDS.stock,
          }),
        () =>
          made.chart.assignRole({
            scope: DEPOT,
            actor: owner,
            role: 'inventory.goods',
            accountId: IDS.stock,
          }),
      ]) {
        expect(await errorOf(action)).toBe(ACCOUNT_ERRORS.ACCOUNT_NOT_FOUND);
      }
      expect(
        await errorOf(() =>
          made.chart.addAccount({
            scope: DEPOT,
            actor: owner,
            account: { code: '139', name: NAME, parentId: IDS.stock },
          }),
        ),
      ).toBe(ACCOUNT_ERRORS.PARENT_NOT_FOUND);
      expect(
        await made.chart.listAccounts({ scope: DEPOT, actor: owner }),
      ).toEqual([]);
      await expectNothingDone(made);
      expect(await made.stored(DEPOT)).toEqual([]);
    },
  );
});

describe('someone limited to branches', () => {
  it.failing.each([
    'addAccount',
    'changeAccount',
    'archiveAccount',
    'restoreAccount',
    'deleteAccount',
  ])(
    'cannot %s for the whole business, or for a branch that is not theirs',
    async (name) => {
      for (const actingBranchId of [undefined, TEST_BRANCH_1]) {
        const made = await seeded();
        const action = everyChange(
          made.chart,
          branchTwoManager,
          actingBranchId,
        ).find(([which]) => which === name)?.[1] as () => Promise<unknown>;
        expect(await errorOf(action)).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
        await expectNothingDone(made);
      }
    },
  );

  it.failing.each([
    'createChartFromTemplate',
    'previewChartImport',
    'importChart',
    'assignRole',
  ])('cannot %s: that is for the whole business', async (name) => {
    const made = await seeded();
    const action = everyChange(
      made.chart,
      branchTwoManager,
      TEST_BRANCH_2,
    ).find(([which]) => which === name)?.[1] as () => Promise<unknown>;
    expect(await errorOf(action)).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
    await expectNothingDone(made);
  });

  it.failing.each(['changeAccount', 'archiveAccount', 'deleteAccount'])(
    'cannot %s an account of the business, acting for their own branch',
    async (name) => {
      const made = await seeded();
      const action = everyChange(
        made.chart,
        branchTwoManager,
        TEST_BRANCH_2,
      ).find(([which]) => which === name)?.[1] as () => Promise<unknown>;
      expect(await errorOf(action)).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
      await expectNothingDone(made);
    },
  );

  it.failing(
    'cannot change, archive or delete another branch’s own account',
    async () => {
      const made = await seeded();
      const on = {
        scope: SHOP,
        actor: branchTwoManager,
        actingBranchId: TEST_BRANCH_2,
        accountId: IDS.akwaTill,
      };
      for (const action of [
        () => made.chart.changeAccount({ ...on, changes: { code: '109' } }),
        () => made.chart.archiveAccount(on),
        () => made.chart.deleteAccount(on),
      ]) {
        expect(await errorOf(action)).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
      }
      await expectNothingDone(made);
    },
  );

  it.failing('cannot restore an account of the business', async () => {
    const made = await seeded();
    expect(
      await errorOf(() =>
        made.chart.restoreAccount({
          scope: SHOP,
          actor: branchTwoManager,
          actingBranchId: TEST_BRANCH_2,
          accountId: IDS.oldCosts,
        }),
      ),
    ).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
    await expectNothingDone(made);
  });

  it.failing(
    'cannot add an account beneath one that is not open to branches',
    async () => {
      const made = await seeded();
      expect(
        await errorOf(() =>
          made.chart.addAccount({
            scope: SHOP,
            actor: branchTwoManager,
            actingBranchId: TEST_BRANCH_2,
            account: { code: '139', name: NAME, parentId: IDS.stock },
          }),
        ),
      ).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
      await expectNothingDone(made);
    },
  );

  it.failing(
    'cannot list the chart without naming a branch of theirs',
    async () => {
      const made = await seeded();
      for (const branchId of [undefined, null, TEST_BRANCH_1]) {
        expect(
          await errorOf(() =>
            made.chart.listAccounts({
              scope: SHOP,
              actor: branchTwoManager,
              branchId,
            }),
          ),
        ).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
      }
    },
  );

  it.failing('is never shown what its branch does not see', async () => {
    const made = await seeded();
    const seen = await made.chart.listAccounts({
      scope: SHOP,
      actor: branchTwoManager,
      branchId: TEST_BRANCH_2,
      includeArchived: true,
    });
    const codes = seen.map((account) => account.code);
    // Another branch's till, an account restricted to another branch, and
    // the accounts hidden from branches.
    for (const hidden of ['102', '61', '3', '31']) {
      expect(codes).not.toContain(hidden);
    }
    expect(codes).toContain('101');
  });

  it.failing(
    'nobody acts for a branch that is closed or is not the business’s',
    async () => {
      for (const actor of [
        owner,
        { ...accountant, branchIds: [BRANCH_CLOSED] },
      ]) {
        const made = await seeded();
        expect(
          await errorOf(() =>
            made.chart.addAccount({
              scope: SHOP,
              actor,
              actingBranchId: BRANCH_CLOSED,
              account: { code: '103', name: NAME, parentId: IDS.cash },
            }),
          ),
        ).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
        expect(
          await errorOf(() =>
            made.chart.listAccounts({
              scope: SHOP,
              actor,
              branchId: BRANCH_CLOSED,
            }),
          ),
        ).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
        await expectNothingDone(made);
      }
    },
  );
});

describe('a first chart', () => {
  it.failing(
    'is not made from the template when the business has one, even of a single account',
    async () => {
      const made = await seeded();
      expect(
        await errorOf(() =>
          made.chart.createChartFromTemplate({ scope: SHOP, actor: owner }),
        ),
      ).toBe(ACCOUNT_ERRORS.CHART_EXISTS);
      await expectNothingDone(made);
    },
  );

  it.failing('is not imported when the business has one', async () => {
    const made = await seeded();
    expect(
      await errorOf(() =>
        made.chart.importChart({ scope: SHOP, actor: owner, csv: GOOD_CSV }),
      ),
    ).toBe(ACCOUNT_ERRORS.CHART_EXISTS);
    await expectNothingDone(made);
  });

  it.failing(
    'is not made twice: the second request finds the first one’s chart',
    async () => {
      const made = world();
      await made.chart.createChartFromTemplate({ scope: SHOP, actor: owner });
      const first = await made.stored();
      expect(
        await errorOf(() =>
          made.chart.createChartFromTemplate({ scope: SHOP, actor: owner }),
        ),
      ).toBe(ACCOUNT_ERRORS.CHART_EXISTS);
      expect(
        await errorOf(() =>
          made.chart.importChart({ scope: SHOP, actor: owner, csv: GOOD_CSV }),
        ),
      ).toBe(ACCOUNT_ERRORS.CHART_EXISTS);
      expect(await made.stored()).toEqual(first);
      expect(made.audit.events).toHaveLength(1);
    },
  );

  it.failing(
    'is not made from a template that lacks a role the business’s products need',
    async () => {
      const made = world({
        profile: {
          ...TEST_CHART_PROFILE,
          requiredRoles: ['cash.main', 'vat.output'],
        },
      });
      expect(
        await errorOf(() =>
          made.chart.createChartFromTemplate({ scope: SHOP, actor: owner }),
        ),
      ).toBe(ACCOUNT_ERRORS.CHART_INVALID);
      await expectNothingDone(made, []);
    },
  );

  it.failing('is not made from a template that breaks a rule', async () => {
    const made = world({
      profile: {
        ...TEST_CHART_PROFILE,
        template: {
          ...TEST_CHART_TEMPLATE,
          accounts: [
            ...TEST_CHART_TEMPLATE.accounts,
            {
              code: '5',
              name: NAME,
              type: 'EXPENSE',
              subtype: 'GENERAL',
              parentCode: '1',
            },
          ],
        },
      },
    });
    expect(
      await errorOf(() =>
        made.chart.createChartFromTemplate({ scope: SHOP, actor: owner }),
      ),
    ).toBe(ACCOUNT_ERRORS.CHART_INVALID);
    await expectNothingDone(made, []);
  });

  it.failing.each([
    ['is not text', 42],
    ['is empty', ''],
    ['has no header this can read', 'a,b,c\n1,2,3'],
    ['has a header and no rows', 'code,name,type'],
  ])('is not imported from a file that %s', async (_what, csv) => {
    const made = world();
    for (const action of [
      () => made.chart.importChart({ scope: SHOP, actor: owner, csv }),
      () => made.chart.previewChartImport({ scope: SHOP, actor: owner, csv }),
    ]) {
      expect(await errorOf(action)).toBe(ACCOUNT_ERRORS.IMPORT_INVALID);
    }
    await expectNothingDone(made, []);
  });

  it.failing.each([
    [
      'a sub-account of another type than its parent',
      'code,name,type,parent,role\n1,Assets,ASSET,,\n10,Cash,ASSET,1,cash.main\n12,Receivables,ASSET,1,ar.trade\n13,Rent,EXPENSE,1,',
    ],
    [
      'a code against the country’s pattern',
      'code,name,type,parent,role\n1,Assets,ASSET,,\n10,Cash,ASSET,1,cash.main\n12,Receivables,ASSET,1,ar.trade\nA1,Other,ASSET,1,',
    ],
    [
      'a parent that is not in the file',
      'code,name,type,parent,role\n1,Assets,ASSET,,\n10,Cash,ASSET,1,cash.main\n12,Receivables,ASSET,9,ar.trade',
    ],
  ])(
    'is not imported, in whole or in part, from a file with %s',
    async (_what, csv) => {
      const made = world();
      expect(
        await errorOf(() =>
          made.chart.importChart({ scope: SHOP, actor: owner, csv }),
        ),
      ).toBe(ACCOUNT_ERRORS.IMPORT_INVALID);
      await expectNothingDone(made, []);
    },
  );

  it.failing(
    'is not imported while a role the business’s products need has no account',
    async () => {
      const made = world();
      const csv =
        'code,name,type,parent,role\n1,Assets,ASSET,,\n10,Cash,ASSET,1,cash.main\n12,Receivables,ASSET,1,';
      expect(
        await errorOf(() =>
          made.chart.importChart({ scope: SHOP, actor: owner, csv }),
        ),
      ).toBe(ACCOUNT_ERRORS.IMPORT_ROLES_UNMAPPED);
      await expectNothingDone(made, []);
    },
  );

  it.failing.each([
    ['a list', ['12']],
    ['text', 'ar.trade=12'],
    ['a role mapped to something that is not a code', { 'ar.trade': 12 }],
    ['a role mapped to a code the file does not have', { 'ar.trade': '99' }],
    ['a role that is not registered', { 'not.a.role': '12' }],
  ])(
    'is not imported with a mapping that is %s',
    async (_what, roleMapping) => {
      const made = world();
      expect(
        await errorOf(() =>
          made.chart.importChart({
            scope: SHOP,
            actor: owner,
            csv: GOOD_CSV,
            roleMapping,
          }),
        ),
      ).toBe(ACCOUNT_ERRORS.IMPORT_INVALID);
      await expectNothingDone(made, []);
    },
  );

  it.failing('a preview stores nothing', async () => {
    const made = world();
    await made.chart.previewChartImport({
      scope: SHOP,
      actor: owner,
      csv: GOOD_CSV,
    });
    await expectNothingDone(made, []);
  });
});

describe('adding an account', () => {
  const add = (
    made: World,
    account: Parameters<ChartOfAccountsService['addAccount']>[0]['account'],
    actor: Actor = owner,
  ) => made.chart.addAccount({ scope: SHOP, actor, account });

  it.failing.each([
    [
      'a code the chart has',
      { code: '12', parentId: IDS.stock },
      ACCOUNT_ERRORS.CODE_TAKEN,
    ],
    [
      'an archived account’s code',
      { code: '62', parentId: IDS.stock },
      ACCOUNT_ERRORS.CODE_TAKEN,
    ],
    [
      'a code against the country’s pattern',
      { code: 'A1', parentId: IDS.stock },
      ACCOUNT_ERRORS.CODE_PATTERN,
    ],
    [
      'a parent that does not exist',
      { code: '139', parentId: id(0xdead) },
      ACCOUNT_ERRORS.PARENT_NOT_FOUND,
    ],
    [
      'an archived parent',
      { code: '621', parentId: IDS.oldCosts },
      ACCOUNT_ERRORS.PARENT_ARCHIVED,
    ],
    [
      'another type than its parent',
      { code: '139', parentId: IDS.stock, type: 'EXPENSE' },
      ACCOUNT_ERRORS.TYPE_DIFFERS_FROM_PARENT,
    ],
    [
      'no type and no parent',
      { code: '2', parentId: null },
      ACCOUNT_ERRORS.TYPE_INVALID,
    ],
  ])(
    'is refused with %s, and nothing is stored',
    async (_what, input, code) => {
      const made = await seeded();
      expect(await errorOf(() => add(made, { name: NAME, ...input }))).toBe(
        code,
      );
      await expectNothingDone(made);
    },
  );

  it.failing(
    'is refused beneath an account the ledger has postings on, unless it takes them over',
    async () => {
      const made = await seeded();
      made.ledger.posted(IDS.stock);
      expect(
        await errorOf(() =>
          add(made, { code: '139', name: NAME, parentId: IDS.stock }),
        ),
      ).toBe(ACCOUNT_ERRORS.PARENT_NEEDS_HEIR);
      await expectNothingDone(made);
    },
  );

  it.failing(
    'is refused beneath an account that holds a role, unless it takes the role over',
    async () => {
      const made = await seeded();
      expect(
        await errorOf(() =>
          add(made, { code: '121', name: NAME, parentId: IDS.receivables }),
        ),
      ).toBe(ACCOUNT_ERRORS.PARENT_NEEDS_HEIR);
      await expectNothingDone(made);
    },
  );

  it.failing(
    'cannot take over a parent that already has sub-accounts',
    async () => {
      const made = await seeded();
      made.ledger.posted(IDS.expenses);
      expect(
        await errorOf(() =>
          add(made, {
            code: '63',
            name: NAME,
            parentId: IDS.expenses,
            takesOverParent: true,
          }),
        ),
      ).toBe(ACCOUNT_ERRORS.HEIR_NOT_NEEDED);
      await expectNothingDone(made);
    },
  );

  it.failing(
    'leaves nothing behind when the ledger refuses the reclass journal',
    async () => {
      const made = await seeded();
      made.ledger.posted(IDS.receivables);
      made.ledger.failNextReclass();
      expect(
        await errorOf(() =>
          add(made, {
            code: '121',
            name: NAME,
            parentId: IDS.receivables,
            takesOverParent: true,
          }),
        ),
      ).toBe('TEST_LEDGER_REFUSED');
      // No sub-account, the parent still postable, the role still on it.
      await expectNothingDone(made);
      expect(at(await made.stored(), IDS.receivables)).toMatchObject({
        isPostable: true,
        systemRole: 'ar.trade',
        version: 1,
      });
    },
  );

  it.failing(
    'asks the ledger for one reclass, from the parent to the heir, and only when the parent has postings',
    async () => {
      const made = await seeded();
      made.ledger.posted(IDS.stock);
      const { account } = await add(made, {
        code: '139',
        name: NAME,
        parentId: IDS.stock,
        takesOverParent: true,
      });
      expect(made.ledger.reclasses).toEqual([
        {
          fromAccountId: IDS.stock,
          toAccountId: account.id,
          actorUserId: owner.userId,
          idempotencyKey: `core:account:${account.id}:takeover`,
        },
      ]);

      // A parent that only holds a role has no balance to move.
      await add(made, {
        code: '121',
        name: NAME,
        parentId: IDS.receivables,
        takesOverParent: true,
      });
      expect(made.ledger.reclasses).toHaveLength(1);
    },
  );

  it.failing(
    'never leaves a role on two accounts, or on none, when it is taken over',
    async () => {
      const made = await seeded();
      await add(made, {
        code: '121',
        name: NAME,
        parentId: IDS.receivables,
        takesOverParent: true,
      });
      const holders = (await made.stored()).filter(
        (account) => account.systemRole === 'ar.trade',
      );
      expect(
        holders.map((account) => [account.code, account.isPostable]),
      ).toEqual([['121', true]]);
    },
  );

  it.failing.each([
    ['a branch the business does not have', [id(0xbb07)]],
    ['a closed branch', [TEST_BRANCH_1, BRANCH_CLOSED]],
  ])('cannot be restricted to %s', async (_what, allowedBranchIds) => {
    const made = await seeded();
    expect(
      await errorOf(() =>
        add(made, {
          code: '139',
          name: NAME,
          parentId: IDS.stock,
          branchPolicy: 'BRANCH_RESTRICTED',
          allowedBranchIds,
        }),
      ),
    ).toBe(ACCOUNT_ERRORS.BRANCH_POLICY_INVALID);
    await expectNothingDone(made);
  });

  it.failing(
    'leaves nothing behind when the change cannot be recorded',
    async () => {
      const made = await seeded();
      made.audit.record = async () => {
        throw new Error('the audit log is down');
      };
      await expect(
        add(made, { code: '139', name: NAME, parentId: IDS.stock }),
      ).rejects.toThrow('the audit log is down');
      expect(await made.stored()).toEqual(SEED);
    },
  );
});

describe('changing an account', () => {
  const change = (
    made: World,
    accountId: string,
    changes: Parameters<ChartOfAccountsService['changeAccount']>[0]['changes'],
    expectedVersion?: number,
  ) =>
    made.chart.changeAccount({
      scope: SHOP,
      actor: accountant,
      accountId,
      changes,
      expectedVersion,
    });

  it.failing.each([
    [
      'an account that does not exist',
      id(0xdead),
      { code: '138' },
      ACCOUNT_ERRORS.ACCOUNT_NOT_FOUND,
    ],
    [
      'a code another account has',
      IDS.stock,
      { code: '12' },
      ACCOUNT_ERRORS.CODE_TAKEN,
    ],
    [
      'a code against the country’s pattern',
      IDS.stock,
      { code: 'A1' },
      ACCOUNT_ERRORS.CODE_PATTERN,
    ],
    ['another type', IDS.stock, { type: 'EXPENSE' }, ACCOUNT_ERRORS.TYPE_FIXED],
    [
      'a new code for a locked account',
      IDS.bank,
      { code: '119' },
      ACCOUNT_ERRORS.LOCKED,
    ],
    [
      'an archived account',
      IDS.oldCosts,
      { code: '69' },
      ACCOUNT_ERRORS.ARCHIVED,
    ],
    [
      'a restriction to a branch the business does not have',
      IDS.stock,
      { branchPolicy: 'BRANCH_RESTRICTED', allowedBranchIds: [id(0xbb07)] },
      ACCOUNT_ERRORS.BRANCH_POLICY_INVALID,
    ],
    [
      'closing an account branches have sub-accounts beneath',
      IDS.cash,
      { branchPolicy: 'INHERIT' },
      ACCOUNT_ERRORS.BRANCH_POLICY_IN_USE,
    ],
  ])(
    'is refused for %s, and nothing changes',
    async (_what, accountId, changes, code) => {
      const made = await seeded();
      expect(await errorOf(() => change(made, accountId, changes))).toBe(code);
      await expectNothingDone(made);
    },
  );

  it.failing(
    'cannot change the currency of an account the ledger has postings on',
    async () => {
      const made = await seeded();
      made.ledger.posted(IDS.stock);
      expect(
        await errorOf(() => change(made, IDS.stock, { currency: 'XTS' })),
      ).toBe(ACCOUNT_ERRORS.CURRENCY_FIXED);
      await expectNothingDone(made);
    },
  );

  it.failing(
    'is refused when the account moved on since the person read it',
    async () => {
      const made = await seeded();
      await change(made, IDS.stock, { code: '138' }, 1);
      const after = await made.stored();
      expect(
        await errorOf(() => change(made, IDS.stock, { code: '137' }, 1)),
      ).toBe(ACCOUNT_ERRORS.CHANGED_MEANWHILE);
      expect(await made.stored()).toEqual(after);
      expect(made.audit.events).toHaveLength(1);
    },
  );

  it.failing(
    'writes and records nothing when what is asked is what is there',
    async () => {
      const made = await seeded();
      const stock = await change(made, IDS.stock, {
        code: '13',
        name: localizedText('Stock', 'Stocks'),
      });
      expect(stock.version).toBe(1);
      await expectNothingDone(made);
    },
  );
});

describe('moving a role', () => {
  const assign = (made: World, role: unknown, accountId: string | null) =>
    made.chart.assignRole({ scope: SHOP, actor: accountant, role, accountId });

  it.failing.each([
    [
      'a role that is not registered',
      'not.a.role',
      IDS.stock,
      ACCOUNT_ERRORS.ROLE_UNKNOWN,
    ],
    [
      'an account that does not exist',
      'inventory.goods',
      id(0xdead),
      ACCOUNT_ERRORS.ACCOUNT_NOT_FOUND,
    ],
    [
      'a role on a locked account',
      'bank.main',
      IDS.stock,
      ACCOUNT_ERRORS.ROLE_LOCKED,
    ],
    [
      'taking off a role the products need',
      'ar.trade',
      null,
      ACCOUNT_ERRORS.ROLE_REQUIRED,
    ],
    [
      'an account with sub-accounts',
      'inventory.goods',
      IDS.expenses,
      ACCOUNT_ERRORS.ROLE_NEEDS_POSTABLE,
    ],
    [
      'an archived account',
      'inventory.goods',
      IDS.oldCosts,
      ACCOUNT_ERRORS.ROLE_NEEDS_POSTABLE,
    ],
    [
      'a branch’s own account',
      'inventory.goods',
      IDS.akwaTill,
      ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED,
    ],
    [
      'an account that already holds another role',
      'inventory.goods',
      IDS.receivables,
      ACCOUNT_ERRORS.HOLDS_ROLE,
    ],
  ])(
    'is refused for %s, and nothing changes',
    async (_what, role, accountId, code) => {
      const made = await seeded();
      expect(await errorOf(() => assign(made, role, accountId))).toBe(code);
      await expectNothingDone(made);
    },
  );

  it.failing('never leaves the role on two accounts, or on none', async () => {
    const made = await seeded();
    await assign(made, 'ar.trade', IDS.stock);
    expect(
      (await made.stored())
        .filter((account) => account.systemRole === 'ar.trade')
        .map((account) => account.code),
    ).toEqual(['13']);
  });
});

describe('archiving, restoring and deleting', () => {
  const on = (accountId: string, expectedVersion?: number) => ({
    scope: SHOP,
    actor: accountant,
    accountId,
    expectedVersion,
  });

  it.failing(
    'does not archive an account the ledger says still has a balance',
    async () => {
      const made = await seeded();
      made.ledger.posted(IDS.stock, { balanceIsZero: false });
      expect(
        await errorOf(() => made.chart.archiveAccount(on(IDS.stock))),
      ).toBe(ACCOUNT_ERRORS.BALANCE_NOT_ZERO);
      await expectNothingDone(made);
    },
  );

  it.failing.each([
    [
      'an account that holds a role',
      IDS.receivables,
      ACCOUNT_ERRORS.HOLDS_ROLE,
    ],
    ['a locked account', IDS.bank, ACCOUNT_ERRORS.LOCKED],
    [
      'an account with active sub-accounts',
      IDS.expenses,
      ACCOUNT_ERRORS.HAS_CHILDREN,
    ],
    [
      'an account that does not exist',
      id(0xdead),
      ACCOUNT_ERRORS.ACCOUNT_NOT_FOUND,
    ],
  ])('does not archive or delete %s', async (_what, accountId, code) => {
    const made = await seeded();
    expect(await errorOf(() => made.chart.archiveAccount(on(accountId)))).toBe(
      code,
    );
    expect(await errorOf(() => made.chart.deleteAccount(on(accountId)))).toBe(
      code,
    );
    await expectNothingDone(made);
  });

  it.failing(
    'never deletes an account the ledger has postings on, even at a zero balance',
    async () => {
      const made = await seeded();
      made.ledger.posted(IDS.stock, { balanceIsZero: true });
      expect(await errorOf(() => made.chart.deleteAccount(on(IDS.stock)))).toBe(
        ACCOUNT_ERRORS.HAS_POSTINGS,
      );
      await expectNothingDone(made);
    },
  );

  it.failing(
    'does not delete an account that still has archived sub-accounts',
    async () => {
      const made = await seeded();
      await made.chart.archiveAccount(on(IDS.rent));
      const before = await made.stored();
      expect(
        await errorOf(() => made.chart.deleteAccount(on(IDS.expenses))),
      ).toBe(ACCOUNT_ERRORS.HAS_CHILDREN);
      expect(await made.stored()).toEqual(before);
    },
  );

  it.failing(
    'does not restore a sub-account beneath a parent that came into use on its own',
    async () => {
      const made = await seeded();
      await made.chart.archiveAccount(on(IDS.rent));
      // Expenses is a leaf again, and has been posted to since.
      made.ledger.posted(IDS.expenses);
      const before = await made.stored();
      expect(await errorOf(() => made.chart.restoreAccount(on(IDS.rent)))).toBe(
        ACCOUNT_ERRORS.PARENT_NEEDS_HEIR,
      );
      expect(await made.stored()).toEqual(before);
    },
  );

  it.failing.each([
    'archiveAccount',
    'restoreAccount',
    'deleteAccount',
  ] as const)(
    '%s is refused when the account moved on since the person read it',
    async (name) => {
      const made = await seeded();
      const accountId = name === 'restoreAccount' ? IDS.oldCosts : IDS.stock;
      expect(await errorOf(() => made.chart[name](on(accountId, 7)))).toBe(
        ACCOUNT_ERRORS.CHANGED_MEANWHILE,
      );
      await expectNothingDone(made);
    },
  );
});

describe('the audit trail of a chart', () => {
  it.failing('records codes and choices, never a name', async () => {
    const made = await seeded();
    const { account } = await made.chart.addAccount({
      scope: SHOP,
      actor: owner,
      account: { code: '139', name: NAME, parentId: IDS.stock },
    });
    await made.chart.changeAccount({
      scope: SHOP,
      actor: owner,
      accountId: account.id,
      changes: { name: localizedText('Float', 'Fond de caisse') },
    });
    const written = JSON.stringify(made.audit.events);
    for (const text of ['Petty', 'Petite', 'Float', 'Fond']) {
      expect(written).not.toContain(text);
    }
    expect(made.audit.events.map((event) => event.scope)).toEqual([SHOP, SHOP]);
  });
});
