import {
  TENANCY_ERRORS,
  TEST_PACK_COUNTRIES,
  createTestBusinessPack,
  type Business,
} from '@hk/core/tenancy/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { FixedClock, ok } from '@hk/platform/universal';
import { createBusinesses, type BusinessesService } from './businesses';
import {
  createInMemoryTenancyStore,
  createRecordingBusinessAccess,
  type InMemoryTenancyStore,
} from './in-memory';
import type { BusinessAccess, BusinessPacks, BusinessScope } from './ports';
import { registrationIndexConformance } from './registration-index-conformance';
import {
  REGISTRATION_REVIEW_PERMISSION,
  REGISTRATION_REVIEW_USE_CASES,
  createRegistrationReview,
  type RegistrationReviewService,
} from './registration-review';

// Every name, number and id in this file is invented.

const COUNTRY = TEST_PACK_COUNTRIES[0] as string;
const ADA = '018f0000-0000-7000-8000-0000000000a1';
const BEN = '018f0000-0000-7000-8000-0000000000a2';
const packs: BusinessPacks = { find: () => ok(createTestBusinessPack()) };
const REVIEWER = {
  staffId: '018f0000-0000-7000-8000-00000000c001',
  permissions: [REGISTRATION_REVIEW_PERMISSION],
};

const scopeOf = (business: Business): BusinessScope => ({
  tenantId: business.tenantId,
  businessId: business.id,
});

describe('the registration index in memory', () => {
  for (const testCase of registrationIndexConformance) {
    it(testCase.name, () => testCase.run(createInMemoryTenancyStore()));
  }
});

describe('reviewing ID numbers held in several accounts (ADR 0141)', () => {
  let store: InMemoryTenancyStore;
  let businesses: BusinessesService;
  let review: RegistrationReviewService;

  let seed = 20;
  const build = (access: BusinessAccess = createRecordingBusinessAccess()) =>
    createBusinesses({
      tenants: store.tenants,
      businesses: store.businesses,
      branches: store.branches,
      unitOfWork: store.unitOfWork,
      packs,
      access,
      registrationIndex: store.registrationIndex,
      clock: new FixedClock('2026-11-28T09:00:00.000Z'),
      // Each service makes ids of its own, as no two servers share one.
      newId: sequentialIds((seed += 1)),
    });

  const start = (userId: string, name: string, taxId: string) =>
    businesses.createBusiness({
      userId,
      country: COUNTRY,
      name,
      legalForm: 'ltd',
      registration: { tax_id: taxId, regime: 'small' },
    });

  const shared = () => review.sharedRegistrations({ staff: REVIEWER });

  beforeEach(() => {
    store = createInMemoryTenancyStore();
    businesses = build();
    review = createRegistrationReview({
      businesses: store.businesses,
      index: store.registrationIndex,
      unitOfWork: store.unitOfWork,
      packs,
    });
  });

  it('declares that neither use case runs offline', () => {
    for (const useCase of Object.values(REGISTRATION_REVIEW_USE_CASES)) {
      expect(useCase.offline).toBe(false);
      expect(useCase.name).toMatch(/^core\.tenancy\.[a-z_]+$/);
    }
  });

  it('names the businesses of two accounts that hold the same number, never the number', async () => {
    const ada = await start(ADA, 'Ada Shop', '123456');
    const ben = await start(BEN, 'Ben Stores', '123456');
    await start(BEN, 'Ben Other', '654321');
    const lines = await shared();
    expect(lines).toEqual([
      {
        country: COUNTRY,
        field: 'tax_id',
        businesses: expect.arrayContaining([
          { ...scopeOf(ada.business), name: 'Ada Shop' },
          { ...scopeOf(ben.business), name: 'Ben Stores' },
        ]),
      },
    ]);
    expect(lines[0]?.businesses).toHaveLength(2);
    expect(JSON.stringify(lines)).not.toContain('123456');
  });

  it('leaves out a number an owner repeats in their own account', async () => {
    const ada = await start(ADA, 'Ada Shop', '123456');
    await businesses.createBusiness({
      userId: ADA,
      tenantId: ada.tenant.id,
      country: COUNTRY,
      name: 'Ada Second Shop',
      legalForm: 'ltd',
      registration: { tax_id: '123456', regime: 'small' },
    });
    expect(await shared()).toEqual([]);
  });

  it('follows a change of the number, and not a change of anything else', async () => {
    const ada = await start(ADA, 'Ada Shop', '123456');
    await start(BEN, 'Ben Stores', '654321');
    const actor = { userId: ADA, isOwner: true, permissions: [] };
    await businesses.updateBusiness({
      scope: scopeOf(ada.business),
      actor,
      changes: { name: 'Ada Market' },
    });
    expect(await shared()).toEqual([]);
    await businesses.updateBusiness({
      scope: scopeOf(ada.business),
      actor,
      changes: { registration: { tax_id: '654321', regime: 'small' } },
    });
    expect((await shared())[0]?.businesses.map((item) => item.name)).toEqual(
      expect.arrayContaining(['Ada Market', 'Ben Stores']),
    );
  });

  it('keeps nothing of a business that could not be created', async () => {
    await start(BEN, 'Ben Stores', '123456');
    businesses = build({
      provisionBusiness: async () => {
        throw new Error('identity is down');
      },
    });
    await expect(start(ADA, 'Ada Shop', '123456')).rejects.toThrow(
      'identity is down',
    );
    expect(await shared()).toEqual([]);
  });

  it('is refused to staff without the permission', async () => {
    await expect(
      review.sharedRegistrations({
        staff: { ...REVIEWER, permissions: ['platform:tenants.view'] },
      }),
    ).rejects.toMatchObject({ code: TENANCY_ERRORS.ACCESS_DENIED });
  });

  it('indexes a business saved before the index, for the backfill', async () => {
    // Created without the index, as businesses were before ADR 0141.
    const before = createBusinesses({
      tenants: store.tenants,
      businesses: store.businesses,
      branches: store.branches,
      unitOfWork: store.unitOfWork,
      packs,
      access: createRecordingBusinessAccess(),
      clock: new FixedClock('2026-11-28T09:00:00.000Z'),
      newId: sequentialIds(13),
    });
    const old = await before.createBusiness({
      userId: ADA,
      country: COUNTRY,
      name: 'Ada Shop',
      legalForm: 'ltd',
      registration: { tax_id: '123456', regime: 'small' },
    });
    await start(BEN, 'Ben Stores', '123456');
    expect(await shared()).toEqual([]);

    expect(await review.indexRegistration(scopeOf(old.business))).toBe(true);
    expect(await review.indexRegistration(scopeOf(old.business))).toBe(true);
    expect((await shared())[0]?.businesses).toHaveLength(2);
    expect(
      await review.indexRegistration({
        tenantId: old.tenant.id,
        businessId: '018f0000-0000-7000-8000-00000000dead',
      }),
    ).toBe(false);
  });
});
