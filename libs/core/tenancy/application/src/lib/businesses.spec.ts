import {
  TENANCY_ERRORS,
  TEST_PACK_COUNTRIES,
  createTestBusinessPack,
  type Business,
} from '@hk/core/tenancy/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import {
  DomainError,
  FixedClock,
  err,
  isDomainError,
  ok,
} from '@hk/platform/universal';
import {
  BUSINESS_USE_CASES,
  createBusinesses,
  type Actor,
  type BusinessesService,
} from './businesses';
import {
  businessRepositoryConformance,
  tenantRepositoryConformance,
} from './conformance';
import {
  createInMemoryTenancyStore,
  createRecordingBusinessAccess,
  createRecordingTenancyAudit,
  type InMemoryTenancyStore,
} from './in-memory';
import type { BusinessAccess, BusinessPacks, BusinessScope } from './ports';

// Every name, number and id in this file is invented.

const START = '2026-11-28T09:00:00.000Z';
const COUNTRY = TEST_PACK_COUNTRIES[0] as string;
const ADA = '018f0000-0000-7000-8000-0000000000a1';
const BEN = '018f0000-0000-7000-8000-0000000000a2';

const packs: BusinessPacks = {
  find: (code) =>
    code === COUNTRY
      ? ok(createTestBusinessPack())
      : err(
          new DomainError(
            'COUNTRY_NOT_SUPPORTED',
            'That country is not supported.',
            { kind: 'not-found' },
          ),
        ),
};

