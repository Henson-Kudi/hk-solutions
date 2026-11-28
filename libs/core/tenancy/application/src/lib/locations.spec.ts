import {
  TENANCY_ERRORS,
  TEST_PACK_COUNTRIES,
  createTestBusinessPack,
  type Branch,
} from '@hk/core/tenancy/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { FixedClock, isDomainError, ok } from '@hk/platform/universal';
import { createBusinesses, type BusinessesService } from './businesses';
import type { Actor } from './entry';
import {
  createInMemoryTenancyStore,
  createRecordingBusinessAccess,
  createRecordingTenancyAudit,
  type InMemoryTenancyStore,
} from './in-memory';
import {
  branchRepositoryConformance,
  warehouseRepositoryConformance,
} from './location-conformance';
import {
  LOCATION_USE_CASES,
  createLocations,
  type LocationsService,
} from './locations';
import type { BusinessScope } from './ports';

// Every name, number and id in this file is invented.

const START = '2026-11-28T09:00:00.000Z';
const ADA = '018f0000-0000-7000-8000-0000000000a1';
const BEN = '018f0000-0000-7000-8000-0000000000a2';

const VALID = {
  country: TEST_PACK_COUNTRIES[0] as string,
  name: 'Ada Shop',
  legalForm: 'ltd',
  registration: { tax_id: '123456', regime: 'small' },
} as const;

const failure = async (action: () => Promise<unknown>) => {
  try {
    await action();
  } catch (error) {
    if (isDomainError(error)) return error;
    throw error;
  }
  throw new Error('nothing was thrown');
};

const codeOf = async (action: () => Promise<unknown>): Promise<string> =>
  (await failure(action)).code;

const owner: Actor = { userId: ADA, isOwner: true, permissions: [] };
const member = (
  permissions: readonly string[] = [],
  branchIds: readonly string[] | null = null,
): Actor => ({ userId: BEN, isOwner: false, permissions, branchIds });

describe('location storage in memory', () => {
  describe('BranchRepository conformance', () => {
    for (const testCase of branchRepositoryConformance) {
      it(testCase.name, () => testCase.run(createInMemoryTenancyStore()));
    }
  });

  describe('WarehouseRepository conformance', () => {
    for (const testCase of warehouseRepositoryConformance) {
      it(testCase.name, () => testCase.run(createInMemoryTenancyStore()));
    }
  });
});

