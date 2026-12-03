import {
  TEST_ORDERS_SETTING,
  TEST_PACK_COUNTRIES,
  type Business,
  type SettingLayer,
} from '@hk/core/tenancy/domain';
import {
  expectEqual,
  expectTrue,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import type { Actor } from './entry';
import type {
  BranchRepository,
  BusinessRepository,
  BusinessScope,
  SettingsRepository,
  TenancyUnitOfWork,
} from './ports';
import { createSettings } from './settings';

/**
 * What every storage of settings must do, including keeping businesses
 * apart. Each adapter's test file runs these against itself. Every case
 * starts with empty storage.
 *
 * Every name and id here is invented.
 */
export interface SettingsStorageSubject {
  settings: SettingsRepository;
  unitOfWork: TenancyUnitOfWork;
}

type SettingsCase = ConformanceCase<SettingsStorageSubject>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const TENANT = id(0xf001);
const A: BusinessScope = { tenantId: TENANT, businessId: id(0xb001) };
const B: BusinessScope = { tenantId: TENANT, businessId: id(0xb002) };
/** A business of another account. */
const C: BusinessScope = { tenantId: id(0xf002), businessId: id(0xb003) };
const BRANCH_1 = id(0xbb01);
const BRANCH_2 = id(0xbb02);
const KEY = 'test.orders';

/**
 * Sorts a layer's keys. Their order is not part of what a store must keep
 * (PostgreSQL's jsonb does not keep it).
 */
const sorted = (layer: SettingLayer | null): SettingLayer | null =>
  layer &&
  Object.fromEntries(
    Object.entries(layer).sort(([a], [b]) => (a < b ? -1 : 1)),
  );

const expectLayer = (
  actual: SettingLayer | null,
  expected: SettingLayer | null,
  what: string,
): void => expectEqual(sorted(actual), sorted(expected), what);

const refused = async (action: () => Promise<unknown>): Promise<boolean> => {
  try {
    await action();
  } catch {
    return true;
  }
  return false;
};

export const settingsRepositoryConformance: readonly SettingsCase[] = [
  {
    name: 'a stored layer is read back exactly, whatever plain data it holds',
    run: async ({ settings, unitOfWork }) => {
      const layer: SettingLayer = {
        enabled: false,
        expiryDays: 30,
        minFirstPaymentPercent: '12.50',
        note: 'é 漢 😀',
        nothing: null,
        list: ['a', 1, true, null],
        nested: { deep: { deeper: [1, 2] } },
      };
      await unitOfWork.tenant(A, async () => {
        expectLayer(await settings.read(KEY, null), null, 'before');
        await settings.write(KEY, null, layer);
        expectLayer(await settings.read(KEY, null), layer, 'after');
      });
    },
  },
  {
    name: 'the business’s layer and each branch’s are kept apart',
    run: async ({ settings, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await settings.write(KEY, null, { reservation: 'never' });
        await settings.write(KEY, BRANCH_1, { reservation: 'on_create' });
        await settings.write(KEY, BRANCH_2, { enabled: false });
        expectLayer(
          await settings.read(KEY, null),
          { reservation: 'never' },
          'the business',
        );
        expectLayer(
          await settings.read(KEY, BRANCH_1),
          { reservation: 'on_create' },
          'branch 1',
        );
        expectLayer(
          await settings.read(KEY, BRANCH_2),
          { enabled: false },
          'branch 2',
        );
        expectLayer(
          await settings.read(KEY, id(0xbb99)),
          null,
          'another branch',
        );
      });
    },
  },
  {
    name: 'settings with different keys are kept apart',
    run: async ({ settings, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await settings.write(KEY, null, { enabled: false });
        await settings.write('test.other', null, { enabled: true });
        expectLayer(await settings.read(KEY, null), { enabled: false }, 'one');
        expectLayer(
          await settings.read('test.other', null),
          { enabled: true },
          'the other',
        );
        expectLayer(await settings.read('test.none', null), null, 'a third');
      });
    },
  },
  {
    name: 'writing again replaces the whole layer',
    run: async ({ settings, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await settings.write(KEY, BRANCH_1, { enabled: false, expiryDays: 7 });
        await settings.write(KEY, BRANCH_1, { reservation: 'never' });
        expectLayer(
          await settings.read(KEY, BRANCH_1),
          { reservation: 'never' },
          'only what was written last',
        );
        // The business's layer is written twice the same way.
        await settings.write(KEY, null, { enabled: false });
        await settings.write(KEY, null, { expiryDays: 3 });
        expectLayer(
          await settings.read(KEY, null),
          { expiryDays: 3 },
          'the business layer too',
        );
      });
    },
  },
  {
    name: 'a layer is removed once, and no other with it',
    run: async ({ settings, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await settings.write(KEY, null, { enabled: false });
        await settings.write(KEY, BRANCH_1, { enabled: true });
        expectEqual(await settings.remove(KEY, BRANCH_1), true, 'removed');
        expectEqual(
          await settings.remove(KEY, BRANCH_1),
          false,
          'already gone',
        );
        expectLayer(await settings.read(KEY, BRANCH_1), null, 'gone');
        expectLayer(
          await settings.read(KEY, null),
          { enabled: false },
          'the business layer stays',
        );
        expectEqual(
          await settings.remove(KEY, null),
          true,
          'the business layer',
        );
        expectLayer(await settings.read(KEY, null), null, 'gone too');
      });
    },
  },
  {
    name: 'one business cannot see, replace or remove another’s settings',
    run: async ({ settings, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await settings.write(KEY, null, { enabled: false });
        await settings.write(KEY, BRANCH_1, { expiryDays: 9 });
      });
      for (const other of [B, C]) {
        await unitOfWork.tenant(other, async () => {
          expectLayer(
            await settings.read(KEY, null),
            null,
            'the business layer',
          );
          expectLayer(
            await settings.read(KEY, BRANCH_1),
            null,
            'a branch layer',
          );
          expectEqual(await settings.remove(KEY, null), false, 'removed');
          // Writing here makes the other business's own layer, not a change
          // to the first's.
          await settings.write(KEY, null, { enabled: true });
        });
      }
      await unitOfWork.tenant(A, async () => {
        expectLayer(
          await settings.read(KEY, null),
          { enabled: false },
          'untouched',
        );
        expectLayer(
          await settings.read(KEY, BRANCH_1),
          { expiryDays: 9 },
          'the branch layer too',
        );
      });
    },
  },
  {
    name: 'settings cannot be reached outside a business, and a failed unit of work stores nothing',
    run: async ({ settings, unitOfWork }) => {
      expectTrue(
        await refused(() => unitOfWork.system(() => settings.read(KEY, null))),
        'read in a system unit of work',
      );
      expectTrue(
        await refused(() => settings.write(KEY, null, { enabled: false })),
        'written with no unit of work',
      );
      expectTrue(
        await refused(() => unitOfWork.system(() => settings.lock(KEY))),
        'locked in a system unit of work',
      );
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, async () => {
            await settings.lock(KEY);
            await settings.write(KEY, null, { enabled: false });
            throw new Error('the rest of the work failed');
          }),
        ),
        'the unit of work failed',
      );
      expectLayer(
        await unitOfWork.tenant(A, () => settings.read(KEY, null)),
        null,
        'rolled back',
      );
    },
  },
];

