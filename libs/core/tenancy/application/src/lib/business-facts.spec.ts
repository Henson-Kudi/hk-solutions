import {
  TENANCY_ERRORS,
  TEST_PACK_COUNTRIES,
  createTestBusinessPack,
  type BusinessPack,
} from '@hk/core/tenancy/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import {
  DomainError,
  FixedClock,
  err,
  isDomainError,
  ok,
  type Result,
} from '@hk/platform/universal';
import {
  createBusinessGate,
  createBusinessProfiles,
  createBusinessToday,
  createBusinessNames,
  createBusinessOwnership,
  createLocationCounts,
  type BusinessGateAdapter,
  type BusinessProfilesAdapter,
} from './business-facts';
import { createBusinesses, type BusinessesService } from './businesses';
import type { Actor } from './entry';
import {
  createInMemoryTenancyStore,
  createRecordingBusinessAccess,
  type InMemoryTenancyStore,
} from './in-memory';
import { createLocations, type LocationsService } from './locations';
import type { BusinessScope } from './ports';

// Every name, number and id in this file is invented.

const ADA = '018f0000-0000-7000-8000-0000000000a1';
const BEN = '018f0000-0000-7000-8000-0000000000a2';
const COUNTRY = TEST_PACK_COUNTRIES[0] as string;

const VALID = {
  country: COUNTRY,
  name: 'Ada Shop',
  legalForm: 'ltd',
  registration: { tax_id: '123456', regime: 'small' },
} as const;

const owner: Actor = { userId: ADA, isOwner: true, permissions: [] };
const member: Actor = { userId: BEN, isOwner: false, permissions: [] };

const codeOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    if (isDomainError(error)) return error.code;
    throw error;
  }
  return 'nothing was thrown';
};

