import {
  TENANCY_ERRORS,
  TEST_PACK_COUNTRIES,
  type Business,
  type Tenant,
} from '@hk/core/tenancy/domain';
import {
  expectEqual,
  expectTrue,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import type {
  BusinessRepository,
  BusinessScope,
  TenancyUnitOfWork,
  TenantRepository,
} from './ports';

/**
 * What every tenancy storage must do, including keeping businesses apart.
 * Each adapter's test file runs these against itself. Every case starts
 * with empty storage.
 *
 * Every name and id here is invented.
 */
export interface TenancyStorageSubject {
  tenants: TenantRepository;
  businesses: BusinessRepository;
  unitOfWork: TenancyUnitOfWork;
}

type TenancyCase = ConformanceCase<TenancyStorageSubject>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const TENANT_1 = id(0xf001);
const TENANT_2 = id(0xf002);
const A: BusinessScope = { tenantId: TENANT_1, businessId: id(0xb001) };
const B: BusinessScope = { tenantId: TENANT_1, businessId: id(0xb002) };
/** A business of another account. */
const C: BusinessScope = { tenantId: TENANT_2, businessId: id(0xb003) };
const OWNER_1 = id(0xa1);
const OWNER_2 = id(0xa2);
const T0 = '2026-11-28T09:00:00.123Z';

const tenantOf = (
  tenantId: string,
  overrides: Partial<Tenant> = {},
): Tenant => ({
  id: tenantId,
  name: 'Ada Group',
  ownerUserId: OWNER_1,
  businessCount: 1,
  createdAt: T0,
  ...overrides,
});

const businessOf = (
  scope: BusinessScope,
  overrides: Partial<Business> = {},
): Business => ({
  id: scope.businessId,
  tenantId: scope.tenantId,
  country: TEST_PACK_COUNTRIES[0] as Business['country'],
  name: 'Ada Shop',
  legalName: null,
  legalForm: 'ltd',
  currency: 'XTS',
  timeZone: 'Africa/Douala',
  fiscalYearStartMonth: 7,
  accountingBasis: 'accrual',
  registration: { tax_id: '123456', regime: 'small' },
  status: 'SETUP',
  setupStepsDone: [],
  createdAt: T0,
  version: 1,
  ...overrides,
});

const rejectionCode = async (
  action: () => Promise<unknown>,
): Promise<string | undefined> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `threw: ${String(error)}`;
  }
  return undefined;
};

const refused = async (action: () => Promise<unknown>): Promise<boolean> => {
  try {
    await action();
  } catch {
    return true;
  }
  return false;
};

/**
 * Compares two businesses. The order of the registration's keys is not part
 * of what a store must keep (PostgreSQL's jsonb does not keep it), so they
 * are sorted first.
 */
const sorted = (business: Business | null): Business | null =>
  business && {
    ...business,
    registration: Object.fromEntries(
      Object.entries(business.registration).sort(([a], [b]) =>
        a < b ? -1 : 1,
      ),
    ),
  };

const expectSameBusiness = (
  actual: Business | null,
  expected: Business | null,
  what: string,
): void => expectEqual(sorted(actual), sorted(expected), what);

