import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
  TEST_CHART_TEMPLATE,
  createTestChart,
  findChartIssues,
  type Account,
} from '@hk/core/accounts/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { localizedText } from '@hk/platform/universal';
import { CHART_USE_CASES, createChartOfAccounts } from './chart-of-accounts';
import {
  CHART_PARITY_TRANSCRIPT,
  accountRepositoryConformance,
  runChartParityScenario,
} from './conformance';
import {
  createFakeAccountLedger,
  createFakeBusinessGate,
  createFixedChartProfiles,
  createInMemoryAccountsStore,
  createRecordingAccountsAudit,
} from './in-memory';
import type { Actor, BusinessScope } from './ports';

/**
 * What the use cases of a chart of accounts do when asked for something
 * allowed. The refusals are in chart.failure.spec.ts.
 *
 * Every name, file and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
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
const branchTwoManager: Actor = { ...accountant, branchIds: [TEST_BRANCH_2] };
const NAME = localizedText('Petty cash', 'Petite caisse');

const world = () => {
  const store = createInMemoryAccountsStore();
  const ledger = createFakeAccountLedger();
  const audit = createRecordingAccountsAudit();
  const chart = createChartOfAccounts({
    ...store,
    ledger,
    audit,
    profiles: createFixedChartProfiles(),
    gate: createFakeBusinessGate({
      openBranchIds: [TEST_BRANCH_1, TEST_BRANCH_2],
    }),
    newId: sequentialIds(0x7),
  });
  const stored = (): Promise<Account[]> =>
    store.unitOfWork.tenant(SHOP, () => store.accounts.list());
  return { store, ledger, audit, chart, stored };
};

const seeded = async () => {
  const made = world();
  await made.store.unitOfWork.tenant(SHOP, () =>
    made.store.accounts.insertMany(createTestChart()),
  );
  return made;
};

const at = (chart: Account[], accountId: string): Account =>
  chart.find((account) => account.id === accountId) as Account;

const byCodeOf = (chart: Account[], code: string): Account =>
  chart.find((account) => account.code === code) as Account;

describe('the in-memory storage', () => {
  for (const testCase of accountRepositoryConformance) {
    it(testCase.name, () => testCase.run(createInMemoryAccountsStore()));
  }

  it('runs the offline use case to the same result as every other storage', async () => {
    expect(await runChartParityScenario(createInMemoryAccountsStore())).toEqual(
      CHART_PARITY_TRANSCRIPT,
    );
  });
});

describe('the use cases', () => {
  it('each say whether they run offline, and only listing does', () => {
    expect(
      Object.entries(CHART_USE_CASES)
        .filter(([, useCase]) => useCase.offline)
        .map(([name]) => name),
    ).toEqual(['listAccounts']);
    for (const useCase of Object.values(CHART_USE_CASES)) {
      expect(useCase.name).toMatch(/^core\.accounts\.[a-z_]+$/);
    }
  });
});

describe('a first chart', () => {
  it('is made from the country’s template, sound and with every role the products need', async () => {
    const made = world();
    const chart = await made.chart.createChartFromTemplate({
      scope: SHOP,
      actor: owner,
    });
    expect(chart.map((account) => account.code)).toEqual(
      TEST_CHART_TEMPLATE.accounts.map((account) => account.code).sort(),
    );
    expect(findChartIssues(chart)).toEqual([]);
    expect(await made.stored()).toEqual(chart);
    expect(made.audit.events).toEqual([
      {
        scope: SHOP,
        actorUserId: owner.userId,
        action: 'create',
        entityType: 'core.chart',
        entityId: SHOP.businessId,
        details: {
          source: 'template:test.standard',
          accounts: TEST_CHART_TEMPLATE.accounts.length,
        },
      },
    ]);
  });

  it('is imported from a file once every needed role is mapped', async () => {
    const made = world();
    const csv = [
      'code;name_en;name_fr;type;parent;role',
      '1;Assets;Actifs;ASSET;;',
      '101;Till;Caisse;ASSET;1;cash.main',
      '12;Receivables;Clients;ASSET;1;',
    ].join('\n');

    const preview = await made.chart.previewChartImport({
      scope: SHOP,
      actor: accountant,
      csv,
    });
    const row = (
      code: string,
      en: string,
      fr: string,
      parentCode: string | null,
      role: string | null,
      isPostable: boolean,
    ) => ({
      code,
      name: { en, fr },
      type: 'ASSET',
      parentCode,
      role,
      isPostable,
    });
    expect(preview).toEqual({
      accounts: 3,
      // What a person chooses from to map a role, in the file's order.
      rows: [
        row('1', 'Assets', 'Actifs', null, null, false),
        row('101', 'Till', 'Caisse', '1', 'cash.main', true),
        row('12', 'Receivables', 'Clients', '1', null, true),
      ],
      unmappedRoles: ['ar.trade'],
      // The template uses code 12 for receivables.
      suggestedMapping: { 'ar.trade': '12' },
    });

    const chart = await made.chart.importChart({
      scope: SHOP,
      actor: accountant,
      csv,
      roleMapping: preview.suggestedMapping,
    });
    expect(
      chart.map((account) => [
        account.code,
        account.systemRole,
        account.locked,
      ]),
    ).toEqual([
      ['1', null, false],
      ['101', 'cash.main', false],
      ['12', 'ar.trade', false],
    ]);
    expect(byCodeOf(chart, '12').name).toEqual(
      localizedText('Receivables', 'Clients'),
    );
    expect(findChartIssues(chart)).toEqual([]);
    expect(made.audit.events[0]?.details).toEqual({
      source: 'import',
      accounts: 3,
    });
  });
});

describe('adding an account', () => {
  it('stores the account and turns its parent into one that is not posted to', async () => {
    const made = await seeded();
    const { account, takeover } = await made.chart.addAccount({
      scope: SHOP,
      actor: accountant,
      account: { code: '139', name: NAME, parentId: IDS.stock },
    });
    expect(takeover).toBeNull();
    const after = await made.stored();
    expect(at(after, account.id)).toEqual(account);
    expect(account).toMatchObject({
      code: '139',
      type: 'ASSET',
      subtype: 'INVENTORY',
      version: 1,
    });
    expect(at(after, IDS.stock)).toMatchObject({
      isPostable: false,
      version: 2,
    });
    expect(findChartIssues(after)).toEqual([]);
    expect(made.ledger.reclasses).toEqual([]);
    expect(made.audit.events).toEqual([
      {
        scope: SHOP,
        actorUserId: accountant.userId,
        action: 'create',
        entityType: 'core.account',
        entityId: account.id,
        details: {
          code: '139',
          parentId: IDS.stock,
          branchId: null,
          tookOverRole: null,
          reclassed: false,
        },
      },
    ]);
  });

  it('hands a parent in use to its first sub-account: the role, and the balance by a reclass', async () => {
    const made = await seeded();
    made.ledger.posted(IDS.receivables);
    const { account, takeover } = await made.chart.addAccount({
      scope: SHOP,
      actor: owner,
      account: {
        code: '121',
        name: NAME,
        parentId: IDS.receivables,
        takesOverParent: true,
      },
    });
    expect(takeover).toEqual({
      fromAccountId: IDS.receivables,
      toAccountId: account.id,
      role: 'ar.trade',
      reclassBalance: true,
    });
    const after = await made.stored();
    expect(at(after, account.id)).toMatchObject({
      systemRole: 'ar.trade',
      isPostable: true,
    });
    expect(at(after, IDS.receivables)).toMatchObject({
      systemRole: null,
      isPostable: false,
    });
    expect(findChartIssues(after)).toEqual([]);
    expect(made.ledger.reclasses).toHaveLength(1);
    expect(made.audit.events[0]?.details).toMatchObject({
      tookOverRole: 'ar.trade',
      reclassed: true,
    });

    // A second sub-account is then added freely.
    const second = await made.chart.addAccount({
      scope: SHOP,
      actor: owner,
      account: { code: '122', name: NAME, parentId: IDS.receivables },
    });
    expect(second.takeover).toBeNull();
    expect(made.ledger.reclasses).toHaveLength(1);
  });

  it('gives a branch its own account beneath one open to it', async () => {
    const made = await seeded();
    const { account } = await made.chart.addAccount({
      scope: SHOP,
      actor: branchTwoManager,
      actingBranchId: TEST_BRANCH_2,
      account: { code: '103', name: NAME, parentId: IDS.cash },
    });
    expect(account.ownerBranchId).toBe(TEST_BRANCH_2);
    expect(findChartIssues(await made.stored())).toEqual([]);

    // Which that branch may then change, archive and delete.
    const renamed = await made.chart.changeAccount({
      scope: SHOP,
      actor: branchTwoManager,
      actingBranchId: TEST_BRANCH_2,
      accountId: account.id,
      changes: { code: '104' },
    });
    expect(renamed).toMatchObject({ code: '104', version: 2 });
    await made.chart.deleteAccount({
      scope: SHOP,
      actor: branchTwoManager,
      actingBranchId: TEST_BRANCH_2,
      accountId: account.id,
    });
    expect((await made.stored()).map((item) => item.id)).not.toContain(
      account.id,
    );
  });

  it('can restrict an account to open branches of the business', async () => {
    const made = await seeded();
    const { account } = await made.chart.addAccount({
      scope: SHOP,
      actor: owner,
      account: {
        code: '139',
        name: NAME,
        parentId: IDS.stock,
        branchPolicy: 'BRANCH_RESTRICTED',
        allowedBranchIds: [TEST_BRANCH_2],
      },
    });
    expect(account.allowedBranchIds).toEqual([TEST_BRANCH_2]);
  });
});

describe('changing an account', () => {
  it('saves the change at the next version and records which fields moved', async () => {
    const made = await seeded();
    const changed = await made.chart.changeAccount({
      scope: SHOP,
      actor: accountant,
      accountId: IDS.receivables,
      expectedVersion: 1,
      changes: { code: '4110', name: localizedText('Customers', 'Clients') },
    });
    expect(changed).toMatchObject({
      code: '4110',
      // Renumbering does not touch the role: postings still find it.
      systemRole: 'ar.trade',
      version: 2,
    });
    expect(at(await made.stored(), IDS.receivables)).toEqual(changed);
    expect(made.audit.events[0]).toMatchObject({
      action: 'update',
      entityId: IDS.receivables,
      details: { code: '4110', fields: ['code', 'name'] },
    });
  });

  it('keeps a restriction’s branches that have since closed, and checks only new ones', async () => {
    const made = await seeded();
    const closed = id(0xbb09);
    await made.store.unitOfWork.tenant(SHOP, () =>
      made.store.accounts.update({
        ...at(createTestChart(), IDS.rent),
        allowedBranchIds: [closed],
      }),
    );
    const changed = await made.chart.changeAccount({
      scope: SHOP,
      actor: owner,
      accountId: IDS.rent,
      changes: { allowedBranchIds: [closed, TEST_BRANCH_2] },
    });
    expect(changed.allowedBranchIds).toEqual([closed, TEST_BRANCH_2]);
  });
});

describe('moving a role', () => {
  it('takes it from the account that held it and gives it to the other', async () => {
    const made = await seeded();
    const moved = await made.chart.assignRole({
      scope: SHOP,
      actor: accountant,
      role: 'ar.trade',
      accountId: IDS.stock,
    });
    expect(moved.previous).toMatchObject({
      id: IDS.receivables,
      systemRole: null,
      version: 2,
    });
    expect(moved.holder).toMatchObject({
      id: IDS.stock,
      systemRole: 'ar.trade',
      version: 2,
    });
    expect(findChartIssues(await made.stored())).toEqual([]);
    expect(made.audit.events[0]?.details).toEqual({
      role: 'ar.trade',
      from: '12',
      to: '13',
    });
  });

  it('does and records nothing when the account already holds it', async () => {
    const made = await seeded();
    expect(
      await made.chart.assignRole({
        scope: SHOP,
        actor: accountant,
        role: 'ar.trade',
        accountId: IDS.receivables,
      }),
    ).toEqual({ previous: null, holder: null });
    expect(made.audit.events).toEqual([]);
  });
});

describe('archiving, restoring and deleting', () => {
  const on = (accountId: string) => ({
    scope: SHOP,
    actor: accountant,
    accountId,
  });

  it('archives a parent’s last sub-account and makes the parent postable again, then back', async () => {
    const made = await seeded();
    const archived = await made.chart.archiveAccount(on(IDS.rent));
    expect(archived).toMatchObject({ status: 'ARCHIVED', isPostable: false });
    let after = await made.stored();
    expect(at(after, IDS.expenses).isPostable).toBe(true);
    expect(findChartIssues(after)).toEqual([]);

    const restored = await made.chart.restoreAccount(on(IDS.rent));
    expect(restored).toMatchObject({ status: 'ACTIVE', isPostable: true });
    after = await made.stored();
    expect(at(after, IDS.expenses).isPostable).toBe(false);
    expect(findChartIssues(after)).toEqual([]);
    expect(made.audit.events.map((event) => event.details['status'])).toEqual([
      'ARCHIVED',
      'ACTIVE',
    ]);
  });

  it('archives an account the ledger says is at zero', async () => {
    const made = await seeded();
    made.ledger.posted(IDS.stock, { balanceIsZero: true });
    expect((await made.chart.archiveAccount(on(IDS.stock))).status).toBe(
      'ARCHIVED',
    );
  });

  it('does and records nothing when an archived account is archived again', async () => {
    const made = await seeded();
    const again = await made.chart.archiveAccount(on(IDS.oldCosts));
    expect(again.version).toBe(1);
    expect(made.audit.events).toEqual([]);
  });

  it('deletes an account that was never used, for good', async () => {
    const made = await seeded();
    await made.chart.deleteAccount(on(IDS.stock));
    const after = await made.stored();
    expect(after.map((account) => account.id)).not.toContain(IDS.stock);
    expect(findChartIssues(after)).toEqual([]);
    expect(made.audit.events).toEqual([
      expect.objectContaining({
        action: 'delete',
        entityId: IDS.stock,
        details: { code: '13' },
      }),
    ]);
  });
});

describe('listing the chart', () => {
  it('gives the active accounts by code, and the archived ones when asked', async () => {
    const made = await seeded();
    const active = await made.chart.listAccounts({ scope: SHOP, actor: owner });
    expect(active.map((account) => account.code)).toEqual(
      createTestChart()
        .filter((account) => account.status === 'ACTIVE')
        .map((account) => account.code)
        .sort(),
    );
    expect(
      await made.chart.listAccounts({
        scope: SHOP,
        actor: owner,
        includeArchived: true,
      }),
    ).toHaveLength(createTestChart().length);
  });

  it('gives a branch what that branch sees', async () => {
    const made = await seeded();
    const seen = await made.chart.listAccounts({
      scope: SHOP,
      actor: { ...branchTwoManager, branchIds: [TEST_BRANCH_1] },
      branchId: TEST_BRANCH_1,
    });
    expect(seen.map((account) => account.code)).toEqual([
      '1',
      '10',
      '101',
      '102',
      '11',
      '12',
      '13',
      '4',
      '6',
      '61',
    ]);
  });
});
