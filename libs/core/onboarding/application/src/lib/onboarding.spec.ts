import type { StoredSubscription } from '@hk/core/billing/application';
import { ONBOARDING_ERRORS } from '@hk/core/onboarding/domain';
import type { Actor } from '@hk/core/tenancy/application';
import type { Business } from '@hk/core/tenancy/domain';
import { DomainError, isDomainError } from '@hk/platform/universal';
import {
  ONBOARDING_USE_CASES,
  createOnboarding,
  type BusinessScope,
  type OnboardingOptions,
} from './onboarding';

/**
 * The onboarding saga against stand-ins for the four services it asks.
 * Each stand-in keeps what it was asked to do, in order, and fails the
 * next time when told to: that is how a step interrupted half-way is
 * tested.
 *
 * The real services, with the real country packs, are in
 * onboarding.e2e.spec.ts. Every name and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
/** Holds every permission, and is not the owner. */
const manager: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: [
    'accounts:view',
    'accounts:create',
    'periods:view',
    'periods:close',
    'billing:view',
    'billing:manage',
  ],
};

type Part =
  | 'createBusiness'
  | 'openBusiness'
  | 'completeSetupStep'
  | 'createChartFromTemplate'
  | 'importChart'
  | 'openFiscalYear'
  | 'startSubscription';

const world = (
  options: {
    now?: string;
    timeZone?: string;
    fiscalYearStartMonth?: number;
    held?: { hasPasskey: boolean; hasAuthenticator: boolean };
    /** The roles the chart lacks, for whatever products are asked. */
    lacking?: readonly string[];
  } = {},
) => {
  /** Everything that wrote something, in order. */
  const done: string[] = [];
  let failing: Part | null = null;
  const attempt = (part: Part, detail = ''): void => {
    if (failing === part) {
      failing = null;
      throw new Error(`${part} failed`);
    }
    done.push(detail === '' ? part : `${part} ${detail}`);
  };

  let business: Business = {
    id: SHOP.businessId,
    tenantId: SHOP.tenantId,
    country: 'CM',
    name: 'Ada Shop',
    legalName: null,
    legalForm: 'ltd',
    currency: 'XAF',
    timeZone: options.timeZone ?? 'Africa/Douala',
    fiscalYearStartMonth: options.fiscalYearStartMonth ?? 1,
    accountingBasis: 'accrual',
    registration: {},
    status: 'SETUP',
    setupStepsDone: [],
    createdAt: '2027-03-10T09:00:00.000Z',
    version: 1,
  };
  let accounts = 0;
  let periods = 0;
  let subscription: StoredSubscription | null = null;
  /** The products the chart was asked about, each time. */
  const askedRoles: (readonly string[])[] = [];
  let lacking = options.lacking ?? [];

  const services = {
    security: {
      factsFor: async () =>
        options.held ?? { hasPasskey: true, hasAuthenticator: false },
    },
    businesses: {
      createBusiness: async () => {
        attempt('createBusiness');
        return {
          tenant: {
            id: SHOP.tenantId,
            name: 'Ada Shop',
            ownerUserId: owner.userId,
            businessCount: 1,
            createdAt: business.createdAt,
          },
          business,
          mainBranch: { id: id(0xb1), name: 'Main' },
        };
      },
      openBusiness: async () => {
        // Reading: it is not something done.
        if (failing === 'openBusiness') {
          failing = null;
          throw new Error('openBusiness failed');
        }
        return business;
      },
      completeSetupStep: async ({ step }: { step: string }) => {
        attempt('completeSetupStep', step);
        const steps = [
          ...business.setupStepsDone,
          step,
        ] as Business['setupStepsDone'];
        business = {
          ...business,
          setupStepsDone: steps,
          status: steps.length === 2 ? 'ACTIVE' : 'SETUP',
          version: business.version + 1,
        };
        return business;
      },
    },
    chart: {
      listAccounts: async () => Array.from({ length: accounts }, () => ({})),
      createChartFromTemplate: async () => {
        attempt('createChartFromTemplate');
        accounts = 120;
        return [];
      },
      importChart: async ({ csv }: { csv: unknown }) => {
        attempt('importChart', String(csv));
        accounts = 40;
        return [];
      },
      // Reading: it is not something done.
      missingRoles: async ({ products }: { products: readonly string[] }) => {
        askedRoles.push(products);
        return lacking.map((role) => ({
          role,
          template: null,
        }));
      },
    },
    ledger: {
      listPeriods: async () => Array.from({ length: periods }, () => ({})),
      openFiscalYear: async ({ startDate }: { startDate: unknown }) => {
        attempt('openFiscalYear', String(startDate));
        periods = 12;
        return {
          fiscalYear: { id: id(0xfe), startDate, endDate: 'a year later' },
          periods: [],
        };
      },
    },
    billing: {
      getSubscription: async () => subscription,
      startSubscription: async ({
        products,
        cycle,
      }: {
        products: readonly string[];
        cycle: string;
      }) => {
        attempt('startSubscription', `${products.join('+')} ${cycle}`);
        subscription = {
          subscription: { id: id(0x5b), products, cycle },
          trialEndsAt: '2027-04-09T09:00:00.000Z',
          version: 1,
        } as unknown as StoredSubscription;
        return { stored: subscription, trialled: ['core', ...products] };
      },
    },
    clock: { now: () => options.now ?? '2027-03-10T09:00:00.000Z' },
  };
  const onboarding = createOnboarding(services as unknown as OnboardingOptions);
  const books = (actor: Actor = owner) =>
    onboarding.setUpBooks({
      scope: SHOP,
      actor,
      chart: { from: 'template' },
    });
  const products = (actor: Actor = owner) =>
    onboarding.chooseProducts({
      scope: SHOP,
      actor,
      products: ['sales', 'inventory'],
      cycle: 'monthly',
    });
  return {
    onboarding,
    done,
    askedRoles,
    /** From now on, the chart lacks these roles. */
    lack: (roles: readonly string[]) => {
      lacking = roles;
    },
    books,
    products,
    failNext: (part: Part) => {
      failing = part;
    },
    status: () => business.status,
  };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : (error as Error).message;
  }
  return 'nothing was thrown';
};