// ── The same story, on every storage ────────────────────────────────────────

/** Everything the settings use cases need from storage. */
export interface SettingsParitySubject extends SettingsStorageSubject {
  businesses: BusinessRepository;
  branches: BranchRepository;
}

const outcome = async (action: () => Promise<unknown>): Promise<unknown> => {
  try {
    return await action();
  } catch (error) {
    if (isDomainError(error)) {
      return { error: error.code, details: error.details };
    }
    throw error;
  }
};

const SHOP = A;
const MAIN = id(0xbb10);
const AKWA = id(0xbb11);
const CLOSED = id(0xbb12);
const T0 = '2026-11-28T09:00:00.123Z';
const OWNER: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const CASHIER: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: [],
  branchIds: [AKWA],
};

/**
 * A scripted afternoon of choosing how a shop takes orders, run against
 * whatever storage it is given. `readSetting` is declared `offline: true`,
 * so it must give the same answers on a device's storage as on the
 * server's: every adapter's test runs this and compares the result with
 * SETTINGS_PARITY_TRANSCRIPT.
 */
export const runSettingsParityScenario = async (
  subject: SettingsParitySubject,
): Promise<unknown[]> => {
  const { businesses, branches, unitOfWork } = subject;
  const service = createSettings(subject);
  const definition = TEST_ORDERS_SETTING;

  await unitOfWork.tenant(SHOP, async () => {
    const business: Business = {
      id: SHOP.businessId,
      tenantId: SHOP.tenantId,
      country: TEST_PACK_COUNTRIES[0] as Business['country'],
      name: 'Ada Shop',
      legalName: null,
      legalForm: 'ltd',
      currency: 'XTS',
      timeZone: 'Africa/Douala',
      fiscalYearStartMonth: 7,
      accountingBasis: 'accrual',
      registration: {},
      status: 'ACTIVE',
      setupStepsDone: ['chart', 'products'],
      createdAt: T0,
      version: 1,
    };
    await businesses.create(business);
    for (const [branchId, name, code, isMain, status] of [
      [MAIN, 'Main', 'MAIN', true, 'active'],
      [AKWA, 'Akwa', 'AKW', false, 'active'],
      [CLOSED, 'Old', 'OLD', false, 'archived'],
    ] as const) {
      await branches.create({
        id: branchId,
        name,
        code,
        isMain,
        status,
        createdAt: T0,
        version: 1,
      });
    }
  });

  const transcript: unknown[] = [];
  const say = async (what: string, action: () => Promise<unknown>) => {
    transcript.push([what, await outcome(action)]);
  };
  const read = (actor: Actor, branchId?: string) =>
    service.readSetting({ scope: SHOP, actor, definition, branchId });

  await say('before anything is chosen, the defaults apply', () => read(OWNER));
  await say('the business chooses', () =>
    service.changeBusinessSetting({
      scope: SHOP,
      actor: OWNER,
      definition,
      changes: { reservation: 'never', expiryDays: 30 },
    }),
  );
  await say('a branch with no override follows the business', () =>
    read(OWNER, AKWA),
  );
  await say('a branch overrides one field', () =>
    service.changeBranchSetting({
      scope: SHOP,
      actor: OWNER,
      definition,
      branchId: AKWA,
      changes: { reservation: 'on_create' },
    }),
  );
  await say('the branch’s override wins there', () => read(CASHIER, AKWA));
  await say('the business itself is unchanged', () => read(OWNER));
  await say('another branch still follows the business', () =>
    read(OWNER, MAIN),
  );
  await say('the business changes a field the branch did not override', () =>
    service.changeBusinessSetting({
      scope: SHOP,
      actor: OWNER,
      definition,
      changes: { expiryDays: 14, minFirstPaymentPercent: '25' },
    }),
  );
  await say('the branch sees the new value, and keeps its override', () =>
    read(CASHIER, AKWA),
  );
  await say('a branch cannot override a business-only field', () =>
    service.changeBranchSetting({
      scope: SHOP,
      actor: OWNER,
      definition,
      branchId: AKWA,
      changes: { ledgerMode: 'self_balancing' },
    }),
  );
  await say('a value the setting refuses is not stored', () =>
    service.changeBranchSetting({
      scope: SHOP,
      actor: OWNER,
      definition,
      branchId: AKWA,
      changes: { expiryDays: 0 },
    }),
  );
  await say('a cashier cannot change a setting', () =>
    service.changeBranchSetting({
      scope: SHOP,
      actor: CASHIER,
      definition,
      branchId: AKWA,
      changes: { enabled: false },
    }),
  );
  await say('a cashier cannot read a branch that is not theirs', () =>
    read(CASHIER, MAIN),
  );
  await say('nobody reads an archived branch’s setting', () =>
    read(OWNER, CLOSED),
  );
  await say('the branch drops its override', () =>
    service.changeBranchSetting({
      scope: SHOP,
      actor: OWNER,
      definition,
      branchId: AKWA,
      changes: { reservation: null },
    }),
  );
  await say('and follows the business again', () => read(CASHIER, AKWA));
  await say('the business goes back to the defaults', () =>
    service.changeBusinessSetting({
      scope: SHOP,
      actor: OWNER,
      definition,
      changes: {
        reservation: null,
        expiryDays: null,
        minFirstPaymentPercent: null,
      },
    }),
  );
  return transcript;
};