describe('branches and warehouses', () => {
  let store: InMemoryTenancyStore;
  let audit: ReturnType<typeof createRecordingTenancyAudit>;
  let clock: FixedClock;
  let businesses: BusinessesService;
  let locations: LocationsService;
  let scope: BusinessScope;
  let main: Branch;

  const as = (actor: Actor = owner) => ({ scope, actor });

  const branch = (name: string, code: string) =>
    locations.createBranch({ ...as(), name, code });

  const warehouse = (branchId: string, name: string, code: string) =>
    locations.createWarehouse({ ...as(), branchId, name, code });

  /** Creates a business with its set-up finished. Returns its scope and main branch. */
  const openBusiness = async (userId: string = ADA) => {
    const created = await businesses.createBusiness({ ...VALID, userId });
    const createdScope = {
      tenantId: created.business.tenantId,
      businessId: created.business.id,
    };
    const actor = { ...owner, userId };
    for (const step of ['chart', 'products']) {
      await businesses.completeSetupStep({ scope: createdScope, actor, step });
    }
    return { scope: createdScope, main: created.mainBranch };
  };

  beforeEach(async () => {
    store = createInMemoryTenancyStore();
    audit = createRecordingTenancyAudit();
    clock = new FixedClock(START);
    const newId = sequentialIds(12);
    businesses = createBusinesses({
      tenants: store.tenants,
      businesses: store.businesses,
      branches: store.branches,
      unitOfWork: store.unitOfWork,
      packs: { find: () => ok(createTestBusinessPack()) },
      access: createRecordingBusinessAccess(),
      audit,
      clock,
      newId,
    });
    locations = createLocations({
      businesses: store.businesses,
      branches: store.branches,
      warehouses: store.warehouses,
      unitOfWork: store.unitOfWork,
      audit,
      clock,
      newId,
    });
    ({ scope, main } = await openBusiness());
    audit.events.length = 0;
  });

  it('declares that no location use case runs offline', () => {
    for (const useCase of Object.values(LOCATION_USE_CASES)) {
      expect(useCase.offline).toBe(false);
      expect(useCase.name).toMatch(/^core\.tenancy\.[a-z_]+$/);
    }
    expect(Object.keys(LOCATION_USE_CASES)).toHaveLength(11);
  });

  describe('a new business', () => {
    it('has a main branch from the moment it is created', async () => {
      expect(main).toEqual({
        id: main.id,
        name: 'Main',
        code: 'MAIN',
        isMain: true,
        status: 'active',
        createdAt: START,
        version: 1,
      });
      expect(await locations.listBranches(as())).toEqual([main]);
    });

    it('can name its main branch', async () => {
      const created = await businesses.createBusiness({
        ...VALID,
        userId: BEN,
        mainBranchName: ' Head  office ',
      });
      expect(created.mainBranch).toMatchObject({
        name: 'Head office',
        code: 'MAIN',
        isMain: true,
      });
    });

    it('is not created when the main branch’s name is not one', async () => {
      expect(
        await codeOf(() =>
          businesses.createBusiness({
            ...VALID,
            userId: BEN,
            mainBranchName: 'x',
          }),
        ),
      ).toBe(TENANCY_ERRORS.NAME_INVALID);
      expect(
        await store.unitOfWork.system(() => store.tenants.countOwnedBy(BEN)),
      ).toBe(0);
    });

    it('keeps its branches to its owner while it is being set up', async () => {
      const created = await businesses.createBusiness({
        ...VALID,
        userId: BEN,
      });
      const inSetup = {
        tenantId: created.business.tenantId,
        businessId: created.business.id,
      };
      const everything = ['branches:manage', 'warehouses:manage'];
      for (const attempt of [
        () => locations.listBranches({ scope: inSetup, actor: member() }),
        () =>
          locations.openBranch({
            scope: inSetup,
            actor: member(everything),
            branchId: created.mainBranch.id,
          }),
        () =>
          locations.createBranch({
            scope: inSetup,
            actor: member(everything),
            name: 'Akwa',
            code: 'AKW',
          }),
        () => locations.listWarehouses({ scope: inSetup, actor: member() }),
      ]) {
        expect(await codeOf(attempt)).toBe(TENANCY_ERRORS.BUSINESS_IN_SETUP);
      }
      // The owner sets it up.
      const made = await locations.createBranch({
        scope: inSetup,
        actor: { ...owner, userId: BEN },
        name: 'Akwa',
        code: 'AKW',
      });
      expect(made.name).toBe('Akwa');
    });
  });

  describe('opening a branch for a request', () => {
    it('returns the branch to someone who may work in it', async () => {
      const akwa = await branch('Akwa', 'AKW');
      expect(
        await locations.openBranch({ ...as(member()), branchId: akwa.id }),
      ).toEqual(akwa);
      expect(
        await locations.openBranch({
          ...as(member([], [akwa.id])),
          branchId: akwa.id,
        }),
      ).toEqual(akwa);
    });

    it('gives one answer for a branch that is missing, archived, another business’s, or not the person’s', async () => {
      const akwa = await branch('Akwa', 'AKW');
      const closed = await branch('Old', 'OLD');
      await locations.archiveBranch({ ...as(), branchId: closed.id });
      const other = await openBusiness(BEN);
      for (const attempt of [
        () =>
          locations.openBranch({
            ...as(),
            branchId: '018f0000-0000-7000-8000-00000000bbbb',
          }),
        () => locations.openBranch({ ...as(), branchId: closed.id }),
        () => locations.openBranch({ ...as(), branchId: other.main.id }),
        () =>
          locations.openBranch({
            ...as(member([], [main.id])),
            branchId: akwa.id,
          }),
      ]) {
        const refusedBy = await failure(attempt);
        expect(refusedBy.code).toBe(TENANCY_ERRORS.BRANCH_NOT_FOUND);
        expect(refusedBy.kind).toBe('not-found');
      }
    });
  });

  describe('listing branches', () => {
    it('shows the open ones, the main one first, and the archived ones when asked', async () => {
      await branch('zebra', 'ZBR');
      const closed = await branch('Akwa', 'AKW');
      await branch('Bonanjo', 'BNJ');
      await locations.archiveBranch({ ...as(), branchId: closed.id });
      expect(
        (await locations.listBranches(as(member()))).map((item) => item.name),
      ).toEqual(['Main', 'Bonanjo', 'zebra']);
      expect(
        (await locations.listBranches({ ...as(), includeArchived: true })).map(
          (item) => [item.name, item.status],
        ),
      ).toEqual([
        ['Main', 'active'],
        ['Akwa', 'archived'],
        ['Bonanjo', 'active'],
        ['zebra', 'active'],
      ]);
    });

    it('shows a member limited to some branches only those', async () => {
      const akwa = await branch('Akwa', 'AKW');
      await branch('Bonanjo', 'BNJ');
      expect(
        (await locations.listBranches(as(member([], [akwa.id])))).map(
          (item) => item.name,
        ),
      ).toEqual(['Akwa']);
      expect(await locations.listBranches(as(member([], [])))).toEqual([]);
    });

    it('never shows another business’s branches', async () => {
      await branch('Akwa', 'AKW');
      const other = await openBusiness(BEN);
      expect(
        await locations.listBranches({
          scope: other.scope,
          actor: { ...owner, userId: BEN },
        }),
      ).toEqual([other.main]);
    });
  });

  describe('creating a branch', () => {
    it('stores it open, with its code in capitals, and records it', async () => {
      const akwa = await locations.createBranch({
        ...as(),
        name: '  Douala  Akwa ',
        code: ' akw2 ',
      });
      expect(akwa).toEqual({
        id: akwa.id,
        name: 'Douala Akwa',
        code: 'AKW2',
        isMain: false,
        status: 'active',
        createdAt: START,
        version: 1,
      });
      expect(audit.events).toEqual([
        {
          scope,
          actorUserId: ADA,
          action: 'create',
          entityType: 'core.branch',
          entityId: akwa.id,
          details: { code: 'AKW2' },
        },
      ]);
    });

    it('needs the owner, or the permission', async () => {
      expect(
        await codeOf(() =>
          locations.createBranch({
            ...as(member(['warehouses:manage'])),
            name: 'Akwa',
            code: 'AKW',
          }),
        ),
      ).toBe(TENANCY_ERRORS.ACCESS_DENIED);
      const made = await locations.createBranch({
        ...as(member(['branches:manage'])),
        name: 'Akwa',
        code: 'AKW',
      });
      expect(made.code).toBe('AKW');
      expect(audit.events[0]?.actorUserId).toBe(BEN);
    });

    it('refuses a bad name or code, or one already taken', async () => {
      await branch('Akwa', 'AKW');
      for (const [name, code, expected] of [
        ['A', 'AK2', TENANCY_ERRORS.NAME_INVALID],
        ['Bonanjo', 'B', TENANCY_ERRORS.CODE_INVALID],
        ['Bonanjo', 'BN-J', TENANCY_ERRORS.CODE_INVALID],
        ['AKWA', 'AK2', TENANCY_ERRORS.BRANCH_NAME_TAKEN],
        ['Bonanjo', 'akw', TENANCY_ERRORS.BRANCH_CODE_TAKEN],
        ['main', 'MN2', TENANCY_ERRORS.BRANCH_NAME_TAKEN],
        ['Bonanjo', 'MAIN', TENANCY_ERRORS.BRANCH_CODE_TAKEN],
      ] as const) {
        expect(await codeOf(() => branch(name, code))).toBe(expected);
      }
      expect(await locations.listBranches(as())).toHaveLength(2);
    });

    it('stops at fifty open branches, and an archived one makes room', async () => {
      const made: Branch[] = [];
      for (let n = 1; n < 50; n += 1) {
        made.push(await branch(`Branch ${n}`, `B${n}`));
      }
      const refusedBy = await failure(() => branch('One too many', 'B50'));
      expect(refusedBy.code).toBe(TENANCY_ERRORS.BRANCH_LIMIT);
      expect(refusedBy.details).toEqual({ max: 50 });
      await locations.archiveBranch({
        ...as(),
        branchId: (made[0] as Branch).id,
      });
      expect((await branch('One too many', 'B50')).status).toBe('active');
      // Restoring the archived one would make fifty-one.
      expect(
        await codeOf(() =>
          locations.restoreBranch({
            ...as(),
            branchId: (made[0] as Branch).id,
          }),
        ),
      ).toBe(TENANCY_ERRORS.BRANCH_LIMIT);
    });
  });

  describe('changing a branch', () => {
    it('changes only what is given, and records which fields', async () => {
      const akwa = await branch('Akwa', 'AKW');
      audit.events.length = 0;
      const renamed = await locations.updateBranch({
        ...as(),
        branchId: akwa.id,
        name: 'Akwa Nord',
      });
      expect(renamed).toEqual({ ...akwa, name: 'Akwa Nord', version: 2 });
      const recoded = await locations.updateBranch({
        ...as(),
        branchId: akwa.id,
        code: 'akn',
      });
      expect(recoded).toMatchObject({ name: 'Akwa Nord', code: 'AKN' });
      expect(audit.events.map((event) => event.details)).toEqual([
        { fields: ['name'] },
        { fields: ['code'] },
      ]);
    });

    it('lets the main branch be renamed', async () => {
      const renamed = await locations.updateBranch({
        ...as(),
        branchId: main.id,
        name: 'Head office',
        code: 'HQ',
      });
      expect(renamed).toMatchObject({
        name: 'Head office',
        code: 'HQ',
        isMain: true,
      });
    });

    it('changes and records nothing when nothing differs', async () => {
      const akwa = await branch('Akwa', 'AKW');
      audit.events.length = 0;
      expect(
        await locations.updateBranch({
          ...as(),
          branchId: akwa.id,
          name: 'Akwa',
          code: 'akw',
        }),
      ).toEqual(akwa);
      expect(audit.events).toEqual([]);
    });

    it('refuses another branch’s name or code, and lets a branch keep its own', async () => {
      const akwa = await branch('Akwa', 'AKW');
      await branch('Bonanjo', 'BNJ');
      expect(
        await codeOf(() =>
          locations.updateBranch({
            ...as(),
            branchId: akwa.id,
            name: 'bonanjo',
          }),
        ),
      ).toBe(TENANCY_ERRORS.BRANCH_NAME_TAKEN);
      expect(
        await codeOf(() =>
          locations.updateBranch({ ...as(), branchId: akwa.id, code: 'BNJ' }),
        ),
      ).toBe(TENANCY_ERRORS.BRANCH_CODE_TAKEN);
      expect(
        (
          await locations.updateBranch({
            ...as(),
            branchId: akwa.id,
            name: 'AKWA',
          })
        ).name,
      ).toBe('AKWA');
    });

    it('needs the permission, and a branch the person may work in', async () => {
      const akwa = await branch('Akwa', 'AKW');
      expect(
        await codeOf(() =>
          locations.updateBranch({
            ...as(member()),
            branchId: akwa.id,
            name: 'Taken Over',
          }),
        ),
      ).toBe(TENANCY_ERRORS.ACCESS_DENIED);
      // Allowed to manage branches, but limited to the main one.
      const limited = member(['branches:manage'], [main.id]);
      for (const attempt of [
        () =>
          locations.updateBranch({
            ...as(limited),
            branchId: akwa.id,
            name: 'Taken Over',
          }),
        () => locations.archiveBranch({ ...as(limited), branchId: akwa.id }),
        () => locations.restoreBranch({ ...as(limited), branchId: akwa.id }),
      ]) {
        expect(await codeOf(attempt)).toBe(TENANCY_ERRORS.BRANCH_NOT_FOUND);
      }
    });
  });

  describe('archiving and restoring a branch', () => {
    it('closes a branch, keeps it on record, and brings it back', async () => {
      const akwa = await branch('Akwa', 'AKW');
      audit.events.length = 0;
      const closed = await locations.archiveBranch({
        ...as(),
        branchId: akwa.id,
      });
      expect(closed).toEqual({ ...akwa, status: 'archived', version: 2 });
      // Twice changes nothing.
      expect(
        await locations.archiveBranch({ ...as(), branchId: akwa.id }),
      ).toEqual(closed);
      // Its name and code stay taken while it is archived.
      expect(await codeOf(() => branch('akwa', 'AK2'))).toBe(
        TENANCY_ERRORS.BRANCH_NAME_TAKEN,
      );
      const back = await locations.restoreBranch({
        ...as(),
        branchId: akwa.id,
      });
      expect(back).toEqual({ ...akwa, status: 'active', version: 3 });
      expect(
        await locations.restoreBranch({ ...as(), branchId: akwa.id }),
      ).toEqual(back);
      expect(audit.events.map((event) => event.details)).toEqual([
        { change: 'archive' },
        { change: 'restore' },
      ]);
    });

    it('never archives the main branch, even for the owner', async () => {
      const refusedBy = await failure(() =>
        locations.archiveBranch({ ...as(), branchId: main.id }),
      );
      expect(refusedBy.code).toBe(TENANCY_ERRORS.BRANCH_MAIN_PROTECTED);
      expect(
        (await locations.openBranch({ ...as(), branchId: main.id })).status,
      ).toBe('active');
    });

    it('does not archive a branch while it has a warehouse open', async () => {
      const akwa = await branch('Akwa', 'AKW');
      const yard = await warehouse(akwa.id, 'Yard', 'YRD');
      expect(
        await codeOf(() =>
          locations.archiveBranch({ ...as(), branchId: akwa.id }),
        ),
      ).toBe(TENANCY_ERRORS.BRANCH_HAS_WAREHOUSES);
      await locations.archiveWarehouse({ ...as(), warehouseId: yard.id });
      expect(
        (await locations.archiveBranch({ ...as(), branchId: akwa.id })).status,
      ).toBe('archived');
    });

    it('is not held open by another branch’s warehouse', async () => {
      const akwa = await branch('Akwa', 'AKW');
      await warehouse(main.id, 'Yard', 'YRD');
      expect(
        (await locations.archiveBranch({ ...as(), branchId: akwa.id })).status,
      ).toBe('archived');
    });
  });

  describe('warehouses', () => {
    let akwa: Branch;
    const stockKeeper = (branchIds: readonly string[] | null = null) =>
      member(['warehouses:manage'], branchIds);

    beforeEach(async () => {
      akwa = await branch('Akwa', 'AKW');
      audit.events.length = 0;
    });

    it('are added to a branch, with a code in capitals, and recorded', async () => {
      const yard = await locations.createWarehouse({
        ...as(stockKeeper()),
        branchId: akwa.id,
        name: ' Back  yard ',
        code: 'yrd',
      });
      expect(yard).toEqual({
        id: yard.id,
        branchId: akwa.id,
        name: 'Back yard',
        code: 'YRD',
        status: 'active',
        createdAt: START,
        version: 1,
      });
      expect(audit.events).toEqual([
        {
          scope,
          actorUserId: BEN,
          action: 'create',
          entityType: 'core.warehouse',
          entityId: yard.id,
          details: { branchId: akwa.id, code: 'YRD' },
        },
      ]);
    });

    it('need the owner or the permission, which managing branches does not give', async () => {
      for (const actor of [member(), member(['branches:manage'])]) {
        expect(
          await codeOf(() =>
            locations.createWarehouse({
              ...as(actor),
              branchId: akwa.id,
              name: 'Yard',
              code: 'YRD',
            }),
          ),
        ).toBe(TENANCY_ERRORS.ACCESS_DENIED);
      }
    });

    it('can only be added to an open branch the person may work in', async () => {
      const closed = await branch('Old', 'OLD');
      await locations.archiveBranch({ ...as(), branchId: closed.id });
      for (const [actor, branchId] of [
        [owner, closed.id],
        [owner, '018f0000-0000-7000-8000-00000000bbbb'],
        [stockKeeper([main.id]), akwa.id],
      ] as const) {
        expect(
          await codeOf(() =>
            locations.createWarehouse({
              ...as(actor),
              branchId,
              name: 'Yard',
              code: 'YRD',
            }),
          ),
        ).toBe(TENANCY_ERRORS.BRANCH_NOT_FOUND);
      }
      expect(await locations.listWarehouses(as())).toEqual([]);
    });

    it('have one name and one code in the whole business', async () => {
      await warehouse(akwa.id, 'Yard', 'YRD');
      for (const [name, code, expected] of [
        ['Y', 'YR2', TENANCY_ERRORS.NAME_INVALID],
        ['Store', 'S', TENANCY_ERRORS.CODE_INVALID],
        // In another branch: still the same business.
        ['YARD', 'YR2', TENANCY_ERRORS.WAREHOUSE_NAME_TAKEN],
        ['Store', 'yrd', TENANCY_ERRORS.WAREHOUSE_CODE_TAKEN],
      ] as const) {
        expect(await codeOf(() => warehouse(main.id, name, code))).toBe(
          expected,
        );
      }
      // A warehouse may share a branch's name or code: they are different things.
      expect((await warehouse(main.id, 'Akwa', 'AKW')).code).toBe('AKW');
    });

    it('are listed by name, for the person’s branches, one branch or all', async () => {
      const yard = await warehouse(akwa.id, 'Yard', 'YRD');
      const store2 = await warehouse(main.id, 'Store', 'STO');
      const old = await warehouse(akwa.id, 'Annex', 'ANX');
      await locations.archiveWarehouse({ ...as(), warehouseId: old.id });

      const names = async (
        input: Parameters<LocationsService['listWarehouses']>[0],
      ) => (await locations.listWarehouses(input)).map((item) => item.name);
      expect(await names(as(member()))).toEqual(['Store', 'Yard']);
      expect(await names({ ...as(), branchId: akwa.id })).toEqual(['Yard']);
      expect(
        await names({ ...as(), branchId: akwa.id, includeArchived: true }),
      ).toEqual(['Annex', 'Yard']);
      // Limited to the main branch: nothing of Akwa's, whatever is asked.
      const limited = member([], [main.id]);
      expect(await names(as(limited))).toEqual(['Store']);
      expect(await names({ ...as(limited), branchId: akwa.id })).toEqual([]);
      expect(yard.branchId).toBe(akwa.id);
      expect(store2.branchId).toBe(main.id);
    });

    it('are renamed and recoded, but never moved to another branch', async () => {
      const yard = await warehouse(akwa.id, 'Yard', 'YRD');
      audit.events.length = 0;
      const changed = await locations.updateWarehouse({
        ...as(),
        warehouseId: yard.id,
        name: 'Big yard',
        code: 'byd',
      });
      expect(changed).toEqual({
        ...yard,
        name: 'Big yard',
        code: 'BYD',
        version: 2,
      });
      expect(audit.events.map((event) => event.details)).toEqual([
        { fields: ['name', 'code'] },
      ]);
      // Nothing to change: nothing saved, nothing recorded.
      expect(
        await locations.updateWarehouse({
          ...as(),
          warehouseId: yard.id,
          name: 'Big yard',
        }),
      ).toEqual(changed);
      expect(audit.events).toHaveLength(1);
    });

    it('cannot take another warehouse’s name or code', async () => {
      const yard = await warehouse(akwa.id, 'Yard', 'YRD');
      await warehouse(main.id, 'Store', 'STO');
      expect(
        await codeOf(() =>
          locations.updateWarehouse({
            ...as(),
            warehouseId: yard.id,
            name: 'store',
          }),
        ),
      ).toBe(TENANCY_ERRORS.WAREHOUSE_NAME_TAKEN);
      expect(
        await codeOf(() =>
          locations.updateWarehouse({
            ...as(),
            warehouseId: yard.id,
            code: 'STO',
          }),
        ),
      ).toBe(TENANCY_ERRORS.WAREHOUSE_CODE_TAKEN);
    });

    it('are archived and restored', async () => {
      const yard = await warehouse(akwa.id, 'Yard', 'YRD');
      audit.events.length = 0;
      const closed = await locations.archiveWarehouse({
        ...as(stockKeeper()),
        warehouseId: yard.id,
      });
      expect(closed).toEqual({ ...yard, status: 'archived', version: 2 });
      expect(
        await locations.archiveWarehouse({ ...as(), warehouseId: yard.id }),
      ).toEqual(closed);
      const back = await locations.restoreWarehouse({
        ...as(),
        warehouseId: yard.id,
      });
      expect(back).toEqual({ ...yard, status: 'active', version: 3 });
      expect(audit.events.map((event) => event.details)).toEqual([
        { change: 'archive' },
        { change: 'restore' },
      ]);
    });

    it('do not come back into a branch that is itself archived', async () => {
      const yard = await warehouse(akwa.id, 'Yard', 'YRD');
      await locations.archiveWarehouse({ ...as(), warehouseId: yard.id });
      await locations.archiveBranch({ ...as(), branchId: akwa.id });
      expect(
        await codeOf(() =>
          locations.restoreWarehouse({ ...as(), warehouseId: yard.id }),
        ),
      ).toBe(TENANCY_ERRORS.BRANCH_NOT_FOUND);
    });

    it('are out of reach of someone limited to other branches, and of other businesses', async () => {
      const yard = await warehouse(akwa.id, 'Yard', 'YRD');
      const limited = stockKeeper([main.id]);
      const other = await openBusiness(BEN);
      for (const attempt of [
        () =>
          locations.updateWarehouse({
            ...as(limited),
            warehouseId: yard.id,
            name: 'Taken Over',
          }),
        () =>
          locations.archiveWarehouse({ ...as(limited), warehouseId: yard.id }),
        () =>
          locations.archiveWarehouse({
            scope: other.scope,
            actor: { ...owner, userId: BEN },
            warehouseId: yard.id,
          }),
        () =>
          locations.updateWarehouse({
            ...as(),
            warehouseId: '018f0000-0000-7000-8000-00000000cccc',
            name: 'Nothing',
          }),
      ]) {
        expect(await codeOf(attempt)).toBe(TENANCY_ERRORS.WAREHOUSE_NOT_FOUND);
      }
      expect(
        (await locations.listWarehouses(as())).map((item) => item.name),
      ).toEqual(['Yard']);
    });

    it('stop at a hundred open in one business', async () => {
      for (let n = 0; n < 100; n += 1) {
        await warehouse(n % 2 === 0 ? main.id : akwa.id, `Store ${n}`, `S${n}`);
      }
      const refusedBy = await failure(() =>
        warehouse(main.id, 'One too many', 'S100'),
      );
      expect(refusedBy.code).toBe(TENANCY_ERRORS.WAREHOUSE_LIMIT);
      expect(refusedBy.details).toEqual({ max: 100 });
    });
  });
});