/** Each step as "key: done" or "key: todo". */
const summary = (progress: {
  steps: { key: string; done: boolean }[];
}): string[] =>
  progress.steps.map((step) => `${step.key}: ${step.done ? 'done' : 'todo'}`);

describe('the onboarding use cases', () => {
  it('all need the server', () => {
    expect(
      Object.values(ONBOARDING_USE_CASES).filter((useCase) => useCase.offline),
    ).toEqual([]);
  });
});

describe('from a new business to one that is open', () => {
  it('creates the business, gives it its books, then its products', async () => {
    const made = world();
    const started = await made.onboarding.startBusiness({
      userId: owner.userId,
      country: 'CM',
      name: 'Ada Shop',
      legalForm: 'ltd',
    });
    expect(started.business.status).toBe('SETUP');
    expect(summary(started.progress)).toEqual([
      'security: done',
      'business: done',
      'books: todo',
      'products: todo',
    ]);

    const books = await made.books();
    expect(books.chartCreated).toBe(true);
    expect(books.fiscalYearOpened).toMatchObject({ startDate: '2027-01-01' });
    expect(books.progress.next).toBe('products');
    expect(books.business.status).toBe('SETUP');

    const products = await made.products();
    expect(products.started).toBe(true);
    expect(products.subscription.trialEndsAt).toBe('2027-04-09T09:00:00.000Z');
    expect(products.progress).toMatchObject({ next: null, complete: true });
    expect(products.business.status).toBe('ACTIVE');

    expect(made.done).toEqual([
      'createBusiness',
      'createChartFromTemplate',
      'openFiscalYear 2027-01-01',
      'completeSetupStep chart',
      'startSubscription sales+inventory monthly',
      'completeSetupStep products',
    ]);
  });

  it.each([
    ['a passkey', { hasPasskey: true, hasAuthenticator: false }],
    ['the authenticator', { hasPasskey: false, hasAuthenticator: true }],
  ])('creates the business of a person with %s', async (_label, held) => {
    const made = world({ held });
    await made.onboarding.startBusiness({
      userId: owner.userId,
      country: 'CM',
      name: 'Ada Shop',
      legalForm: 'ltd',
    });
    expect(made.done).toEqual(['createBusiness']);
  });

  it('creates none for a person with neither, and says what to do first (ADR 0094)', async () => {
    const made = world({
      held: { hasPasskey: false, hasAuthenticator: false },
    });
    expect(
      await errorOf(() =>
        made.onboarding.startBusiness({
          userId: owner.userId,
          country: 'CM',
          name: 'Ada Shop',
          legalForm: 'ltd',
        }),
      ),
    ).toBe(ONBOARDING_ERRORS.STRONG_FACTOR_REQUIRED);
    expect(made.done).toEqual([]);
  });

  it('takes the two steps in either order', async () => {
    const made = world();
    const products = await made.products();
    expect(summary(products.progress)).toEqual([
      'security: done',
      'business: done',
      'books: todo',
      'products: done',
    ]);
    expect(products.business.status).toBe('SETUP');
    const books = await made.books();
    expect(books.business.status).toBe('ACTIVE');
    // What each step answers already counts the other.
    expect(books.progress).toMatchObject({ next: null, complete: true });
  });

  it('imports the chart when a file is given', async () => {
    const made = world();
    const books = await made.onboarding.setUpBooks({
      scope: SHOP,
      actor: owner,
      chart: { from: 'import', csv: 'code,name' },
    });
    expect(books.chartCreated).toBe(true);
    expect(made.done).toEqual([
      'importChart code,name',
      'openFiscalYear 2027-01-01',
      'completeSetupStep chart',
    ]);
  });
});