export const tenantRepositoryConformance: readonly TenancyCase[] = [
  {
    name: 'an account written inside its first business is found outside any business',
    run: async ({ tenants, unitOfWork }) => {
      await unitOfWork.tenant(A, () => tenants.create(tenantOf(TENANT_1)));
      await unitOfWork.system(async () => {
        expectEqual(
          await tenants.findById(TENANT_1),
          tenantOf(TENANT_1),
          'the account',
        );
        expectEqual(await tenants.findById(TENANT_2), null, 'another id');
      });
    },
  },
  {
    name: 'the accounts a person owns are counted, and nobody else’s',
    run: async ({ tenants, unitOfWork }) => {
      await unitOfWork.tenant(A, () => tenants.create(tenantOf(TENANT_1)));
      await unitOfWork.tenant(C, () =>
        tenants.create(tenantOf(TENANT_2, { name: 'Ada Too' })),
      );
      await unitOfWork.system(async () => {
        expectEqual(await tenants.countOwnedBy(OWNER_1), 2, 'the owner');
        expectEqual(await tenants.countOwnedBy(OWNER_2), 0, 'someone else');
      });
    },
  },
  {
    name: 'a place for one more business is claimed up to the limit, and no further',
    run: async ({ tenants, unitOfWork }) => {
      await unitOfWork.tenant(A, () => tenants.create(tenantOf(TENANT_1)));
      const claim = (max: number) =>
        unitOfWork.tenant(B, () => tenants.claimBusinessSlot(TENANT_1, max));
      expectEqual(await claim(3), true, 'the second');
      expectEqual(await claim(3), true, 'the third');
      expectEqual(await claim(3), false, 'a fourth');
      expectEqual(
        (await unitOfWork.system(() => tenants.findById(TENANT_1)))
          ?.businessCount,
        3,
        'the count',
      );
      // An account that does not exist has no place to give.
      expectEqual(
        await unitOfWork.tenant(C, () =>
          tenants.claimBusinessSlot(TENANT_2, 3),
        ),
        false,
        'no such account',
      );
    },
  },
  {
    name: 'a claim made in a unit of work that fails is given back',
    run: async ({ tenants, unitOfWork }) => {
      await unitOfWork.tenant(A, () => tenants.create(tenantOf(TENANT_1)));
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(B, async () => {
            await tenants.claimBusinessSlot(TENANT_1, 5);
            throw new Error('the business could not be created');
          }),
        ),
        'the unit of work failed',
      );
      expectEqual(
        (await unitOfWork.system(() => tenants.findById(TENANT_1)))
          ?.businessCount,
        1,
        'the count is as before',
      );
    },
  },
  {
    name: 'an account can be written or counted only for the account the unit of work is in',
    run: async ({ tenants, unitOfWork }) => {
      await unitOfWork.tenant(A, () => tenants.create(tenantOf(TENANT_1)));
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(C, () => tenants.claimBusinessSlot(TENANT_1, 9)),
        ),
        'a place claimed from another account’s business',
      );
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, () => tenants.create(tenantOf(TENANT_2))),
        ),
        'another account written from this one’s business',
      );
      expectTrue(
        await refused(() =>
          unitOfWork.system(() => tenants.create(tenantOf(TENANT_2))),
        ),
        'an account written outside any business',
      );
      expectEqual(
        (await unitOfWork.system(() => tenants.findById(TENANT_1)))
          ?.businessCount,
        1,
        'nothing changed',
      );
      expectEqual(
        await unitOfWork.system(() => tenants.findById(TENANT_2)),
        null,
        'nothing was written',
      );
    },
  },
  {
    name: 'the same account cannot be written twice',
    run: async ({ tenants, unitOfWork }) => {
      await unitOfWork.tenant(A, () => tenants.create(tenantOf(TENANT_1)));
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(B, () =>
            tenants.create(tenantOf(TENANT_1, { name: 'Taken over' })),
          ),
        ),
        'written again',
      );
      expectEqual(
        (await unitOfWork.system(() => tenants.findById(TENANT_1)))?.name,
        'Ada Group',
        'the first one stands',
      );
    },
  },
];