describe('the business, as the other services of core need it', () => {
  let store: InMemoryTenancyStore;
  let businesses: BusinessesService;
  let locations: LocationsService;
  let gate: BusinessGateAdapter;
  let profiles: BusinessProfilesAdapter;

  const packs = {
    find: (code: string): Result<BusinessPack> =>
      code === COUNTRY
        ? ok(createTestBusinessPack())
        : err(
            new DomainError('COUNTRY_NOT_SUPPORTED', 'Not served.', {
              kind: 'validation',
            }),
          ),
  };

  const create = async (name = 'Ada Shop') => {
    const made = await businesses.createBusiness({
      ...VALID,
      name,
      userId: ADA,
    });
    const scope: BusinessScope = {
      tenantId: made.business.tenantId,
      businessId: made.business.id,
    };
    return { scope, main: made.mainBranch };
  };

  const finishSetup = async (scope: BusinessScope) => {
    for (const step of ['chart', 'products']) {
      await businesses.completeSetupStep({ scope, actor: owner, step });
    }
  };

  /** As the asking service does: inside the unit of work it has open. */
  const inside = <T>(scope: BusinessScope, action: () => Promise<T>) =>
    store.unitOfWork.tenant(scope, action);

  beforeEach(() => {
    store = createInMemoryTenancyStore();
    const clock = new FixedClock('2026-11-28T09:00:00.000Z');
    const newId = sequentialIds(12);
    businesses = createBusinesses({
      tenants: store.tenants,
      businesses: store.businesses,
      branches: store.branches,
      unitOfWork: store.unitOfWork,
      packs,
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
    gate = createBusinessGate({
      businesses: store.businesses,
      branches: store.branches,
    });
    profiles = createBusinessProfiles({ businesses: store.businesses, packs });
  });

  describe('the gate', () => {
    it('lets only the owner in while the business is being set up', async () => {
      const { scope } = await create();
      await inside(scope, () => gate.enter(owner));
      expect(await codeOf(() => inside(scope, () => gate.enter(member)))).toBe(
        TENANCY_ERRORS.BUSINESS_IN_SETUP,
      );
    });

    it('lets its people in once set-up is finished', async () => {
      const { scope } = await create();
      await finishSetup(scope);
      await inside(scope, () => gate.enter(member));
      await inside(scope, () => gate.enter(owner));
    });

    it('rejects when the unit of work is open for a business that does not exist', async () => {
      const nowhere: BusinessScope = {
        tenantId: '018f0000-0000-7000-8000-00000000f001',
        businessId: '018f0000-0000-7000-8000-00000000b001',
      };
      expect(await codeOf(() => inside(nowhere, () => gate.enter(owner)))).toBe(
        TENANCY_ERRORS.BUSINESS_NOT_FOUND,
      );
    });

    it('says a branch is open until it is archived', async () => {
      const { scope, main } = await create();
      await finishSetup(scope);
      const second = await locations.createBranch({
        scope,
        actor: owner,
        name: 'Second',
        code: 'TWO',
      });
      const open = (branchId: string) =>
        inside(scope, () => gate.branchIsOpen(branchId));
      expect(await open(main.id)).toBe(true);
      expect(await open(second.id)).toBe(true);
      await locations.archiveBranch({
        scope,
        actor: owner,
        branchId: second.id,
      });
      expect(await open(second.id)).toBe(false);
      expect(await open(main.id)).toBe(true);
    });

    it('says a branch of another business, or of none, is not open', async () => {
      const shop = await create('Ada Shop');
      const depot = await create('Ada Depot');
      expect(
        await inside(shop.scope, () => gate.branchIsOpen(depot.main.id)),
      ).toBe(false);
      expect(
        await inside(shop.scope, () =>
          gate.branchIsOpen('018f0000-0000-7000-8000-00000000dead'),
        ),
      ).toBe(false);
    });
  });

  describe('the profiles', () => {
    it('give the business the unit of work is open for', async () => {
      const { scope } = await create();
      const business = await inside(scope, () => profiles.current());
      expect(business.id).toBe(scope.businessId);
      expect(business.country).toBe(COUNTRY);
      expect(business.currency).toBe('XTS');
    });

    it('reject when there is no such business', async () => {
      const nowhere: BusinessScope = {
        tenantId: '018f0000-0000-7000-8000-00000000f001',
        businessId: '018f0000-0000-7000-8000-00000000b001',
      };
      expect(
        await codeOf(() => inside(nowhere, () => profiles.current())),
      ).toBe(TENANCY_ERRORS.BUSINESS_NOT_FOUND);
      expect(await inside(nowhere, () => profiles.profileOf(nowhere))).toBe(
        null,
      );
    });

    it('give billing the country, the time zone the business chose, and whether it has a tax number', async () => {
      const made = await businesses.createBusiness({
        ...VALID,
        userId: ADA,
        timeZone: 'Asia/Dubai',
      });
      const scope = {
        tenantId: made.business.tenantId,
        businessId: made.business.id,
      };
      expect(await inside(scope, () => profiles.profileOf(scope))).toEqual({
        country: COUNTRY,
        timeZone: 'Asia/Dubai',
        // Its registration holds the pack's tax id field (ADR 0128).
        hasTaxNumber: true,
      });
    });

    it('give nothing for a business other than the one the unit of work is open for', async () => {
      const shop = await create('Ada Shop');
      const depot = await create('Ada Depot');
      expect(
        await inside(shop.scope, () => profiles.profileOf(depot.scope)),
      ).toBe(null);
      expect(
        await inside(shop.scope, () =>
          profiles.profileOf({
            tenantId: '018f0000-0000-7000-8000-00000000f001',
            businessId: shop.scope.businessId,
          }),
        ),
      ).toBe(null);
      // The same account, another business.
      expect(
        await inside(shop.scope, () =>
          profiles.profileOf({
            tenantId: shop.scope.tenantId,
            businessId: depot.scope.businessId,
          }),
        ),
      ).toBe(null);
    });

    it('give the currencies of a country from its pack, outside any unit of work', async () => {
      expect(await profiles.currenciesOf(COUNTRY)).toEqual(['XTS', 'XXX']);
      expect(await profiles.currenciesOf('ZZ')).toEqual([]);
    });

    it.failing(
      'give the products a country’s pack offers, and not the ones it does not',
      async () => {
        expect(await profiles.productsOf(COUNTRY)).toEqual({
          sales: 'AVAILABLE',
          inventory: 'BETA',
        });
        expect(await profiles.productsOf('ZZ')).toEqual({});
      },
    );
  });
  describe('today, where the business is', () => {
    const inZone = async (timeZone: string) => {
      const made = await businesses.createBusiness({
        ...VALID,
        name: `Shop in ${timeZone}`,
        userId: ADA,
        timeZone,
      });
      return {
        tenantId: made.business.tenantId,
        businessId: made.business.id,
      };
    };

    it('is the business’s own date, whatever the date is in UTC', async () => {
      const douala = await inZone('Africa/Douala');
      const dubai = await inZone('Asia/Dubai');
      // One function for every business, as one ledger serves them all.
      const clock = new FixedClock('2026-12-31T22:30:00.000Z');
      const today = createBusinessToday({
        businesses: store.businesses,
        clock,
      });
      // Half past ten at night in UTC: still the 31st in Douala (UTC+1),
      // already the 1st in Dubai (UTC+4).
      expect(await inside(douala, today)).toBe('2026-12-31');
      expect(await inside(dubai, today)).toBe('2027-01-01');
      // An hour later it is the new year in Douala too.
      clock.advance(60 * 60 * 1000);
      expect(await inside(douala, today)).toBe('2027-01-01');
    });

    it('rejects when there is no such business', async () => {
      const today = createBusinessToday({
        businesses: store.businesses,
        clock: new FixedClock('2026-12-31T22:30:00.000Z'),
      });
      const nowhere: BusinessScope = {
        tenantId: '018f0000-0000-7000-8000-00000000f001',
        businessId: '018f0000-0000-7000-8000-00000000b001',
      };
      expect(await codeOf(() => inside(nowhere, today))).toBe(
        TENANCY_ERRORS.BUSINESS_NOT_FOUND,
      );
    });
  });
  describe('the name, for a message that names the business', () => {
    const names = () =>
      createBusinessNames({
        businesses: store.businesses,
        unitOfWork: store.unitOfWork,
      });

    it('is the name the business trades under, while it is still being set up too', async () => {
      const { scope } = await create('Bea Market');
      expect(await names().nameOf(scope)).toBe('Bea Market');

      await finishSetup(scope);
      expect(await names().nameOf(scope)).toBe('Bea Market');
    });

    it('is the business asked about, not another', async () => {
      const ada = await create('Ada Shop');
      const bea = await create('Bea Market');
      expect(await names().nameOf(ada.scope)).toBe('Ada Shop');
      expect(await names().nameOf(bea.scope)).toBe('Bea Market');
    });

    it('is null for a business there is none of', async () => {
      const { scope } = await create();
      expect(
        await names().nameOf({ ...scope, businessId: 'no-such-business' }),
      ).toBeNull();
    });
  });

  describe('whether a person owns an open business, for recovery (ADR 0090)', () => {
    const ownership = () =>
      createBusinessOwnership({
        tenants: store.tenants,
        unitOfWork: store.unitOfWork,
      });

    it('is false for a person who owns none, and true for the owner, while setting up too', async () => {
      expect(await ownership().ownsOpenBusiness(ADA)).toBe(false);
      const { scope } = await create();
      expect(await ownership().ownsOpenBusiness(ADA)).toBe(true);
      await finishSetup(scope);
      expect(await ownership().ownsOpenBusiness(ADA)).toBe(true);
    });

    it('is the owner only, not another person', async () => {
      await create();
      expect(await ownership().ownsOpenBusiness(BEN)).toBe(false);
    });
  });

  describe('how many places a business uses, as billing counts them', () => {
    const counter = () =>
      createLocationCounts({
        branches: store.branches,
        warehouses: store.warehouses,
        unitOfWork: store.unitOfWork,
      });

    it('counts the main branch of a new business, and no warehouse', async () => {
      const { scope } = await create();
      expect(await counter().counts(scope)).toEqual({
        branches: 1,
        warehouses: 0,
      });
    });

    it('counts open branches and warehouses, and not archived ones', async () => {
      const { scope, main } = await create();
      await finishSetup(scope);
      const second = await locations.createBranch({
        scope,
        actor: owner,
        name: 'Second',
        code: 'TWO',
      });
      const store1 = await locations.createWarehouse({
        scope,
        actor: owner,
        branchId: main.id,
        name: 'Main store',
        code: 'W1',
      });
      await locations.createWarehouse({
        scope,
        actor: owner,
        branchId: main.id,
        name: 'Back store',
        code: 'W2',
      });
      expect(await counter().counts(scope)).toEqual({
        branches: 2,
        warehouses: 2,
      });

      await locations.archiveWarehouse({
        scope,
        actor: owner,
        warehouseId: store1.id,
      });
      await locations.archiveBranch({
        scope,
        actor: owner,
        branchId: second.id,
      });
      expect(await counter().counts(scope)).toEqual({
        branches: 1,
        warehouses: 1,
      });
    });

    it('counts each business by itself, and inside a unit of work too', async () => {
      const shop = await create('Ada Shop');
      const depot = await create('Ada Depot');
      await finishSetup(depot.scope);
      await locations.createBranch({
        scope: depot.scope,
        actor: owner,
        name: 'Second',
        code: 'TWO',
      });
      expect((await counter().counts(shop.scope)).branches).toBe(1);
      expect(
        (await inside(depot.scope, () => counter().counts(depot.scope)))
          .branches,
      ).toBe(2);
    });
  });
});