/**
 * FAILURE-PATH TESTS FOR A MONEY PATH (ADR 0145), written and merged before
 * the code (PR 262) and marked `it.failing`. When the code landed,
 * `it.failing` became `it` and nothing else in a test changed. If a test looks wrong,
 * stop and raise it. Do not edit it to make the code pass.
 */
describe('choosing products for a chart that lacks their accounts (ADR 0145)', () => {
  it('refuses, names how many and the first, and starts nothing', async () => {
    const made = world({ lacking: ['vat.output', 'inventory.goods'] });
    await made.books();
    made.done.length = 0;
    let refusal: unknown = null;
    try {
      await made.products();
    } catch (error) {
      refusal = error;
    }
    expect(isDomainError(refusal) && refusal.code).toBe(
      ONBOARDING_ERRORS.CHART_ROLES_MISSING,
    );
    expect(isDomainError(refusal) && refusal.kind).toBe('validation');
    expect(isDomainError(refusal) && refusal.details).toEqual({
      count: 2,
      first: 'vat.output',
    });
    expect(made.done).toEqual([]);
    expect(made.status()).toBe('SETUP');
  });

  it('asks the chart about the products chosen, before the subscription', async () => {
    const made = world();
    await made.books();
    await made.products();
    expect(made.askedRoles).toEqual([['sales', 'inventory']]);
  });

  it('starts the subscription when the chart holds every role', async () => {
    const made = world();
    await made.books();
    const chosen = await made.products();
    expect(chosen.started).toBe(true);
    expect(made.done).toContain('startSubscription sales+inventory monthly');
  });

  it('keeps the subscription a business has, without asking the chart', async () => {
    const made = world();
    await made.products();
    made.askedRoles.length = 0;
    made.lack(['vat.output']);
    const again = await made.onboarding.chooseProducts({
      scope: SHOP,
      actor: owner,
      products: ['purchases'],
      cycle: 'monthly',
    });
    expect(again.started).toBe(false);
    expect(made.askedRoles).toEqual([]);
  });
});

describe('choosing products before the books (ADR 0146)', () => {
  it('checks no chart there is not, and leaves the check to the books', async () => {
    const made = world({ lacking: ['vat.output'] });
    const chosen = await made.products();
    expect(chosen.started).toBe(true);
    expect(made.askedRoles).toEqual([]);
  });
});

describe('the first fiscal year', () => {
  it('is the one that holds today, for the month the business’s year starts in', async () => {
    const july = world({ fiscalYearStartMonth: 7 });
    expect((await july.books()).fiscalYearOpened).toMatchObject({
      startDate: '2026-07-01',
    });
  });

  it('goes by the business’s own day, not the server’s', async () => {
    // 23:30 UTC on 31 December is already 1 January in Douala.
    const douala = world({ now: '2026-12-31T23:30:00.000Z' });
    expect((await douala.books()).fiscalYearOpened).toMatchObject({
      startDate: '2027-01-01',
    });
    const utc = world({ now: '2026-12-31T23:30:00.000Z', timeZone: 'UTC' });
    expect((await utc.books()).fiscalYearOpened).toMatchObject({
      startDate: '2026-01-01',
    });
  });
});