const D = TEST_ORDERS_SETTING.defaults;
const DEFAULT_SOURCES = {
  enabled: 'default',
  reservation: 'default',
  expiryDays: 'default',
  minFirstPaymentPercent: 'default',
  ledgerMode: 'default',
} as const;

const BUSINESS_CHOSE = {
  values: { ...D, reservation: 'never', expiryDays: 30 },
  sources: {
    ...DEFAULT_SOURCES,
    reservation: 'business',
    expiryDays: 'business',
  },
};
const BRANCH_OVERRIDES = {
  values: { ...D, reservation: 'on_create', expiryDays: 30 },
  sources: {
    ...DEFAULT_SOURCES,
    reservation: 'branch',
    expiryDays: 'business',
  },
};
const BUSINESS_CHANGED = {
  values: {
    ...D,
    reservation: 'never',
    expiryDays: 14,
    minFirstPaymentPercent: '25',
  },
  sources: {
    ...DEFAULT_SOURCES,
    reservation: 'business',
    expiryDays: 'business',
    minFirstPaymentPercent: 'business',
  },
};
const BRANCH_NOT_FOUND = { error: 'TENANCY_BRANCH_NOT_FOUND', details: {} };

/** What runSettingsParityScenario must return, on every storage. */
export const SETTINGS_PARITY_TRANSCRIPT: readonly unknown[] = [
  [
    'before anything is chosen, the defaults apply',
    { values: D, sources: DEFAULT_SOURCES },
  ],
  ['the business chooses', BUSINESS_CHOSE],
  ['a branch with no override follows the business', BUSINESS_CHOSE],
  ['a branch overrides one field', BRANCH_OVERRIDES],
  ['the branch’s override wins there', BRANCH_OVERRIDES],
  ['the business itself is unchanged', BUSINESS_CHOSE],
  ['another branch still follows the business', BUSINESS_CHOSE],
  [
    'the business changes a field the branch did not override',
    BUSINESS_CHANGED,
  ],
  [
    'the branch sees the new value, and keeps its override',
    {
      values: { ...BUSINESS_CHANGED.values, reservation: 'on_create' },
      sources: { ...BUSINESS_CHANGED.sources, reservation: 'branch' },
    },
  ],
  [
    'a branch cannot override a business-only field',
    {
      error: 'TENANCY_SETTING_NOT_OVERRIDABLE',
      details: { key: 'test.orders', field: 'ledgerMode' },
    },
  ],
  [
    'a value the setting refuses is not stored',
    { error: 'TEST_SETTING_INVALID', details: { field: 'expiryDays' } },
  ],
  [
    'a cashier cannot change a setting',
    { error: 'TENANCY_ACCESS_DENIED', details: {} },
  ],
  ['a cashier cannot read a branch that is not theirs', BRANCH_NOT_FOUND],
  ['nobody reads an archived branch’s setting', BRANCH_NOT_FOUND],
  ['the branch drops its override', BUSINESS_CHANGED],
  ['and follows the business again', BUSINESS_CHANGED],
  [
    'the business goes back to the defaults',
    { values: D, sources: DEFAULT_SOURCES },
  ],
];
