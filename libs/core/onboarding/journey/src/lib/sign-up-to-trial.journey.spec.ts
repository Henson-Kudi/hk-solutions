import { randomBytes } from 'node:crypto';
import {
  createAccountLedger,
  createLedger,
  createPackLedgerProfiles,
  type LedgerService,
} from '@hk/core/ledger/application';
import {
  createChartOfAccounts,
  createChartReader,
  createPackChartProfiles,
  type ChartOfAccountsService,
} from '@hk/core/accounts/application';
import { accountWithRole, type Account } from '@hk/core/accounts/domain';
import {
  PgAccountRepository,
  accountsTables,
  createPgAccountsUnitOfWork,
  type AccountsTables,
} from '@hk/core/accounts/infra-pg';
import {
  BILLING_STAFF_PERMISSIONS,
  createBilling,
  createCharging,
  createUsageReader,
  type BillingService,
  type ChargingService,
  type StoredCharge,
  type UsageReader,
} from '@hk/core/billing/application';
import { AE_BOOK, CM_BOOK, type PriceBook } from '@hk/core/billing/domain';
import {
  PgChargeRepository,
  PgCreditLedger,
  PgPaymentLog,
  PgPriceBookStore,
  PgSubscriptionRepository,
  billingTables,
  createPgBillingUnitOfWork,
  type BillingTables,
} from '@hk/core/billing/infra-pg';
import {
  createFakeEmailSender,
  createFakeSmsSender,
  createFakeWhatsAppSender,
  createMessenger,
} from '@hk/core/comms/application';
import {
  createBillingEntitlements,
  createBillingPolicy,
  createEntitlements,
  type EntitlementsService,
} from '@hk/core/entitlements/application';
import { addDays } from '@hk/core/entitlements/domain';
import {
  PgClaimRepository,
  PgPolicyStore,
  createPgEntitlementsUnitOfWork,
  entitlementsTables,
  type EntitlementsTables,
} from '@hk/core/entitlements/infra-pg';
import {
  createAccess,
  createAccounts,
  createMemberCounts,
  type AccessService,
  type Accounts,
} from '@hk/core/identity/application';
import {
  PgMembershipDirectory,
  PgMembershipRepository,
  PgOtpRepository,
  PgPasswordAttemptsRepository,
  PgRoleRepository,
  PgSessionRepository,
  PgUserRepository,
  accessTables,
  createArgon2idPasswordHasher,
  createHmacOtpCodec,
  createPgAccessUnitOfWork,
  createPgIdentityUnitOfWork,
  identityTables,
  type AccessTables,
  type IdentityTables,
} from '@hk/core/identity/infra-pg';
import {
  PgLedgerRepository,
  createPgLedgerUnitOfWork,
  ledgerIntegrityStatements,
  ledgerTables,
  type LedgerTables,
} from '@hk/core/ledger/infra-pg';
import {
  createOnboarding,
  type OnboardingService,
} from '@hk/core/onboarding/application';
import {
  createBusinessGate,
  createBusinessProfiles,
  createBusinessToday,
  createBusinesses,
  createLocationCounts,
  createLocations,
  type BusinessesService,
  type LocationsService,
} from '@hk/core/tenancy/application';
import {
  PgBranchRepository,
  PgBusinessRepository,
  PgTenantRepository,
  PgWarehouseRepository,
  createPgTenancyUnitOfWork,
  tenancyTables,
  type TenancyTables,
} from '@hk/core/tenancy/infra-pg';
import { aePack } from '@hk/country-packs/ae';
import { cmPack } from '@hk/country-packs/cm';
import { createPackRegistry, type CountryPack } from '@hk/country-packs/kernel';
import {
  createDatabase,
  requireTenantContext,
  runWithTenantContext,
  withTenantTransaction,
  type Database,
} from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import {
  Decimal,
  FixedClock,
  createUuidV7Generator,
  isDomainError,
} from '@hk/platform/universal';

/**
 * From a person who signs up to a business on trial, for Cameroon and for
 * the UAE (plan row 3.10): identity, tenancy, the chart of accounts, the
 * ledger, entitlements, billing and onboarding, wired to one another as
 * the server will wire them, on one PostgreSQL database, with each
 * country's real pack.
 *
 * This is where a claim one service makes about another is tested with
 * the other service really there (ADR 0056). Nothing stands in for a
 * service of core. What is not real:
 *
 * - the senders of messages, so that nothing leaves the machine;
 * - the price books, whose prices are invented;
 * - a payment's confirmation, which core/payments will send: the tests
 *   send it as it will.
 *
 * There is no HTTP layer yet (row 3.11), so "end to end" means from the
 * use case a route will call, down to the database and back.
 *
 * Every name, phone number, address, registration number and password
 * here is invented.
 */