describe('a step asked for twice', () => {
  it('does nothing the second time', async () => {
    const made = world();
    await made.books();
    await made.products();
    made.done.length = 0;

    const books = await made.books();
    expect(books).toMatchObject({
      chartCreated: false,
      fiscalYearOpened: null,
    });
    const products = await made.products();
    expect(products.started).toBe(false);
    expect(products.progress.complete).toBe(true);
    expect(made.done).toEqual([]);
  });

  it('keeps the chart a business has, whatever is asked', async () => {
    const made = world();
    await made.books();
    made.done.length = 0;
    const again = await made.onboarding.setUpBooks({
      scope: SHOP,
      actor: owner,
      chart: { from: 'import', csv: 'another chart' },
    });
    expect(again.chartCreated).toBe(false);
    expect(made.done).toEqual([]);
  });

  it('keeps the subscription a business has, whatever is asked', async () => {
    const made = world();
    const first = await made.products();
    made.done.length = 0;
    const again = await made.onboarding.chooseProducts({
      scope: SHOP,
      actor: owner,
      products: ['hr'],
      cycle: 'yearly',
    });
    expect(again.started).toBe(false);
    expect(again.subscription).toEqual(first.subscription);
    expect(made.done).toEqual([]);
  });
});

describe('a step interrupted half-way', () => {
  it.each<[Part, string[], string[]]>([
    [
      'createChartFromTemplate',
      [],
      [
        'createChartFromTemplate',
        'openFiscalYear 2027-01-01',
        'completeSetupStep chart',
      ],
    ],
    [
      'openFiscalYear',
      ['createChartFromTemplate'],
      ['openFiscalYear 2027-01-01', 'completeSetupStep chart'],
    ],
    [
      'completeSetupStep',
      ['createChartFromTemplate', 'openFiscalYear 2027-01-01'],
      ['completeSetupStep chart'],
    ],
  ])(
    'the books, when %s fails: asked again, only the rest is done',
    async (part, before, after) => {
      const made = world();
      made.failNext(part);
      expect(await errorOf(() => made.books())).toBe(`${part} failed`);
      expect(made.done).toEqual(before);
      // Where it stopped can be seen.
      const between = await made.onboarding.getProgress({
        scope: SHOP,
        actor: owner,
      });
      expect(between.next).toBe('books');
      expect(between.steps.find(({ key }) => key === 'books')?.parts).toEqual({
        chart: before.includes('createChartFromTemplate'),
        fiscalYear: before.includes('openFiscalYear 2027-01-01'),
        marked: false,
      });

      made.done.length = 0;
      const again = await made.books();
      expect(made.done).toEqual(after);
      expect(again.progress.next).toBe('products');
      expect(again.chartCreated).toBe(
        after.includes('createChartFromTemplate'),
      );
    },
  );

  it.each<[Part, string[], string[]]>([
    [
      'startSubscription',
      [],
      [
        'startSubscription sales+inventory monthly',
        'completeSetupStep products',
      ],
    ],
    [
      'completeSetupStep',
      ['startSubscription sales+inventory monthly'],
      ['completeSetupStep products'],
    ],
  ])(
    'the products, when %s fails: asked again, only the rest is done',
    async (part, before, after) => {
      const made = world();
      await made.books();
      made.done.length = 0;
      made.failNext(part);
      expect(await errorOf(() => made.products())).toBe(`${part} failed`);
      expect(made.done).toEqual(before);
      // Not open yet: the step is not marked.
      expect(made.status()).toBe('SETUP');

      made.done.length = 0;
      const again = await made.products();
      expect(made.done).toEqual(after);
      expect(again.started).toBe(after.length === 2);
      expect(again.business.status).toBe('ACTIVE');
    },
  );
});

describe('who sets a business up', () => {
  it('only its owner, whatever permissions someone else holds', async () => {
    const made = world();
    expect(await errorOf(() => made.books(manager))).toBe(
      ONBOARDING_ERRORS.ACCESS_DENIED,
    );
    expect(await errorOf(() => made.products(manager))).toBe(
      ONBOARDING_ERRORS.ACCESS_DENIED,
    );
    expect(
      await errorOf(() =>
        made.onboarding.getProgress({ scope: SHOP, actor: manager }),
      ),
    ).toBe(ONBOARDING_ERRORS.ACCESS_DENIED);
    expect(made.done).toEqual([]);
  });

  it('nobody, when tenancy does not let them in', async () => {
    const made = world();
    made.failNext('openBusiness');
    expect(await errorOf(() => made.books())).toBe('openBusiness failed');
    expect(made.done).toEqual([]);
  });
});