const VALID = {
  country: COUNTRY,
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

const owner = (userId: string = ADA): Actor => ({
  userId,
  isOwner: true,
  permissions: [],
});
const member = (permissions: readonly string[] = []): Actor => ({
  userId: BEN,
  isOwner: false,
  permissions,
});

describe('tenancy storage in memory', () => {
  describe('TenantRepository conformance', () => {
    for (const testCase of tenantRepositoryConformance) {
      it(testCase.name, () => testCase.run(createInMemoryTenancyStore()));
    }
  });

  describe('BusinessRepository conformance', () => {
    for (const testCase of businessRepositoryConformance) {
      it(testCase.name, () => testCase.run(createInMemoryTenancyStore()));
    }
  });
});

describe('businesses', () => {
  let store: InMemoryTenancyStore;
  let access: ReturnType<typeof createRecordingBusinessAccess>;
  let audit: ReturnType<typeof createRecordingTenancyAudit>;
  let clock: FixedClock;
  let service: BusinessesService;

  const build = (
    overrides: { access?: BusinessAccess; packs?: BusinessPacks } = {},
  ): BusinessesService =>
    createBusinesses({
      tenants: store.tenants,
      businesses: store.businesses,
      branches: store.branches,
      unitOfWork: store.unitOfWork,
      packs: overrides.packs ?? packs,
      access: overrides.access ?? access,
      audit,
      clock,
      newId: sequentialIds(11),
    });

  const scopeOf = (business: Business): BusinessScope => ({
    tenantId: business.tenantId,
    businessId: business.id,
  });

  const tenantOf = (tenantId: string) =>
    store.unitOfWork.system(() => store.tenants.findById(tenantId));

  /** A business of Ada's, with set-up finished. */
  const openShop = async () => {
    const { business } = await service.createBusiness({
      ...VALID,
      userId: ADA,
    });
    const scope = scopeOf(business);
    await service.completeSetupStep({ scope, actor: owner(), step: 'chart' });
    await service.completeSetupStep({
      scope,
      actor: owner(),
      step: 'products',
    });
    audit.events.length = 0;
    return scope;
  };

  beforeEach(() => {
    store = createInMemoryTenancyStore();
    access = createRecordingBusinessAccess();
    audit = createRecordingTenancyAudit();
    clock = new FixedClock(START);
    service = build();
  });

  it('declares that no tenancy use case runs offline', () => {
    for (const useCase of Object.values(BUSINESS_USE_CASES)) {
      expect(useCase.offline).toBe(false);
      expect(useCase.name).toMatch(/^core\.tenancy\.[a-z_]+$/);
    }
    expect(Object.keys(BUSINESS_USE_CASES)).toHaveLength(7);
  });

  describe('finding registration numbers another business has (ADR 0139)', () => {
    const others = [
      {
        businessId: 'b-1',
        name: 'Ada Shop',
        registration: { tax_id: '123456', regime: 'small' },
      },
    ];

    it('compares the numbers in the form they are saved in', () => {
      expect(
        service.findSharedRegistration({
          country: VALID.country,
          registration: { tax_id: ' 123-456 ' },
          others,
        }),
      ).toEqual([
        { field: 'tax_id', businessId: 'b-1', businessName: 'Ada Shop' },
      ]);
    });

    it('requires nothing, but refuses a number the country refuses', () => {
      expect(
        service.findSharedRegistration({
          country: VALID.country,
          registration: {},
          others,
        }),
      ).toEqual([]);
      expect(() =>
        service.findSharedRegistration({
          country: VALID.country,
          registration: { tax_id: '12345' },
          others,
        }),
      ).toThrow(
        expect.objectContaining({ code: TENANCY_ERRORS.REGISTRATION_INVALID }),
      );
    });
  });

  describe('creating a business', () => {
    it('opens an account, creates the business in set-up, and makes the person its owner', async () => {
      const { tenant, business } = await service.createBusiness({
        ...VALID,
        userId: ADA,
      });
      expect(tenant).toEqual({
        id: tenant.id,
        name: 'Ada Shop',
        ownerUserId: ADA,
        businessCount: 1,
        createdAt: START,
      });
      expect(business).toEqual({
        id: business.id,
        tenantId: tenant.id,
        country: COUNTRY,
        name: 'Ada Shop',
        legalName: null,
        legalForm: 'ltd',
        // The country's defaults.
        currency: 'XTS',
        timeZone: 'Africa/Douala',
        fiscalYearStartMonth: 7,
        accountingBasis: 'accrual',
        registration: { tax_id: '123456', regime: 'small' },
        status: 'SETUP',
        setupStepsDone: [],
        createdAt: START,
        version: 1,
      });
      expect(business.id).not.toBe(tenant.id);
      expect(await tenantOf(tenant.id)).toEqual(tenant);
      expect(access.provisioned).toEqual([
        { scope: scopeOf(business), ownerUserId: ADA },
      ]);
    });

    it('can name the account differently from the business', async () => {
      const { tenant } = await service.createBusiness({
        ...VALID,
        userId: ADA,
        tenantName: '  Ada   Group ',
      });
      expect(tenant.name).toBe('Ada Group');
    });

    it('records it without the registration numbers', async () => {
      const { business } = await service.createBusiness({
        ...VALID,
        userId: ADA,
      });
      expect(audit.events).toEqual([
        {
          scope: scopeOf(business),
          actorUserId: ADA,
          action: 'create',
          entityType: 'core.business',
          entityId: business.id,
          details: {
            country: COUNTRY,
            legalForm: 'ltd',
            currency: 'XTS',
            newAccount: true,
          },
        },
      ]);
      expect(JSON.stringify(audit.events)).not.toContain('123456');
    });

    it('is refused for a country with no pack', async () => {
      expect(
        await codeOf(() =>
          service.createBusiness({ ...VALID, userId: ADA, country: 'ZZ' }),
        ),
      ).toBe('COUNTRY_NOT_SUPPORTED');
      expect(access.provisioned).toEqual([]);
    });

    it.each([
      ['no name', { name: ' ' }, TENANCY_ERRORS.NAME_INVALID],
      ['a bad account name', { tenantName: 'x' }, TENANCY_ERRORS.NAME_INVALID],
      [
        'a legal form the country does not have',
        { legalForm: 'gmbh' },
        TENANCY_ERRORS.LEGAL_FORM_INVALID,
      ],
      [
        'a currency the country does not allow',
        { currency: 'USD' },
        TENANCY_ERRORS.CURRENCY_INVALID,
      ],
      [
        'a time zone the country does not have',
        { timeZone: 'Europe/Paris' },
        TENANCY_ERRORS.TIME_ZONE_INVALID,
      ],
      [
        'a registration the country refuses',
        { registration: { tax_id: '12', regime: 'small' } },
        TENANCY_ERRORS.REGISTRATION_INVALID,
      ],
    ])(
      'is refused with %s, and nothing is created',
      async (_what, change, code) => {
        expect(
          await codeOf(() =>
            service.createBusiness({ ...VALID, userId: ADA, ...change }),
          ),
        ).toBe(code);
        expect(access.provisioned).toEqual([]);
        expect(
          await store.unitOfWork.system(() => store.tenants.countOwnedBy(ADA)),
        ).toBe(0);
        expect(audit.events).toEqual([]);
      },
    );

    it('creates nothing when the owner’s access cannot be set up', async () => {
      const failing = build({
        access: {
          provisionBusiness: async () => {
            throw new Error('identity is down');
          },
        },
      });
      await expect(
        failing.createBusiness({ ...VALID, userId: ADA }),
      ).rejects.toThrow('identity is down');
      // No account, no business, no record: one unit of work.
      expect(
        await store.unitOfWork.system(() => store.tenants.countOwnedBy(ADA)),
      ).toBe(0);
      expect(audit.events).toEqual([]);
    });

    it('stops at five accounts for one person', async () => {
      for (let n = 0; n < 5; n += 1) {
        await service.createBusiness({ ...VALID, userId: ADA });
      }
      const refusedBy = await failure(() =>
        service.createBusiness({ ...VALID, userId: ADA }),
      );
      expect(refusedBy.code).toBe(TENANCY_ERRORS.TENANT_LIMIT);
      expect(refusedBy.details).toEqual({ max: 5 });
      // Someone else is not affected.
      expect(
        (await service.createBusiness({ ...VALID, userId: BEN })).tenant
          .ownerUserId,
      ).toBe(BEN);
    });

    describe('in an account the person already has', () => {
      it('adds the business to it', async () => {
        const first = await service.createBusiness({ ...VALID, userId: ADA });
        audit.events.length = 0;
        const second = await service.createBusiness({
          ...VALID,
          userId: ADA,
          tenantId: first.tenant.id,
          name: 'Ada Depot',
        });
        expect(second.tenant).toEqual({ ...first.tenant, businessCount: 2 });
        expect(second.business.tenantId).toBe(first.tenant.id);
        expect(second.business.id).not.toBe(first.business.id);
        expect(await tenantOf(first.tenant.id)).toEqual(second.tenant);
        // Still one account.
        expect(
          await store.unitOfWork.system(() => store.tenants.countOwnedBy(ADA)),
        ).toBe(1);
        expect(audit.events[0]?.details).toMatchObject({ newAccount: false });
        expect(access.provisioned[1]).toEqual({
          scope: scopeOf(second.business),
          ownerUserId: ADA,
        });
      });

      it('gives one answer for an account that is someone else’s, or does not exist', async () => {
        const adas = await service.createBusiness({ ...VALID, userId: ADA });
        for (const tenantId of [
          adas.tenant.id,
          '018f0000-0000-7000-8000-00000000ffff',
        ]) {
          expect(
            await codeOf(() =>
              service.createBusiness({ ...VALID, userId: BEN, tenantId }),
            ),
          ).toBe(TENANCY_ERRORS.ACCESS_DENIED);
        }
        expect((await tenantOf(adas.tenant.id))?.businessCount).toBe(1);
      });

      it('stops at twenty businesses', async () => {
        const first = await service.createBusiness({ ...VALID, userId: ADA });
        for (let n = 1; n < 20; n += 1) {
          await service.createBusiness({
            ...VALID,
            userId: ADA,
            tenantId: first.tenant.id,
          });
        }
        const refusedBy = await failure(() =>
          service.createBusiness({
            ...VALID,
            userId: ADA,
            tenantId: first.tenant.id,
          }),
        );
        expect(refusedBy.code).toBe(TENANCY_ERRORS.BUSINESS_LIMIT);
        expect(refusedBy.details).toEqual({ max: 20 });
        expect((await tenantOf(first.tenant.id))?.businessCount).toBe(20);
        expect(access.provisioned).toHaveLength(20);
      });

      it('gives the place back when the business cannot be created', async () => {
        const first = await service.createBusiness({ ...VALID, userId: ADA });
        const failing = build({
          access: {
            provisionBusiness: async () => {
              throw new Error('identity is down');
            },
          },
        });
        await expect(
          failing.createBusiness({
            ...VALID,
            userId: ADA,
            tenantId: first.tenant.id,
          }),
        ).rejects.toThrow('identity is down');
        expect((await tenantOf(first.tenant.id))?.businessCount).toBe(1);
      });
    });
  });

  describe('opening a business', () => {
    it('lets only the owner into a business that is being set up', async () => {
      const { business } = await service.createBusiness({
        ...VALID,
        userId: ADA,
      });
      const scope = scopeOf(business);
      expect(await service.openBusiness({ scope, actor: owner() })).toEqual(
        business,
      );
      // Not even with every permission there is.
      for (const actor of [member(), member(['business:update'])]) {
        const refusedBy = await failure(() =>
          service.openBusiness({ scope, actor }),
        );
        expect(refusedBy.code).toBe(TENANCY_ERRORS.BUSINESS_IN_SETUP);
        expect(refusedBy.kind).toBe('forbidden');
      }
    });

    it('lets every member in once set-up is finished', async () => {
      const scope = await openShop();
      const opened = await service.openBusiness({ scope, actor: member() });
      expect(opened).toMatchObject({
        status: 'ACTIVE',
        setupStepsDone: ['chart', 'products'],
      });
    });

    it('finds nothing for a business that does not exist', async () => {
      expect(
        await codeOf(() =>
          service.openBusiness({
            scope: {
              tenantId: '018f0000-0000-7000-8000-00000000f0f0',
              businessId: '018f0000-0000-7000-8000-00000000b0b0',
            },
            actor: owner(),
          }),
        ),
      ).toBe(TENANCY_ERRORS.BUSINESS_NOT_FOUND);
    });
  });

  describe('finishing set-up', () => {
    let scope: BusinessScope;

    beforeEach(async () => {
      scope = scopeOf(
        (await service.createBusiness({ ...VALID, userId: ADA })).business,
      );
      audit.events.length = 0;
    });

    it('opens the business when the last step is finished, in either order', async () => {
      const afterProducts = await service.completeSetupStep({
        scope,
        actor: owner(),
        step: 'products',
      });
      expect(afterProducts).toMatchObject({
        status: 'SETUP',
        setupStepsDone: ['products'],
        version: 2,
      });
      const afterChart = await service.completeSetupStep({
        scope,
        actor: owner(),
        step: 'chart',
      });
      expect(afterChart).toMatchObject({
        status: 'ACTIVE',
        setupStepsDone: ['chart', 'products'],
        version: 3,
      });
      expect(audit.events.map((event) => event.details)).toEqual([
        {
          change: 'setup_step',
          step: 'products',
          status: 'SETUP',
          opened: false,
        },
        { change: 'setup_step', step: 'chart', status: 'ACTIVE', opened: true },
      ]);
    });

    it('changes and records nothing when a step is finished twice', async () => {
      const once = await service.completeSetupStep({
        scope,
        actor: owner(),
        step: 'chart',
      });
      const twice = await service.completeSetupStep({
        scope,
        actor: owner(),
        step: 'chart',
      });
      expect(twice).toEqual(once);
      expect(audit.events).toHaveLength(1);
    });

    it('is the owner’s alone', async () => {
      expect(
        await codeOf(() =>
          service.completeSetupStep({
            scope,
            actor: member(['business:update']),
            step: 'chart',
          }),
        ),
      ).toBe(TENANCY_ERRORS.ACCESS_DENIED);
      expect(
        (await service.openBusiness({ scope, actor: owner() })).setupStepsDone,
      ).toEqual([]);
    });

    it('refuses something that is not a step', async () => {
      for (const step of ['', 'billing', 'CHART']) {
        expect(
          await codeOf(() =>
            service.completeSetupStep({ scope, actor: owner(), step }),
          ),
        ).toBe(TENANCY_ERRORS.SETUP_STEP_INVALID);
      }
    });
  });

  describe('changing what a business is', () => {
    it('changes only what is given, and checks it against the country again', async () => {
      const scope = await openShop();
      const updated = await service.updateBusiness({
        scope,
        actor: owner(),
        changes: {
          name: ' Ada  Stores ',
          legalName: 'Ada Stores Limited',
          legalForm: 'sole',
          registration: {
            tax_id: '654-321',
            reg_no: 'RC 12',
            regime: 'standard',
          },
        },
      });
      expect(updated).toMatchObject({
        name: 'Ada Stores',
        legalName: 'Ada Stores Limited',
        legalForm: 'sole',
        registration: { tax_id: '654321', reg_no: 'RC 12', regime: 'standard' },
        // Untouched.
        currency: 'XTS',
        fiscalYearStartMonth: 7,
        accountingBasis: 'accrual',
        status: 'ACTIVE',
        version: 4,
      });
    });

    it('records which fields changed, never their values', async () => {
      const scope = await openShop();
      await service.updateBusiness({
        scope,
        actor: owner(),
        changes: {
          name: 'Ada Stores',
          registration: { tax_id: '654321', regime: 'small' },
        },
      });
      expect(audit.events).toEqual([
        {
          scope,
          actorUserId: ADA,
          action: 'update',
          entityType: 'core.business',
          entityId: scope.businessId,
          details: { fields: ['name', 'registration'] },
        },
      ]);
      expect(JSON.stringify(audit.events)).not.toMatch(/654321|Ada Stores/);
    });

    it('changes and records nothing when nothing differs', async () => {
      const scope = await openShop();
      const before = await service.openBusiness({ scope, actor: owner() });
      const after = await service.updateBusiness({
        scope,
        actor: owner(),
        changes: { name: 'Ada Shop', legalForm: 'ltd' },
      });
      expect(after).toEqual(before);
      expect(audit.events).toEqual([]);
    });

    it('needs the owner, or the permission', async () => {
      const scope = await openShop();
      expect(
        await codeOf(() =>
          service.updateBusiness({
            scope,
            actor: member(['members:view']),
            changes: { name: 'Taken Over' },
          }),
        ),
      ).toBe(TENANCY_ERRORS.ACCESS_DENIED);
      const allowed = await service.updateBusiness({
        scope,
        actor: member(['business:update']),
        changes: { name: 'Ada Stores' },
      });
      expect(allowed.name).toBe('Ada Stores');
      expect(audit.events[0]?.actorUserId).toBe(BEN);
    });

    it('is closed to everyone but the owner during set-up, permission or not', async () => {
      const { business } = await service.createBusiness({
        ...VALID,
        userId: ADA,
      });
      expect(
        await codeOf(() =>
          service.updateBusiness({
            scope: scopeOf(business),
            actor: member(['business:update']),
            changes: { name: 'Taken Over' },
          }),
        ),
      ).toBe(TENANCY_ERRORS.BUSINESS_IN_SETUP);
    });

    it('refuses a value the country does not accept', async () => {
      const scope = await openShop();
      for (const [changes, code] of [
        [{ name: 'x' }, TENANCY_ERRORS.NAME_INVALID],
        [{ legalForm: 'gmbh' }, TENANCY_ERRORS.LEGAL_FORM_INVALID],
        [
          { registration: { tax_id: '1', regime: 'small' } },
          TENANCY_ERRORS.REGISTRATION_INVALID,
        ],
        // The registration is replaced whole: leaving out a required field
        // is refused.
        [
          { registration: { regime: 'standard' } },
          TENANCY_ERRORS.REGISTRATION_INVALID,
        ],
      ] as const) {
        expect(
          await codeOf(() =>
            service.updateBusiness({ scope, actor: owner(), changes }),
          ),
        ).toBe(code);
      }
      expect(audit.events).toEqual([]);
    });

    it('never lets the currency change', async () => {
      const { business } = await service.createBusiness({
        ...VALID,
        userId: ADA,
      });
      const refusedBy = await failure(() =>
        service.updateBusiness({
          scope: scopeOf(business),
          actor: owner(),
          changes: { currency: 'XXX' },
        }),
      );
      expect(refusedBy.code).toBe(TENANCY_ERRORS.FIELD_LOCKED);
      expect(refusedBy.details).toEqual({ field: 'currency' });
    });

    it('takes the time zone chosen, and fixes it once set-up is finished', async () => {
      const { business } = await service.createBusiness({
        ...VALID,
        userId: ADA,
        timeZone: 'Asia/Dubai',
      });
      expect(business.timeZone).toBe('Asia/Dubai');
      const scope = scopeOf(business);
      expect(
        await service.updateBusiness({
          scope,
          actor: owner(),
          changes: { timeZone: 'Africa/Douala' },
        }),
      ).toMatchObject({ timeZone: 'Africa/Douala' });
      await service.completeSetupStep({ scope, actor: owner(), step: 'chart' });
      await service.completeSetupStep({
        scope,
        actor: owner(),
        step: 'products',
      });
      const refusedBy = await failure(() =>
        service.updateBusiness({
          scope,
          actor: owner(),
          changes: { timeZone: 'Asia/Dubai' },
        }),
      );
      expect(refusedBy.code).toBe(TENANCY_ERRORS.FIELD_LOCKED);
      expect(refusedBy.details).toEqual({ field: 'timeZone' });
      // What it is stays what it was.
      expect(
        await service.openBusiness({ scope, actor: owner() }),
      ).toMatchObject({ timeZone: 'Africa/Douala' });
    });

    it('lets the fiscal year and the basis change during set-up, and not after', async () => {
      const { business } = await service.createBusiness({
        ...VALID,
        userId: ADA,
      });
      const scope = scopeOf(business);
      const during = await service.updateBusiness({
        scope,
        actor: owner(),
        changes: { fiscalYearStartMonth: 1, accountingBasis: 'cash' },
      });
      expect(during).toMatchObject({
        fiscalYearStartMonth: 1,
        accountingBasis: 'cash',
      });
      await service.completeSetupStep({ scope, actor: owner(), step: 'chart' });
      await service.completeSetupStep({
        scope,
        actor: owner(),
        step: 'products',
      });
      for (const [changes, field] of [
        [{ fiscalYearStartMonth: 4 }, 'fiscalYearStartMonth'],
        [{ accountingBasis: 'accrual' }, 'accountingBasis'],
      ] as const) {
        const refusedBy = await failure(() =>
          service.updateBusiness({ scope, actor: owner(), changes }),
        );
        expect(refusedBy.code).toBe(TENANCY_ERRORS.FIELD_LOCKED);
        expect(refusedBy.details).toEqual({ field });
      }
    });

    it('cannot reach another business', async () => {
      const mine = await openShop();
      const theirs = scopeOf(
        (await service.createBusiness({ ...VALID, userId: BEN })).business,
      );
      await service.updateBusiness({
        scope: mine,
        actor: owner(),
        changes: { name: 'Ada Stores' },
      });
      expect(
        (await service.openBusiness({ scope: theirs, actor: owner(BEN) })).name,
      ).toBe('Ada Shop');
    });
  });

  describe('a business’s name, for messages', () => {
    it('is its trading name, or nothing for a business that does not exist', async () => {
      const scope = await openShop();
      expect(await service.businessName(scope)).toBe('Ada Shop');
      expect(
        await service.businessName({
          tenantId: scope.tenantId,
          businessId: '018f0000-0000-7000-8000-00000000b0b0',
        }),
      ).toBeNull();
    });
  });
});