const PASSWORD = 'Sunrise42-blue'; // gitleaks:allow (made up for the tests)

/**
 * Half past eleven at night on 31 December, in UTC. In Douala and in
 * Dubai it is already 1 January 2027: a business's first fiscal year is
 * the one that holds its own today (ADR 0055).
 */
const START = '2026-12-31T23:30:00.000Z';

type Tables = IdentityTables &
  AccessTables &
  TenancyTables &
  AccountsTables &
  LedgerTables &
  EntitlementsTables &
  BillingTables;

interface Scope {
  tenantId: string;
  businessId: string;
}

interface Actor {
  userId: string;
  isOwner: boolean;
  permissions: readonly string[];
}

interface Fixture {
  pack: CountryPack;
  book: PriceBook;
  signUpBy: 'phone' | 'email';
  business: {
    name: string;
    legalForm: string;
    registration: Record<string, string>;
  };
  currency: string;
  timeZone: string;
  products: readonly ('sales' | 'inventory' | 'accounting')[];
  /** The template's share capital account: it holds no role. */
  capitalCode: string;
  capital: string;
}

const FIXTURES: Fixture[] = [
  {
    pack: cmPack,
    book: CM_BOOK,
    signUpBy: 'phone',
    business: {
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
    },
    currency: 'XAF',
    timeZone: 'Africa/Douala',
    products: ['sales', 'inventory'],
    capitalCode: '101',
    capital: '5000000',
  },
  {
    pack: aePack,
    book: AE_BOOK,
    signUpBy: 'email',
    business: {
      name: 'Mina Trading',
      legalForm: 'llc',
      registration: {
        vat_status: 'not_registered',
        emirate: 'dubai',
        establishment: 'mainland',
      },
    },
    currency: 'AED',
    timeZone: 'Asia/Dubai',
    products: ['sales', 'accounting'],
    capitalCode: '3100',
    capital: '50000.00',
  },
];

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('from sign-up to a business on trial', () => {
  let schema: TestSchema<Tables>;
  let database: Database;
  let clock: FixedClock;
  let sms: ReturnType<typeof createFakeSmsSender>;
  let email: ReturnType<typeof createFakeEmailSender>;

  let accounts: Accounts;
  let access: AccessService;
  let businesses: BusinessesService;
  let chart: ChartOfAccountsService;
  let ledger: LedgerService;
  let entitlements: EntitlementsService;
  let billing: BillingService;
  let onboarding: OnboardingService;
  /** Billing with a store that cannot save a subscription. */
  let brokenBilling: BillingService;
  let charging: ChargingService;
  /** Charging on a server that stops right after the claims are written. */
  let stoppingCharging: ChargingService;
  let usage: UsageReader;
  let locations: LocationsService;

  let people = 0;

  const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
    try {
      await action();
    } catch (error) {
      return isDomainError(error) ? error.code : (error as Error).message;
    }
    return 'nothing was thrown';
  };

  const codeIn = (text: string | undefined): string =>
    /\b(\d{6})\b/.exec(text ?? '')?.[1] ?? '';

  /** A person who signed up and proved the phone number or address is theirs. */
  const signUp = async (by: Fixture['signUpBy']): Promise<string> => {
    people += 1;
    const identifier =
      by === 'phone'
        ? `+2376000001${String(people).padStart(2, '0')}`
        : `owner${people}@example.test`;
    const signedUp = await accounts.signUp({
      name: 'Ada Example',
      [by]: identifier,
      password: PASSWORD,
    });
    expect(signedUp.codeSent.channel).toBe(by === 'phone' ? 'sms' : 'email');
    const code = codeIn((by === 'phone' ? sms : email).last()?.text);
    const verified = await accounts.verifyCode({ identifier, code });
    expect(verified.complete).toBe(true);
    return signedUp.userId;
  };

  /** The person, as identity vouches for them in the business. */
  const actorIn = async (userId: string, scope: Scope): Promise<Actor> => {
    const who = await access.authorize({
      userId,
      businessId: scope.businessId,
    });
    return { userId, isOwner: who.isOwner, permissions: who.permissions };
  };

  const start = async (fixture: Fixture) => {
    const userId = await signUp(fixture.signUpBy);
    const made = await onboarding.startBusiness({
      ...fixture.business,
      userId,
      country: fixture.pack.code,
    });
    const scope: Scope = {
      tenantId: made.business.tenantId,
      businessId: made.business.id,
    };
    return { userId, scope, made, owner: await actorIn(userId, scope) };
  };

  const claimsOf = async (scope: Scope): Promise<string[]> =>
    (
      await schema.admin.query(
        `select source, product, ends_at from ${schema.name}.entitlement_claims
          where business_id = $1 order by product`,
        [scope.businessId],
      )
    ).rows.map(
      (row) =>
        `${row.source} ${row.product} ${new Date(row.ends_at).toISOString()}`,
    );

  const subscriptionsOf = async (scope: Scope): Promise<number> =>
    Number(
      (
        await schema.admin.query(
          `select count(*) as n from ${schema.name}.billing_subscriptions
            where business_id = $1`,
          [scope.businessId],
        )
      ).rows[0].n,
    );

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'journey',
      define: (pgSchema) => ({
        ...identityTables(pgSchema),
        ...accessTables(pgSchema),
        ...tenancyTables(pgSchema),
        ...accountsTables(pgSchema),
        ...ledgerTables(pgSchema),
        ...entitlementsTables(pgSchema),
        ...billingTables(pgSchema),
      }),
    });
    for (const statement of ledgerIntegrityStatements({
      schema: schema.name,
      appRole: `${schema.name}_app`,
    })) {
      await schema.admin.query(statement);
    }
    // One database object: a unit of work joins another only on the same one.
    database = createDatabase({
      url: schema.appUrl,
      name: 'journey-spec',
      maxConnections: 12,
    });

    const tables = schema.tables;
    clock = new FixedClock(START);
    const now = { now: () => clock.now().toISOString() };
    const newId = createUuidV7Generator();
    const packs = createPackRegistry([cmPack, aePack]);
    sms = createFakeSmsSender(clock);
    email = createFakeEmailSender(clock);

    // Entitlements: asked by identity and by billing, inside their units of work.
    const entitlementsStorage = {
      claims: new PgClaimRepository(tables),
      policies: new PgPolicyStore(tables),
      unitOfWork: createPgEntitlementsUnitOfWork(database),
    };
    entitlements = createEntitlements({
      ...entitlementsStorage,
      clock: now,
      newId,
    });

    // Identity.
    const users = new PgUserRepository(tables);
    accounts = createAccounts({
      users,
      otps: new PgOtpRepository(tables),
      sessions: new PgSessionRepository(tables),
      passwordAttempts: new PgPasswordAttemptsRepository(tables),
      unitOfWork: createPgIdentityUnitOfWork(database),
      passwordHasher: createArgon2idPasswordHasher({
        memoryKiB: 64,
        passes: 2,
        parallelism: 1,
      }),
      otpCodec: createHmacOtpCodec(randomBytes(32)),
      messenger: createMessenger({
        sms,
        email,
        whatsapp: createFakeWhatsAppSender(clock),
      }),
      clock,
      newId,
      appName: 'HK',
    });
    const membershipRows = new PgMembershipRepository(tables);
    const accessUnitOfWork = createPgAccessUnitOfWork(database);
    access = createAccess({
      users,
      roles: new PgRoleRepository(tables),
      memberships: membershipRows,
      directory: new PgMembershipDirectory(tables),
      unitOfWork: accessUnitOfWork,
      entitlements,
      clock,
      newId,
    });

    // Tenancy, and what it answers the others.
    const businessRows = new PgBusinessRepository(tables);
    const branchRows = new PgBranchRepository(tables);
    const warehouseRows = new PgWarehouseRepository(tables);
    const tenancyUnitOfWork = createPgTenancyUnitOfWork(database);
    locations = createLocations({
      businesses: businessRows,
      branches: branchRows,
      warehouses: warehouseRows,
      unitOfWork: tenancyUnitOfWork,
      clock,
      newId,
    });
    businesses = createBusinesses({
      tenants: new PgTenantRepository(tables),
      businesses: businessRows,
      branches: branchRows,
      unitOfWork: tenancyUnitOfWork,
      packs,
      access,
      clock,
      newId,
    });
    const gate = createBusinessGate({
      businesses: businessRows,
      branches: branchRows,
    });
    const business = createBusinessProfiles({
      businesses: businessRows,
      packs,
    });

    // The chart of accounts and the ledger. Today is each business's own (ADR 0059).
    const today = createBusinessToday({ businesses: businessRows, clock });
    const accountRows = new PgAccountRepository(tables);
    const ledgerRows = new PgLedgerRepository(tables, newId);
    const chartReader = createChartReader(accountRows);
    const ledgerProfiles = createPackLedgerProfiles({ business, packs });
    chart = createChartOfAccounts({
      accounts: accountRows,
      ledger: createAccountLedger({
        ledger: ledgerRows,
        chart: chartReader,
        profiles: ledgerProfiles,
        newId,
        today,
      }),
      profiles: createPackChartProfiles({
        business,
        packs,
        enabledProducts: () => {
          const { tenantId, businessId } = requireTenantContext();
          return entitlements.enabledProducts({ tenantId, businessId });
        },
      }),
      gate,
      unitOfWork: createPgAccountsUnitOfWork(database),
      newId,
    });
    ledger = createLedger({
      ledger: ledgerRows,
      chart: chartReader,
      profiles: ledgerProfiles,
      gate,
      unitOfWork: createPgLedgerUnitOfWork(database),
      newId,
      today,
    });

    // Billing, with entitlements behind its two ports.
    const billingStorage = {
      priceBooks: new PgPriceBookStore(tables),
      subscriptions: new PgSubscriptionRepository(tables),
      unitOfWork: createPgBillingUnitOfWork(database),
    };
    // What a business uses: identity counts users, tenancy its places (ADR 0060).
    usage = createUsageReader([
      createMemberCounts({
        memberships: membershipRows,
        unitOfWork: accessUnitOfWork,
      }),
      createLocationCounts({
        branches: branchRows,
        warehouses: warehouseRows,
        unitOfWork: tenancyUnitOfWork,
      }),
    ]);
    const forBilling = createBillingEntitlements({
      entitlements,
      ...entitlementsStorage,
    });
    const billingParts = {
      profiles: business,
      usage,
      trials: forBilling,
      clock: now,
      newId,
    };
    billing = createBilling({ ...billingStorage, ...billingParts });
    brokenBilling = createBilling({
      ...billingStorage,
      ...billingParts,
      subscriptions: {
        getSubscription: () => billingStorage.subscriptions.getSubscription(),
        saveSubscription: (stored) =>
          billingStorage.subscriptions.saveSubscription(stored),
        insertSubscription: async () => {
          throw new Error('the subscription could not be saved');
        },
      },
    });

    const chargingParts = {
      ...billingStorage,
      charges: new PgChargeRepository(tables),
      credit: new PgCreditLedger(tables),
      payments: new PgPaymentLog(tables, newId),
      profiles: business,
      usage,
      policy: createBillingPolicy({
        entitlements,
        settings: {
          priceMoveNoticeDays: 30,
          renewalLeadDays: 7,
          chargeValidDays: 7,
        },
      }),
      clock: now,
      newId,
    };
    charging = createCharging({ ...chargingParts, claims: forBilling });
    stoppingCharging = createCharging({
      ...chargingParts,
      claims: {
        setSubscription: async (input) => {
          await forBilling.setSubscription(input);
          throw new Error('the server stopped after the claims were written');
        },
      },
    });

    onboarding = createOnboarding({
      businesses,
      chart,
      ledger,
      billing,
      clock: now,
    });

    const pricing = {
      staffId: newId(),
      permissions: [BILLING_STAFF_PERMISSIONS.priceBooks],
    };
    for (const fixture of FIXTURES) {
      await billing.publishPriceBook({ staff: pricing, book: fixture.book });
    }
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  describe.each(FIXTURES)('in $pack.code', (fixture) => {
    const { pack, book } = fixture;
    let userId: string;
    let scope: Scope;
    let owner: Actor;
    let accountsMade: Account[];

    /** Someone who works there, and is not its owner. */
    const colleague: Actor = {
      userId: '018f0000-0000-7000-8000-0000000000c1',
      isOwner: false,
      permissions: ['accounts:view'],
    };

    it('a person signs up and proves who they are', async () => {
      userId = await signUp(fixture.signUpBy);
      expect(await access.listBusinesses({ userId })).toEqual([]);
    });

    it('they create their business: in set-up, with its country’s currency and time zone', async () => {
      const made = await onboarding.startBusiness({
        ...fixture.business,
        userId,
        country: pack.code,
      });
      scope = {
        tenantId: made.business.tenantId,
        businessId: made.business.id,
      };
      expect(made.business).toMatchObject({
        country: pack.code,
        status: 'SETUP',
        currency: fixture.currency,
        timeZone: fixture.timeZone,
        fiscalYearStartMonth: pack.fiscal.defaultYearStartMonth,
      });
      expect(made.mainBranch.isMain).toBe(true);
      expect(made.progress).toMatchObject({ next: 'books', complete: false });
      expect(await access.listBusinesses({ userId })).toEqual([scope]);
    });

    it('identity lets them in as its owner, with no product’s permissions yet', async () => {
      owner = await actorIn(userId, scope);
      expect(owner.isOwner).toBe(true);
      expect(owner.permissions).toContain('accounts:view');
      expect(owner.permissions).not.toContain('invoices:view');
    });

    it('lets nobody else in while it is being set up', async () => {
      expect(
        await errorOf(() => chart.listAccounts({ scope, actor: colleague })),
      ).toBe('TENANCY_BUSINESS_IN_SETUP');
      expect(
        await errorOf(() => ledger.listPeriods({ scope, actor: colleague })),
      ).toBe('TENANCY_BUSINESS_IN_SETUP');
    });

    it('gets its books: the pack’s chart, and the fiscal year that holds its own today', async () => {
      const done = await onboarding.setUpBooks({
        scope,
        actor: owner,
        chart: { from: 'template' },
      });
      expect(done.chartCreated).toBe(true);
      // 2027 where the business is, though still 2026 in UTC.
      expect(done.fiscalYearOpened).toMatchObject({
        startDate: '2027-01-01',
        endDate: '2027-12-31',
      });
      expect(done.business.status).toBe('SETUP');
      expect(done.progress).toMatchObject({ next: 'products' });

      accountsMade = await chart.listAccounts({ scope, actor: owner });
      const template = pack.chart.templates[0];
      expect(accountsMade.map((account) => account.code).sort()).toEqual(
        template?.accounts.map((account) => account.code).sort(),
      );
      for (const role of pack.chart.requiredRoles.core ?? []) {
        expect(accountWithRole(accountsMade, role)).toBeDefined();
      }
      const periods = await ledger.listPeriods({ scope, actor: owner });
      expect(periods).toHaveLength(12);
      expect(periods.every((period) => period.status === 'OPEN')).toBe(true);
    });

    it('keeps its books as they are when the step is asked for again', async () => {
      const again = await onboarding.setUpBooks({
        scope,
        actor: owner,
        chart: { from: 'template' },
      });
      expect(again.chartCreated).toBe(false);
      expect(again.fiscalYearOpened).toBe(null);
      expect(await chart.listAccounts({ scope, actor: owner })).toHaveLength(
        accountsMade.length,
      );
      expect(await ledger.listPeriods({ scope, actor: owner })).toHaveLength(
        12,
      );
    });

    it('chooses its products: a subscription, a trial of each, and the business opens', async () => {
      expect(await claimsOf(scope)).toEqual([]);
      const chosen = await onboarding.chooseProducts({
        scope,
        actor: owner,
        products: fixture.products,
        cycle: 'monthly',
      });
      const trialEnds = addDays(START, book.trialDays);
      expect(chosen.started).toBe(true);
      expect(chosen.subscription).toMatchObject({
        trialEndsAt: trialEnds,
        subscription: {
          priceBookId: book.id,
          cycle: 'monthly',
          period: null,
        },
      });
      expect([...chosen.subscription.subscription.products].sort()).toEqual(
        [...fixture.products].sort(),
      );
      expect(chosen.business.status).toBe('ACTIVE');
      expect(chosen.progress).toMatchObject({ next: null, complete: true });

      // The trials are entitlements' own rows, written in billing's transaction.
      expect(await claimsOf(scope)).toEqual(
        ['core', ...fixture.products]
          .sort()
          .map((product) => `TRIAL ${product} ${trialEnds}`),
      );
      const standings = await entitlements.entitlements({ scope });
      expect(
        standings.map((each) => `${each.product} ${each.standing}`).sort(),
      ).toEqual(
        // `core` is always ACTIVE: it never lapses (core/entitlements).
        [
          'core ACTIVE',
          ...fixture.products.map((each) => `${each} TRIAL`),
        ].sort(),
      );
    });

    it('gives its owner the permissions of the products on trial', async () => {
      const now = await actorIn(userId, scope);
      expect(now.permissions).toContain('invoices:view');
      // A product it did not choose.
      expect(now.permissions).not.toContain('payroll:view');
      expect(now.permissions.length).toBeGreaterThan(owner.permissions.length);
      owner = now;
    });

    it('lets its people in now that it is open', async () => {
      expect(
        await chart.listAccounts({ scope, actor: colleague }),
      ).toHaveLength(accountsMade.length);
    });

    /** The owner's capital paid into the bank, on a day. */
    const capitalPaidIn = async (postingDate: string) => {
      const bank = accountWithRole(accountsMade, 'bank.main');
      const capital = accountsMade.find(
        (account) => account.code === fixture.capitalCode,
      );
      if (!bank || !capital) throw new Error('the chart lacks an account');
      const mainBranch = (
        await schema.admin.query(
          `select id from ${schema.name}.branches where business_id = $1`,
          [scope.businessId],
        )
      ).rows[0].id as string;
      return {
        journalType: 'GENERAL' as const,
        postingDate,
        currency: fixture.currency,
        exchangeRate: '1',
        lines: [
          {
            accountId: bank.id,
            debit: fixture.capital,
            credit: '0',
            amountTxn: fixture.capital,
            branchId: mainBranch,
          },
          {
            accountId: capital.id,
            debit: '0',
            credit: fixture.capital,
            amountTxn: `-${fixture.capital}`,
            branchId: mainBranch,
          },
        ],
      };
    };

    it('takes a first entry in its books, once', async () => {
      const journal = await capitalPaidIn('2027-01-01');
      const posted = await ledger.postManualJournal({
        scope,
        actor: owner,
        requestId: 'capital-1',
        journal,
      });
      expect(posted.replayed).toBe(false);
      expect(posted.journal.lines).toHaveLength(2);
      const again = await ledger.postManualJournal({
        scope,
        actor: owner,
        requestId: 'capital-1',
        journal,
      });
      expect(again.replayed).toBe(true);
      expect(again.journal.id).toBe(posted.journal.id);
      expect(await ledger.verifyBalances({ scope })).toMatchObject({
        differences: [],
      });
    });

    it('is asked for its products again and keeps what it has', async () => {
      const again = await onboarding.chooseProducts({
        scope,
        actor: owner,
        products: ['sales'],
        cycle: 'yearly',
      });
      expect(again.started).toBe(false);
      expect(again.subscription.subscription.cycle).toBe('monthly');
      expect(await subscriptionsOf(scope)).toBe(1);
      expect(await claimsOf(scope)).toHaveLength(fixture.products.length + 1);
    });

    it('has its later fiscal years opened by postings, counted from its own today', async () => {
      // A year on, at half past eleven at night on 31 December 2027 in UTC.
      // Where the business is, it is 1 January 2028: 2028 is today's year,
      // and a posting may open the one after it, 2029. A ledger counting
      // in UTC would still be in 2027, and would refuse 2029.
      clock.set('2027-12-31T23:30:00.000Z');
      try {
        const posted = await ledger.postManualJournal({
          scope,
          actor: owner,
          requestId: 'capital-2029',
          journal: await capitalPaidIn('2029-02-01'),
        });
        expect(posted.journal.postingDate).toBe('2029-02-01');
        // 2027, and now 2028 and 2029.
        expect(await ledger.listPeriods({ scope, actor: owner })).toHaveLength(
          36,
        );
        // And no further: the year after that is refused, and opens nothing.
        expect(
          await errorOf(async () =>
            ledger.postManualJournal({
              scope,
              actor: owner,
              requestId: 'capital-2030',
              journal: await capitalPaidIn('2030-02-01'),
            }),
          ),
        ).toBe('LEDGER_PERIOD_NOT_FOUND');
        expect(await ledger.listPeriods({ scope, actor: owner })).toHaveLength(
          36,
        );
      } finally {
        clock.set(START);
      }
    });
  });

  describe.each(FIXTURES)(
    'from a trial to a paid period, in $pack.code',
    (fixture) => {
      const { book } = fixture;
      const DAY_MS = 86_400_000;
      const paymentId = createUuidV7Generator()();
      let scope: Scope;
      let owner: Actor;
      let first: StoredCharge;
      /** The end of the period the first payment bought. */
      let paidUntil: string;

      const quote = () =>
        billing.quote({
          scope,
          actor: owner,
          products: fixture.products,
          cycle: 'monthly',
        });
      const subscriptionClaims = async () =>
        (await claimsOf(scope)).filter((claim) =>
          claim.startsWith('SUBSCRIPTION '),
        );
      const confirm = (service: ChargingService) =>
        service.confirmPayment({
          scope,
          chargeId: first.charge.id,
          paymentId,
          amount: first.charge.due,
          currency: first.charge.currency,
          receivedAt: clock.now().toISOString(),
        });

      it('counts what the business uses: its owner and its main branch', async () => {
        const started = await start(fixture);
        ({ scope } = started);
        await onboarding.chooseProducts({
          scope,
          actor: started.owner,
          products: fixture.products,
          cycle: 'monthly',
        });
        // The products are on trial now: the owner holds their permissions.
        owner = await actorIn(started.userId, scope);
        expect(await usage.counts(scope)).toEqual({
          users: 1,
          branches: 1,
          warehouses: 0,
        });
      });

      it('is charged what its plan costs, with nothing extra, when it pays during its trial', async () => {
        const priced = await quote();
        expect(Object.values(priced.extras).every((extra) => extra === 0)).toBe(
          true,
        );
        first = await charging.issuePeriodCharge({ scope });
        expect(first.charge).toMatchObject({
          currency: fixture.currency,
          status: 'OPEN',
        });
        expect(Decimal.from(first.charge.creditApplied).isZero()).toBe(true);
        expect(Decimal.from(first.charge.amount).equals(priced.total)).toBe(
          true,
        );
        expect(Decimal.from(first.charge.due).equals(priced.total)).toBe(true);
        expect(Decimal.from(first.charge.amount).isPositive()).toBe(true);
        // Asked again, it is the same charge.
        expect((await charging.issuePeriodCharge({ scope })).charge.id).toBe(
          first.charge.id,
        );
        expect(await subscriptionClaims()).toEqual([]);
      });

      it('keeps nothing of a confirmation when the server stops after the claims were written', async () => {
        expect(await errorOf(() => confirm(stoppingCharging))).toBe(
          'the server stopped after the claims were written',
        );
        // Entitlements' rows were written in billing's transaction, and went with it.
        expect(await subscriptionClaims()).toEqual([]);
        const account = await charging.getAccount({ scope, actor: owner });
        expect(account.openCharge?.charge).toMatchObject({
          id: first.charge.id,
          status: 'OPEN',
        });
        expect(account.subscription?.subscription.period).toBe(null);
      });

      it('gets its paid period and the access that goes with it, when the payment is confirmed', async () => {
        // The same confirmation, sent again by core/payments.
        const confirmed = await confirm(charging);
        expect(confirmed.replayed).toBe(false);
        const period = confirmed.subscription.subscription.period;
        if (!period) throw new Error('the subscription has no period');
        paidUntil = period.endsAt;
        expect(paidUntil > clock.now().toISOString()).toBe(true);

        // One claim per product for the period, written by entitlements itself.
        expect(await subscriptionClaims()).toEqual(
          ['core', ...fixture.products]
            .sort()
            .map((product) => `SUBSCRIPTION ${product} ${paidUntil}`),
        );
        const account = await charging.getAccount({ scope, actor: owner });
        expect(account.openCharge).toBe(null);
        expect(account.charges[0]?.charge).toMatchObject({
          id: first.charge.id,
          status: 'PAID',
        });
        // Until the trial ends, the trial is what gives full use; the paid
        // period starts where it stops, in the business's own time zone.
        const trialEnds = addDays(START, book.trialDays);
        expect(period.startsAt).toBe(trialEnds);
        const products = async () =>
          (await entitlements.entitlements({ scope }))
            .filter((each) => each.product !== 'core')
            .map((each) => `${each.product} ${each.standing} ${each.endsAt}`);
        expect(await products()).toEqual(
          [...fixture.products]
            .sort()
            .map((product) => `${product} TRIAL ${trialEnds}`),
        );
        // The day after the trial ends, nothing has lapsed: the paid period carries on.
        clock.set(addDays(trialEnds, 1));
        try {
          expect(await products()).toEqual(
            [...fixture.products]
              .sort()
              .map((product) => `${product} ACTIVE ${paidUntil}`),
          );
          expect(
            [...(await entitlements.enabledProducts(scope))].sort(),
          ).toEqual([...fixture.products].sort());
        } finally {
          clock.set(START);
        }
      });

      it('counts a payment once', async () => {
        const again = await confirm(charging);
        expect(again.replayed).toBe(true);
        expect(await subscriptionClaims()).toHaveLength(
          fixture.products.length + 1,
        );
        const account = await charging.getAccount({ scope, actor: owner });
        expect(account.charges).toHaveLength(1);
        expect(account.credit).toEqual({});
      });

      it('is charged for a branch more than its plan includes, where the plan counts branches', async () => {
        await locations.createBranch({
          scope,
          actor: owner,
          name: 'Second branch',
          code: 'TWO',
        });
        expect(await usage.counts(scope)).toMatchObject({ branches: 2 });
        // The renewal is not issued long before the period ends.
        expect(await errorOf(() => charging.issuePeriodCharge({ scope }))).toBe(
          'BILLING_CHARGE_TOO_EARLY',
        );

        clock.set(new Date(new Date(paidUntil).getTime() - 3 * DAY_MS));
        try {
          const priced = await quote();
          const renewal = await charging.issuePeriodCharge({ scope });
          expect(renewal.charge.id).not.toBe(first.charge.id);
          expect(Decimal.from(renewal.charge.amount).equals(priced.total)).toBe(
            true,
          );
          // Cameroon's book prices a branch past the one included; the UAE's counts none.
          const countsBranches = book.meters['branches'] !== undefined;
          expect(priced.extras['branches'] ?? 0).toBe(countsBranches ? 1 : 0);
          expect(
            Decimal.from(renewal.charge.amount).greaterThan(
              first.charge.amount,
            ),
          ).toBe(countsBranches);
        } finally {
          clock.set(START);
        }
      });
    },
  );

  describe('when something goes wrong on the way', () => {
    const [cameroon] = FIXTURES as [Fixture, ...Fixture[]];

    it('leaves no trial behind when the subscription cannot be saved', async () => {
      const { scope, owner } = await start(cameroon);
      expect(
        await errorOf(() =>
          brokenBilling.startSubscription({
            scope,
            actor: owner,
            products: ['sales', 'inventory'],
            cycle: 'monthly',
          }),
        ),
      ).toBe('the subscription could not be saved');
      // The trials were started in the transaction that failed.
      expect(await claimsOf(scope)).toEqual([]);
      expect(await subscriptionsOf(scope)).toBe(0);

      // Nothing was used up: the same request then works in full.
      const chosen = await onboarding.chooseProducts({
        scope,
        actor: owner,
        products: ['sales', 'inventory'],
        cycle: 'monthly',
      });
      expect(chosen.started).toBe(true);
      expect(await claimsOf(scope)).toHaveLength(3);
    });

    it('gives no second trial of a product tried before, and still saves the subscription', async () => {
      const { scope, owner } = await start(cameroon);
      // The business tried Sales for a week at some earlier time.
      await entitlements.startTrial({
        scope,
        product: 'sales',
        days: 7,
        included: {},
      });
      const chosen = await onboarding.chooseProducts({
        scope,
        actor: owner,
        products: ['sales', 'purchases'],
        cycle: 'monthly',
      });
      expect(chosen.started).toBe(true);
      expect(await subscriptionsOf(scope)).toBe(1);
      expect(await claimsOf(scope)).toEqual([
        `TRIAL core ${addDays(START, 30)}`,
        `TRIAL purchases ${addDays(START, 30)}`,
        `TRIAL sales ${addDays(START, 7)}`,
      ]);
      expect(chosen.business.setupStepsDone).toContain('products');
    });

    it('undoes all of a request whose trial another request started first', async () => {
      const { scope, owner } = await start(cameroon);
      const waiting = async (): Promise<number> =>
        Number(
          (
            await schema.admin.query(
              `select count(*) as n from pg_stat_activity
                where wait_event_type = 'Lock' and query like $1`,
              [`%${schema.name}%entitlement_claims%`],
            )
          ).rows[0].n,
        );

      // Another request has started the trial of `core` and not committed yet.
      let commit: () => void = () => undefined;
      const mayCommit = new Promise<void>((resolve) => {
        commit = resolve;
      });
      let written: () => void = () => undefined;
      const wasWritten = new Promise<void>((resolve) => {
        written = resolve;
      });
      const other = runWithTenantContext(scope, () =>
        withTenantTransaction(database, async () => {
          await entitlements.startTrial({
            scope,
            product: 'core',
            days: 30,
            included: {},
          });
          written();
          await mayCommit;
        }),
      );
      await wasWritten;

      // This one cannot see that row, so it writes its own, and waits on it.
      const ours = errorOf(() =>
        billing.startSubscription({
          scope,
          actor: owner,
          products: ['sales'],
          cycle: 'monthly',
        }),
      );
      for (let tries = 0; tries < 100 && (await waiting()) === 0; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(await waiting()).toBe(1);
      commit();
      await other;

      // The database refused its row: the whole request fails, as a conflict.
      expect(await ours).toBe('ENTITLEMENTS_TRIAL_ALREADY_USED');
      // Nothing of the refused request is left: not its subscription, not a trial of Sales.
      expect(await subscriptionsOf(scope)).toBe(0);
      expect(await claimsOf(scope)).toEqual([
        `TRIAL core ${addDays(START, 30)}`,
      ]);

      // Asked again, it goes through: `core` has been tried, Sales starts.
      const chosen = await onboarding.chooseProducts({
        scope,
        actor: owner,
        products: ['sales'],
        cycle: 'monthly',
      });
      expect(chosen.started).toBe(true);
      expect(await claimsOf(scope)).toHaveLength(2);
    });

    it('ends with one subscription and one trial of each when asked twice at once', async () => {
      const { scope, owner } = await start(cameroon);
      const ask = () =>
        onboarding.chooseProducts({
          scope,
          actor: owner,
          products: ['sales'],
          cycle: 'monthly',
        });
      const answers = await Promise.allSettled([ask(), ask()]);
      expect(
        answers.filter((answer) => answer.status === 'fulfilled').length,
      ).toBeGreaterThanOrEqual(1);
      expect(await subscriptionsOf(scope)).toBe(1);
      expect(await claimsOf(scope)).toEqual([
        `TRIAL core ${addDays(START, 30)}`,
        `TRIAL sales ${addDays(START, 30)}`,
      ]);
      // Whoever lost asks again, and finds it done.
      const after = await ask();
      expect(after.started).toBe(false);
      expect(
        after.progress.steps.find((step) => step.key === 'products'),
      ).toMatchObject({ done: true });
    });
  });
});