describe('where a business is', () => {
  it('is told from what the services hold, at each point', async () => {
    const made = world();
    const ask = async () =>
      summary(await made.onboarding.getProgress({ scope: SHOP, actor: owner }));
    expect(await ask()).toEqual([
      'security: done',
      'business: done',
      'books: todo',
      'products: todo',
    ]);
    await made.books();
    expect(await ask()).toEqual([
      'security: done',
      'business: done',
      'books: done',
      'products: todo',
    ]);
    await made.products();
    expect(await ask()).toEqual([
      'security: done',
      'business: done',
      'books: done',
      'products: done',
    ]);
    expect(
      (await made.onboarding.getProgress({ scope: SHOP, actor: owner }))
        .complete,
    ).toBe(true);
  });
});

describe("a person's businesses", () => {
  const person = id(0xa1);
  const scopeOf = (n: number): BusinessScope => ({
    tenantId: id(0xf000 + n),
    businessId: id(0xb000 + n),
  });

  /** Stand-ins for identity and tenancy, holding three businesses. */
  const lister = (
    rows: {
      n: number;
      name: string;
      status: Business['status'];
      isOwner: boolean;
      roleKey: string | null;
      /** The membership ends between the list and the question. */
      endsMidway?: boolean;
    }[],
  ) =>
    createOnboarding({
      access: {
        listBusinesses: async () => rows.map(({ n }) => scopeOf(n)),
        authorize: async ({ businessId }: { businessId: string }) => {
          const row = rows.find(
            ({ n }) => scopeOf(n).businessId === businessId,
          );
          if (!row || row.endsMidway) {
            throw new DomainError('IDENTITY_ACCESS_DENIED', 'No.', {
              kind: 'forbidden',
            });
          }
          return {
            ...scopeOf(row.n),
            isOwner: row.isOwner,
            roleKey: row.roleKey,
            permissions: [],
            branchIds: null,
          };
        },
      },
      businesses: {
        openBusiness: async ({
          scope,
          actor,
        }: {
          scope: BusinessScope;
          actor: Actor;
        }) => {
          const row = rows.find(
            ({ n }) => scopeOf(n).businessId === scope.businessId,
          );
          if (!row) throw new Error('unknown business');
          if (row.status === 'SETUP' && !actor.isOwner) {
            throw new DomainError('TENANCY_BUSINESS_IN_SETUP', 'Not yet.', {
              kind: 'forbidden',
            });
          }
          return {
            id: scope.businessId,
            tenantId: scope.tenantId,
            name: row.name,
            country: 'CM',
            currency: 'XAF',
            status: row.status,
          } as unknown as Business;
        },
      },
    } as unknown as OnboardingOptions);

  it('lists the ones the person can enter, by name, with what they are there', async () => {
    const onboarding = lister([
      {
        n: 1,
        name: 'Zed Hardware',
        status: 'ACTIVE',
        isOwner: false,
        roleKey: 'cashier',
      },
      {
        n: 2,
        name: 'Ada Boutique',
        status: 'SETUP',
        isOwner: true,
        roleKey: 'owner',
      },
      {
        n: 3,
        name: 'Mid Bakery',
        status: 'ACTIVE',
        isOwner: false,
        roleKey: null,
      },
    ]);

    const listed = await onboarding.listMyBusinesses({ userId: person });

    expect(listed).toEqual([
      {
        ...scopeOf(2),
        name: 'Ada Boutique',
        country: 'CM',
        currency: 'XAF',
        status: 'SETUP',
        isOwner: true,
        roleKey: 'owner',
      },
      {
        ...scopeOf(3),
        name: 'Mid Bakery',
        country: 'CM',
        currency: 'XAF',
        status: 'ACTIVE',
        isOwner: false,
        roleKey: null,
      },
      {
        ...scopeOf(1),
        name: 'Zed Hardware',
        country: 'CM',
        currency: 'XAF',
        status: 'ACTIVE',
        isOwner: false,
        roleKey: 'cashier',
      },
    ]);
  });

  it('leaves out a business being set up by someone else (Henson, 2026-12-11)', async () => {
    const onboarding = lister([
      {
        n: 1,
        name: 'Their Shop',
        status: 'SETUP',
        isOwner: false,
        roleKey: 'manager',
      },
      {
        n: 2,
        name: 'Open Shop',
        status: 'ACTIVE',
        isOwner: false,
        roleKey: 'manager',
      },
    ]);

    const listed = await onboarding.listMyBusinesses({ userId: person });

    expect(listed.map(({ name }) => name)).toEqual(['Open Shop']);
  });

  it('leaves out a membership that ends while the list is made', async () => {
    const onboarding = lister([
      {
        n: 1,
        name: 'Gone',
        status: 'ACTIVE',
        isOwner: false,
        roleKey: null,
        endsMidway: true,
      },
      { n: 2, name: 'Kept', status: 'ACTIVE', isOwner: true, roleKey: 'owner' },
    ]);

    const listed = await onboarding.listMyBusinesses({ userId: person });

    expect(listed.map(({ name }) => name)).toEqual(['Kept']);
  });

  it('is empty for a person in no business', async () => {
    expect(await lister([]).listMyBusinesses({ userId: person })).toEqual([]);
  });

  it('fails, rather than hide a business, when something else goes wrong', async () => {
    const onboarding = createOnboarding({
      access: {
        listBusinesses: async () => [scopeOf(1)],
        authorize: async () => {
          throw new Error('database unreachable');
        },
      },
    } as unknown as OnboardingOptions);

    await expect(
      onboarding.listMyBusinesses({ userId: person }),
    ).rejects.toThrow('database unreachable');
  });
});

