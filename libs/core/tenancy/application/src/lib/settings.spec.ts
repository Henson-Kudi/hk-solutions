import {
  TENANCY_ERRORS,
  TEST_ORDERS_SETTING,
  TEST_PACK_COUNTRIES,
  createTestBusinessPack,
  type Branch,
  type SettingDefinition,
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
import { createLocations, type LocationsService } from './locations';
import type { BusinessScope } from './ports';
import {
  SETTING_USE_CASES,
  createSettings,
  type SettingsService,
} from './settings';
import {
  DETAILS_PARITY_TRANSCRIPT,
  SETTINGS_PARITY_TRANSCRIPT,
  runDetailsParityScenario,
  runSettingsParityScenario,
  settingsRepositoryConformance,
} from './settings-conformance';

// Every name, number and id in this file is invented. The setting is made
// up for the tests.

const START = '2026-11-28T09:00:00.000Z';
const ADA = '018f0000-0000-7000-8000-0000000000a1';
const BEN = '018f0000-0000-7000-8000-0000000000a2';
const definition = TEST_ORDERS_SETTING;
const DEFAULTS = definition.defaults;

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

describe('settings storage in memory', () => {
  describe('SettingsRepository conformance', () => {
    for (const testCase of settingsRepositoryConformance) {
      it(testCase.name, () => testCase.run(createInMemoryTenancyStore()));
    }
  });

  it('runs the offline use case to the same result as every other storage', async () => {
    expect(
      await runSettingsParityScenario(createInMemoryTenancyStore()),
    ).toEqual(SETTINGS_PARITY_TRANSCRIPT);
  });

  it('views the business’s details to the same result as every other storage', async () => {
    expect(
      await runDetailsParityScenario(createInMemoryTenancyStore()),
    ).toEqual(DETAILS_PARITY_TRANSCRIPT);
  });
});

describe('settings', () => {
  let store: InMemoryTenancyStore;
  let audit: ReturnType<typeof createRecordingTenancyAudit>;
  let businesses: BusinessesService;
  let locations: LocationsService;
  let settings: SettingsService;
  let scope: BusinessScope;
  let main: Branch;
  let akwa: Branch;

  const as = (actor: Actor = owner) => ({ scope, actor, definition });

  const inBranch = (branchId: string, actor: Actor = owner) =>
    settings.readSetting({ ...as(actor), branchId });

  /** What is stored for a layer, read straight from storage. */
  const stored = (branchId: string | null) =>
    store.unitOfWork.tenant(scope, () =>
      store.settings.read(definition.key, branchId),
    );

  beforeEach(async () => {
    store = createInMemoryTenancyStore();
    audit = createRecordingTenancyAudit();
    const clock = new FixedClock(START);
    const newId = sequentialIds(13);
    businesses = createBusinesses({
      tenants: store.tenants,
      businesses: store.businesses,
      branches: store.branches,
      unitOfWork: store.unitOfWork,
      packs: { find: () => ok(createTestBusinessPack()) },
      access: createRecordingBusinessAccess(),
      clock,
      newId,
    });
    locations = createLocations({
      businesses: store.businesses,
      branches: store.branches,
      warehouses: store.warehouses,
      unitOfWork: store.unitOfWork,
      clock,
      newId,
    });
    settings = createSettings({
      businesses: store.businesses,
      branches: store.branches,
      settings: store.settings,
      unitOfWork: store.unitOfWork,
      audit,
    });
    const created = await businesses.createBusiness({ ...VALID, userId: ADA });
    scope = {
      tenantId: created.business.tenantId,
      businessId: created.business.id,
    };
    main = created.mainBranch;
    for (const step of ['chart', 'products']) {
      await businesses.completeSetupStep({ scope, actor: owner, step });
    }
    akwa = await locations.createBranch({
      scope,
      actor: owner,
      name: 'Akwa',
      code: 'AKW',
    });
  });

  it('declares that reading runs offline and changing does not', () => {
    expect(SETTING_USE_CASES).toEqual({
      readSetting: { name: 'core.tenancy.read_setting', offline: true },
      changeBusinessSetting: {
        name: 'core.tenancy.change_business_setting',
        offline: false,
      },
      changeBranchSetting: {
        name: 'core.tenancy.change_branch_setting',
        offline: false,
      },
    });
  });

  describe('the layers', () => {
    it('start from the defaults, for the business and for every branch', async () => {
      const expected = {
        values: DEFAULTS,
        sources: {
          enabled: 'default',
          reservation: 'default',
          expiryDays: 'default',
          minFirstPaymentPercent: 'default',
          ledgerMode: 'default',
        },
      };
      expect(await settings.readSetting(as())).toEqual(expected);
      expect(await inBranch(akwa.id)).toEqual(expected);
    });

    it('let a branch override win, for that branch only', async () => {
      await settings.changeBusinessSetting({
        ...as(),
        changes: { reservation: 'never', expiryDays: 30 },
      });
      const overridden = await settings.changeBranchSetting({
        ...as(),
        branchId: akwa.id,
        changes: { reservation: 'on_create' },
      });
      // What the change returns is the setting as it now applies there.
      expect(overridden.values).toEqual({
        ...DEFAULTS,
        reservation: 'on_create',
        expiryDays: 30,
      });
      expect(overridden.sources).toMatchObject({
        reservation: 'branch',
        expiryDays: 'business',
        enabled: 'default',
      });
      expect(await inBranch(akwa.id)).toEqual(overridden);
      // The business, and the other branch, keep the business's choice.
      expect((await settings.readSetting(as())).values.reservation).toBe(
        'never',
      );
      expect((await inBranch(main.id)).values.reservation).toBe('never');
      // Only the field the branch chose is stored for it.
      expect(await stored(akwa.id)).toEqual({ reservation: 'on_create' });
    });

    it('keep following the business for the fields a branch did not override', async () => {
      await settings.changeBranchSetting({
        ...as(),
        branchId: akwa.id,
        changes: { enabled: false },
      });
      await settings.changeBusinessSetting({
        ...as(),
        changes: { expiryDays: 21 },
      });
      expect((await inBranch(akwa.id)).values).toEqual({
        ...DEFAULTS,
        enabled: false,
        expiryDays: 21,
      });
    });

    it('go back a layer when a field is given null', async () => {
      await settings.changeBusinessSetting({
        ...as(),
        changes: { reservation: 'never' },
      });
      await settings.changeBranchSetting({
        ...as(),
        branchId: akwa.id,
        changes: { reservation: 'on_create', expiryDays: 5 },
      });
      const back = await settings.changeBranchSetting({
        ...as(),
        branchId: akwa.id,
        changes: { reservation: null },
      });
      expect(back.values.reservation).toBe('never');
      expect(back.sources.reservation).toBe('business');
      expect(await stored(akwa.id)).toEqual({ expiryDays: 5 });
      const further = await settings.changeBusinessSetting({
        ...as(),
        changes: { reservation: null },
      });
      expect(further.values.reservation).toBe(DEFAULTS.reservation);
      expect(further.sources.reservation).toBe('default');
    });

    it('remove a layer that has nothing left in it', async () => {
      await settings.changeBranchSetting({
        ...as(),
        branchId: akwa.id,
        changes: { enabled: false },
      });
      await settings.changeBranchSetting({
        ...as(),
        branchId: akwa.id,
        changes: { enabled: null },
      });
      expect(await stored(akwa.id)).toBeNull();
    });

    it('keep one business’s settings out of another’s', async () => {
      await settings.changeBusinessSetting({
        ...as(),
        changes: { enabled: false },
      });
      const other = await businesses.createBusiness({ ...VALID, userId: BEN });
      const read = await settings.readSetting({
        scope: {
          tenantId: other.business.tenantId,
          businessId: other.business.id,
        },
        actor: { ...owner, userId: BEN },
        definition,
      });
      expect(read.values.enabled).toBe(true);
    });

    it('keep two settings apart', async () => {
      const other: SettingDefinition<{ enabled: boolean }> = {
        key: 'test.other',
        defaults: { enabled: true },
        parse: (input) => ok(input as { enabled?: boolean }),
        permission: 'business:update',
      };
      await settings.changeBusinessSetting({
        ...as(),
        changes: { enabled: false },
      });
      expect(
        (await settings.readSetting({ scope, actor: owner, definition: other }))
          .values.enabled,
      ).toBe(true);
    });
  });

  describe('changing a setting', () => {
    it('is recorded with the fields that changed, not their values', async () => {
      await settings.changeBusinessSetting({
        ...as(),
        changes: { minFirstPaymentPercent: '37.5', expiryDays: 30 },
      });
      await settings.changeBranchSetting({
        ...as(),
        branchId: akwa.id,
        changes: { expiryDays: null, enabled: false },
      });
      expect(audit.events).toEqual([
        {
          scope,
          actorUserId: ADA,
          action: 'update',
          entityType: 'core.setting',
          entityId: 'test.orders',
          details: {
            key: 'test.orders',
            branchId: null,
            fields: ['expiryDays', 'minFirstPaymentPercent'],
          },
        },
        {
          scope,
          actorUserId: ADA,
          action: 'update',
          entityType: 'core.setting',
          entityId: 'test.orders',
          // Clearing a field the branch never set is not a change.
          details: {
            key: 'test.orders',
            branchId: akwa.id,
            fields: ['enabled'],
          },
        },
      ]);
      expect(JSON.stringify(audit.events)).not.toContain('37.5');
    });

    it('stores and records nothing when nothing differs', async () => {
      await settings.changeBusinessSetting({
        ...as(),
        changes: { expiryDays: 30 },
      });
      audit.events.length = 0;
      const again = await settings.changeBusinessSetting({
        ...as(),
        changes: { expiryDays: 30 },
      });
      expect(again.values.expiryDays).toBe(30);
      await settings.changeBranchSetting({
        ...as(),
        branchId: akwa.id,
        changes: { reservation: null },
      });
      expect(audit.events).toEqual([]);
      expect(await stored(akwa.id)).toBeNull();
    });

    it('needs the owner, or the permission the setting names', async () => {
      for (const actor of [member(), member(['warehouses:manage'])]) {
        expect(
          await codeOf(() =>
            settings.changeBusinessSetting({
              ...as(actor),
              changes: { enabled: false },
            }),
          ),
        ).toBe(TENANCY_ERRORS.ACCESS_DENIED);
        expect(
          await codeOf(() =>
            settings.changeBranchSetting({
              ...as(actor),
              branchId: akwa.id,
              changes: { enabled: false },
            }),
          ),
        ).toBe(TENANCY_ERRORS.ACCESS_DENIED);
      }
      const allowed = await settings.changeBusinessSetting({
        ...as(member(['business:update'])),
        changes: { enabled: false },
      });
      expect(allowed.values.enabled).toBe(false);
      // Anyone in the business may read.
      expect((await settings.readSetting(as(member()))).values.enabled).toBe(
        false,
      );
    });

    it('lets someone limited to a branch override there, and nowhere else', async () => {
      const limited = member(['business:update'], [akwa.id]);
      const changed = await settings.changeBranchSetting({
        ...as(limited),
        branchId: akwa.id,
        changes: { enabled: false },
      });
      expect(changed.values.enabled).toBe(false);
      expect(
        await codeOf(() =>
          settings.changeBranchSetting({
            ...as(limited),
            branchId: main.id,
            changes: { enabled: false },
          }),
        ),
      ).toBe(TENANCY_ERRORS.BRANCH_NOT_FOUND);
      expect(await codeOf(() => inBranch(main.id, limited))).toBe(
        TENANCY_ERRORS.BRANCH_NOT_FOUND,
      );
    });

    it('refuses a branch that is missing or archived', async () => {
      const closed = await locations.createBranch({
        scope,
        actor: owner,
        name: 'Old',
        code: 'OLD',
      });
      await locations.archiveBranch({
        scope,
        actor: owner,
        branchId: closed.id,
      });
      for (const branchId of [
        closed.id,
        '018f0000-0000-7000-8000-00000000bbbb',
      ]) {
        expect(
          await codeOf(() =>
            settings.changeBranchSetting({
              ...as(),
              branchId,
              changes: { enabled: false },
            }),
          ),
        ).toBe(TENANCY_ERRORS.BRANCH_NOT_FOUND);
        expect(await codeOf(() => inBranch(branchId))).toBe(
          TENANCY_ERRORS.BRANCH_NOT_FOUND,
        );
      }
    });

    it('refuses a business-only field for a branch, and takes it for the business', async () => {
      const refusedBy = await failure(() =>
        settings.changeBranchSetting({
          ...as(),
          branchId: akwa.id,
          changes: { ledgerMode: 'self_balancing' },
        }),
      );
      expect(refusedBy.code).toBe(TENANCY_ERRORS.SETTING_NOT_OVERRIDABLE);
      expect(await stored(akwa.id)).toBeNull();
      const set = await settings.changeBusinessSetting({
        ...as(),
        changes: { ledgerMode: 'self_balancing' },
      });
      expect(set.values.ledgerMode).toBe('self_balancing');
      // Every branch sees it.
      expect((await inBranch(akwa.id)).values.ledgerMode).toBe(
        'self_balancing',
      );
    });

    it('does not honour a business-only field planted in a branch’s layer', async () => {
      await settings.changeBusinessSetting({
        ...as(),
        changes: { ledgerMode: 'self_balancing' },
      });
      await store.unitOfWork.tenant(scope, () =>
        store.settings.write(definition.key, akwa.id, {
          ledgerMode: 'dimension',
        }),
      );
      expect((await inBranch(akwa.id)).values.ledgerMode).toBe(
        'self_balancing',
      );
    });

    it('refuses what the setting’s own check refuses, and stores nothing', async () => {
      for (const changes of [
        { reservation: 'sometimes' },
        { expiryDays: 0 },
        { minFirstPaymentPercent: 25 },
      ]) {
        expect(
          await codeOf(() =>
            settings.changeBusinessSetting({ ...as(), changes }),
          ),
        ).toBe('TEST_SETTING_INVALID');
      }
      expect(await stored(null)).toBeNull();
      expect(audit.events).toEqual([]);
    });

    it('refuses a field the setting does not have, and a change that is not one', async () => {
      for (const changes of [{ smuggled: true }, {}, null, 'x', []]) {
        expect(
          await codeOf(() =>
            settings.changeBusinessSetting({ ...as(), changes }),
          ),
        ).toBe(TENANCY_ERRORS.SETTING_INVALID);
      }
    });

    it('checks the setting as a whole, as it would apply where it is changed', async () => {
      // The made-up rule: reserving on creation makes no sense with orders off.
      await settings.changeBusinessSetting({
        ...as(),
        changes: { reservation: 'on_create' },
      });
      // Switching orders off in a branch would break it there.
      expect(
        await codeOf(() =>
          settings.changeBranchSetting({
            ...as(),
            branchId: akwa.id,
            changes: { enabled: false },
          }),
        ),
      ).toBe('TEST_SETTING_INVALID');
      expect(await stored(akwa.id)).toBeNull();
      // Changing both at once in the branch is fine.
      const both = await settings.changeBranchSetting({
        ...as(),
        branchId: akwa.id,
        changes: { enabled: false, reservation: 'never' },
      });
      expect(both.values).toMatchObject({
        enabled: false,
        reservation: 'never',
      });
    });

    it('refuses a setting whose key is not a key', async () => {
      const broken = { ...definition, key: 'Not A Key' };
      const refusedBy = await failure(() =>
        settings.readSetting({ scope, actor: owner, definition: broken }),
      );
      expect(refusedBy.code).toBe(TENANCY_ERRORS.SETTING_INVALID);
      expect(refusedBy.kind).toBe('invariant');
    });
  });

  describe('a business that is being set up', () => {
    it('keeps its settings to its owner', async () => {
      const created = await businesses.createBusiness({
        ...VALID,
        userId: BEN,
      });
      const inSetup = {
        tenantId: created.business.tenantId,
        businessId: created.business.id,
      };
      const everything = member(['business:update']);
      expect(
        await codeOf(() =>
          settings.readSetting({
            scope: inSetup,
            actor: everything,
            definition,
          }),
        ),
      ).toBe(TENANCY_ERRORS.BUSINESS_IN_SETUP);
      expect(
        await codeOf(() =>
          settings.changeBusinessSetting({
            scope: inSetup,
            actor: everything,
            definition,
            changes: { enabled: false },
          }),
        ),
      ).toBe(TENANCY_ERRORS.BUSINESS_IN_SETUP);
      // The owner chooses while setting up.
      const chosen = await settings.changeBusinessSetting({
        scope: inSetup,
        actor: { ...owner, userId: BEN },
        definition,
        changes: { enabled: false },
      });
      expect(chosen.values.enabled).toBe(false);
    });
  });
});