export const businessRepositoryConformance: readonly TenancyCase[] = [
  {
    name: 'a stored business is found, exactly',
    run: async ({ businesses, unitOfWork }) => {
      const business = businessOf(A, {
        legalName: 'Ada Trading Limited',
        accountingBasis: 'cash',
        registration: { tax_id: '654321', reg_no: 'RC 12', regime: 'standard' },
        status: 'ACTIVE',
        setupStepsDone: ['chart', 'products'],
      });
      await unitOfWork.tenant(A, async () => {
        expectSameBusiness(await businesses.find(), null, 'before');
        await businesses.create(business);
        expectSameBusiness(await businesses.find(), business, 'after');
      });
    },
  },
  {
    name: 'updating a business moves it to the next version, and a stale copy is refused',
    run: async ({ businesses, unitOfWork }) => {
      const business = businessOf(A);
      await unitOfWork.tenant(A, () => businesses.create(business));
      const changed: Business = {
        ...business,
        name: 'Ada Stores',
        legalName: 'Ada Stores Limited',
        legalForm: 'sole',
        // Another zone than it was created in: what is stored is what was given.
        timeZone: 'Asia/Dubai',
        fiscalYearStartMonth: 1,
        accountingBasis: 'cash',
        registration: { tax_id: '654321', regime: 'standard' },
        status: 'ACTIVE',
        setupStepsDone: ['chart', 'products'],
      };
      const updated = await unitOfWork.tenant(A, () =>
        businesses.update(changed),
      );
      expectSameBusiness(
        updated,
        { ...changed, version: 2 },
        'what update returns',
      );
      expectSameBusiness(
        await unitOfWork.tenant(A, () => businesses.find()),
        { ...changed, version: 2 },
        'what is stored',
      );
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () =>
            businesses.update({ ...business, name: 'Late' }),
          ),
        ),
        TENANCY_ERRORS.CHANGED_MEANWHILE,
        'a copy read before the change',
      );
    },
  },
  {
    name: 'an update cannot move a business to another account or country, or change when it was created',
    run: async ({ businesses, unitOfWork }) => {
      const business = businessOf(A);
      await unitOfWork.tenant(A, () => businesses.create(business));
      const other = TEST_PACK_COUNTRIES[1] as Business['country'];
      const updated = await unitOfWork.tenant(A, () =>
        businesses.update({
          ...business,
          name: 'Ada Stores',
          tenantId: TENANT_2,
          country: other,
          createdAt: '2020-01-01T00:00:00.000Z',
        }),
      );
      expectSameBusiness(
        updated,
        { ...business, name: 'Ada Stores', version: 2 },
        'only the name moved',
      );
    },
  },
  {
    name: 'one business cannot see or change another',
    run: async ({ businesses, unitOfWork }) => {
      const business = businessOf(A);
      await unitOfWork.tenant(A, () => businesses.create(business));
      for (const other of [B, C]) {
        expectEqual(
          await unitOfWork.tenant(other, () => businesses.find()),
          null,
          'seen from another business',
        );
        expectEqual(
          await rejectionCode(() =>
            unitOfWork.tenant(other, () =>
              businesses.update({ ...business, name: 'Taken over' }),
            ),
          ),
          TENANCY_ERRORS.CHANGED_MEANWHILE,
          'changed from another business',
        );
      }
      expectSameBusiness(
        await unitOfWork.tenant(A, () => businesses.find()),
        business,
        'untouched',
      );
    },
  },
  {
    name: 'a business can only be created as the one the unit of work is open for, and once',
    run: async ({ businesses, unitOfWork }) => {
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, () => businesses.create(businessOf(B))),
        ),
        'another business’s row',
      );
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, () =>
            businesses.create(businessOf(A, { tenantId: TENANT_2 })),
          ),
        ),
        'a row for another account',
      );
      await unitOfWork.tenant(A, () => businesses.create(businessOf(A)));
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, () =>
            businesses.create(businessOf(A, { name: 'Again' })),
          ),
        ),
        'created twice',
      );
      expectEqual(
        (await unitOfWork.tenant(A, () => businesses.find()))?.name,
        'Ada Shop',
        'the first one stands',
      );
    },
  },
  {
    name: 'a business cannot be reached outside a business',
    run: async ({ businesses, unitOfWork }) => {
      await unitOfWork.tenant(A, () => businesses.create(businessOf(A)));
      expectTrue(
        await refused(() => unitOfWork.system(() => businesses.find())),
        'read in a system unit of work',
      );
      expectTrue(
        await refused(() => businesses.find()),
        'read with no unit of work',
      );
    },
  },
  {
    name: 'a failed unit of work leaves no business behind',
    run: async ({ businesses, unitOfWork }) => {
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, async () => {
            await businesses.create(businessOf(A));
            throw new Error('the rest of the work failed');
          }),
        ),
        'the unit of work failed',
      );
      expectSameBusiness(
        await unitOfWork.tenant(A, () => businesses.find()),
        null,
        'rolled back',
      );
    },
  },
  {
    name: 'one kind of unit of work cannot be opened inside the other',
    run: async ({ unitOfWork }) => {
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, () => unitOfWork.system(async () => undefined)),
        ),
        'system inside tenant',
      );
      expectTrue(
        await refused(() =>
          unitOfWork.system(() => unitOfWork.tenant(A, async () => undefined)),
        ),
        'tenant inside system',
      );
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, () =>
            unitOfWork.tenant(B, async () => undefined),
          ),
        ),
        'another business inside a business',
      );
      expectEqual(
        await unitOfWork.tenant(A, () =>
          unitOfWork.tenant(A, async () => 'ok'),
        ),
        'ok',
        'the same business joins',
      );
    },
  },
];