describe('checking registration numbers (ADR 0139)', () => {
  const person = id(0xa2);
  const scopeOf = (n: number): BusinessScope => ({
    tenantId: id(0xf100 + n),
    businessId: id(0xb100 + n),
  });
  const rows = [
    { n: 1, name: 'Ada Boutique', country: 'CM', isOwner: true },
    { n: 2, name: 'Ada Workshop', country: 'CM', isOwner: true },
    { n: 3, name: 'Their Hardware', country: 'CM', isOwner: false },
    { n: 4, name: 'Ada Trading', country: 'AE', isOwner: true },
  ];

  const checker = () => {
    const compared: { country: string; names: string[] }[] = [];
    const onboarding = createOnboarding({
      access: {
        listBusinesses: async () => rows.map(({ n }) => scopeOf(n)),
        authorize: async ({ businessId }: { businessId: string }) => {
          const row = rows.find(
            ({ n }) => scopeOf(n).businessId === businessId,
          );
          if (!row) throw new Error('unknown business');
          return {
            ...scopeOf(row.n),
            isOwner: row.isOwner,
            roleKey: row.isOwner ? 'owner' : 'manager',
            permissions: [],
            branchIds: null,
          };
        },
      },
      businesses: {
        openBusiness: async ({ scope }: { scope: BusinessScope }) => {
          const row = rows.find(
            ({ n }) => scopeOf(n).businessId === scope.businessId,
          );
          if (!row) throw new Error('unknown business');
          return {
            id: scope.businessId,
            name: row.name,
            country: row.country,
            registration: { niu: `M0000000000${String(row.n)}A` },
          } as unknown as Business;
        },
        findSharedRegistration: ({
          country,
          others,
        }: {
          country: string;
          others: readonly { name: string }[];
        }) => {
          compared.push({ country, names: others.map(({ name }) => name) });
          return [];
        },
      },
    } as unknown as OnboardingOptions);
    return { onboarding, compared };
  };

  it('compares only the businesses the person owns, in the same country', async () => {
    const { onboarding, compared } = checker();
    await onboarding.checkRegistration({
      userId: person,
      country: 'CM',
      registration: { niu: 'M000000000001A' },
    });
    expect(compared).toEqual([
      { country: 'CM', names: ['Ada Boutique', 'Ada Workshop'] },
    ]);
  });

  it('leaves out the business being changed', async () => {
    const { onboarding, compared } = checker();
    await onboarding.checkRegistration({
      userId: person,
      country: 'CM',
      registration: {},
      businessId: scopeOf(1).businessId,
    });
    expect(compared).toEqual([{ country: 'CM', names: ['Ada Workshop'] }]);
  });
});
