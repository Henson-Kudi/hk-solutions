import {
  BILLING_STAFF_PERMISSIONS,
  additionChargeConformance,
  chargeRepositoryConformance,
  chargeStatusGuardConformance,
  chargeTaxConformance,
  createBilling,
  createChanges,
  createCharging,
  createFakeTrialStarter,
  createFixedBillingClock,
  createFixedBillingPolicy,
  createFixedBusinessProfiles,
  createFixedUsage,
  createInMemoryBillingStore,
  createRecordingClaims,
  creditLedgerConformance,
  paymentLogConformance,
  priceBookStoreConformance,
  renewalNotesConformance,
  subscriptionRepositoryConformance,
  taxStandingStoreConformance,
  type Actor,
  type BillingStorageSubject,
  type BusinessScope,
  type ChargeRepository,
  type StaffActor,
} from '@hk/core/billing/application';
import { CM_BOOK } from '@hk/core/billing/domain';
import {
  createDatabase,
  findTenantCatalogViolations,
  findTenantSchemaViolations,
  requireSystemTransaction,
  requireTenantTransaction,
  tablesOf,
  withSystemTransaction,
  type Database,
} from '@hk/platform/db';
import { sequentialIds } from '@hk/platform/test-kit';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { isDomainError } from '@hk/platform/universal';
import { sql } from 'drizzle-orm';
import {
  PgChargeRepository,
  PgCreditLedger,
  PgPaymentLog,
  PgPriceBookStore,
  PgSubscriptionRepository,
  PgTaxStandingStore,
  createPgBillingUnitOfWork,
} from './pg-billing';
import { PgRenewalNotes } from './pg-renewal-notes';
import {
  BILLING_GLOBAL_TABLES,
  billingTables,
  type BillingTables,
} from './schema';

/**
 * ⚑ Money path: billing on PostgreSQL (ADR 0052).
 *
 * The tests of the repositories were written before their code, against
 * the ports and the conformance suites merged with the use cases, and
 * merged marked `it.failing`. The implementation PR turned each into `it`
 * and changed nothing else here.
 *
 * Every id, price and name here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };
const COUNTRY = CM_BOOK.country;

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const pricing: StaffActor = {
  staffId: id(0x5a1),
  permissions: [BILLING_STAFF_PERMISSIONS.priceBooks],
};

/** The three services over one storage, with a clock and claims to look at. */
const servicesOver = (storage: BillingStorageSubject) => {
  const clock = createFixedBillingClock('2026-03-15T09:00:00.000Z');
  const usage = createFixedUsage();
  const claims = createRecordingClaims();
  const policy = createFixedBillingPolicy();
  const trials = createFakeTrialStarter(clock);
  const profiles = createFixedBusinessProfiles(
    {
      [`${SHOP.tenantId}/${SHOP.businessId}`]: {
        country: COUNTRY,
        timeZone: 'Africa/Douala',
      },
    },
    { [COUNTRY]: ['XAF'] },
  );
  const billing = createBilling({
    ...storage,
    profiles,
    usage,
    trials,
    clock,
    newId: sequentialIds(0x9),
  });
  const charging = createCharging({
    ...storage,
    claims,
    profiles,
    usage,
    policy,
    clock,
    newId: sequentialIds(0xc),
  });
  const changes = createChanges({
    ...storage,
    claims,
    usage,
    trials,
    policy,
    charging,
    clock,
    newId: sequentialIds(0xd),
  });
  return { clock, claims, billing, charging, changes };
};

/**
 * A business from its trial to an added product, through every table:
 * a payment of the wrong amount, the right one, a product added in the
 * period and paid for, a switch of cycle that replaces the renewal, and a
 * cancellation. What each step answered is what every storage must answer.
 */
const lifeOfABusiness = async (storage: BillingStorageSubject) => {
  const { clock, claims, billing, charging, changes } = servicesOver(storage);
  const pay = (
    chargeId: string,
    amount: string,
    receivedAt: string,
    paymentId: string,
  ) =>
    charging.confirmPayment({
      scope: SHOP,
      chargeId,
      paymentId,
      amount,
      currency: 'XAF',
      receivedAt,
    });
  const transcript: unknown[] = [];
  transcript.push(
    await billing.publishPriceBook({ staff: pricing, book: CM_BOOK }),
  );
  transcript.push(
    await billing.startSubscription({
      scope: SHOP,
      actor: owner,
      products: ['sales'],
      cycle: 'monthly',
    }),
  );
  const first = await charging.issuePeriodCharge({ scope: SHOP });
  transcript.push(first);
  transcript.push(
    await pay(first.charge.id, '5000', '2026-03-16T09:00:00.000Z', 'pay-1'),
  );
  transcript.push(
    await pay(first.charge.id, '15000', '2026-03-25T12:00:00.000Z', 'pay-2'),
  );
  transcript.push(
    await pay(first.charge.id, '15000', '2026-03-25T12:00:00.000Z', 'pay-2'),
  );
  clock.set('2026-04-29T09:00:00.000Z');
  const added = await changes.addProducts({
    scope: SHOP,
    actor: owner,
    products: ['inventory'],
  });
  transcript.push(added);
  clock.set('2026-05-08T09:00:00.000Z');
  transcript.push(await charging.issuePeriodCharge({ scope: SHOP }));
  transcript.push(
    await changes.switchCycle({ scope: SHOP, actor: owner, cycle: 'yearly' }),
  );
  transcript.push(
    await changes.cancelSubscription({ scope: SHOP, actor: owner }),
  );
  transcript.push(await charging.getAccount({ scope: SHOP, actor: owner }));
  transcript.push(claims.written);
  return transcript;
};

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

/**
 * A business the renewals scheduler looks after (ADR 0077): paid on 20
 * March for the period to 14 May, its renewal issued when the lead days
 * begin on 7 May, left unpaid, and expired 48 hours after its grace ends
 * on 21 May. What each pass of the scheduler did is what every storage
 * must answer.
 */
const renewalsOfABusiness = async (storage: BillingStorageSubject) => {
  const { clock, billing, charging } = servicesOver(storage);
  const passes: Record<string, unknown>[] = [];
  const pass = async (at: string) => {
    clock.set(at);
    const lease = new Date(new Date(at).getTime() + 3_600_000).toISOString();
    const taken = await storage.renewals.claimDue(at, 100, lease);
    if (taken.length === 0) passes.push({ at, looked: 0 });
    for (const note of taken) {
      const outcome = await charging.renewDue({ note });
      passes.push({
        at,
        expired: outcome.expired.map(
          ({ charge }) => `${charge.kind} ${charge.status}`,
        ),
        issued:
          outcome.issued &&
          `${outcome.issued.charge.kind} ${outcome.issued.charge.status} due ${outcome.issued.charge.due}`,
        nextDueAt: outcome.nextDueAt,
        rescheduled: outcome.rescheduled,
      });
    }
  };
  await billing.publishPriceBook({ staff: pricing, book: CM_BOOK });
  await billing.startSubscription({
    scope: SHOP,
    actor: owner,
    products: ['sales'],
    cycle: 'monthly',
  });
  clock.set('2026-03-20T10:00:00.000Z');
  const first = await charging.issuePeriodCharge({ scope: SHOP });
  await charging.confirmPayment({
    scope: SHOP,
    chargeId: first.charge.id,
    paymentId: 'pay-1',
    amount: '15000',
    currency: 'XAF',
    receivedAt: '2026-03-20T10:00:00.000Z',
  });
  for (const at of [
    '2026-03-20T10:00:00.000Z',
    '2026-05-07T08:59:59.999Z',
    '2026-05-07T09:00:00.000Z',
    '2026-05-21T09:00:00.000Z',
    '2026-05-23T09:00:00.000Z',
    '2026-07-01T09:00:00.000Z',
  ]) {
    await pass(at);
  }
  return passes;
};

describeWithPostgres('billing on PostgreSQL', () => {
  let schema: TestSchema<BillingTables>;
  let database: Database;
  let storage: BillingStorageSubject;

  const table = (name: string) => sql.raw(`${schema.name}.${name}`);

  const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
    try {
      await action();
    } catch (error) {
      if (isDomainError(error)) return error.code;
      const cause = (error as { cause?: { message?: string } }).cause;
      return cause?.message ?? (error as Error).message;
    }
    return 'nothing was thrown';
  };

  /** What a call ended as: its own label, or the code it was refused with. */
  const outcomeOf = <T>(
    call: Promise<T>,
    label: (value: T) => string,
  ): Promise<string> =>
    call.then(label, (error: unknown) =>
      isDomainError(error) ? error.code : `failed: ${String(error)}`,
    );

  const inBusiness = <Row extends Record<string, unknown>>(
    scope: BusinessScope,
    ...statements: ReturnType<typeof sql>[]
  ): Promise<Row[]> =>
    storage.unitOfWork.tenant(scope, async () => {
      let rows: Row[] = [];
      for (const statement of statements) {
        rows = (await requireTenantTransaction().execute<Row>(statement))
          .rows as unknown as Row[];
      }
      return rows;
    });

  type Overrides = Partial<Record<string, string | number | boolean | null>>;

  const insertSubscription = (
    scope: BusinessScope,
    rowId: string,
    overrides: Overrides = {},
  ) => {
    const row = {
      cycle: 'monthly',
      anchorDay: 1,
      periodStartsAt: null,
      periodEndsAt: null,
      products: '["sales"]',
      pending: '{"removeProducts": [], "cycle": null, "priceBook": null}',
      priceBookId: 'book-1',
      priceBookVersion: 1,
      version: 1,
      ...overrides,
    };
    return sql`insert into ${table('billing_subscriptions')}
        (id, tenant_id, business_id, price_book_id, price_book_version, products, cycle,
         anchor_day, period_starts_at, period_ends_at, pending, cancelled, version)
      values (${rowId}, ${scope.tenantId}, ${scope.businessId}, ${row.priceBookId},
              ${row.priceBookVersion}, ${row.products}::json,
              ${row.cycle}, ${row.anchorDay}, ${row.periodStartsAt}, ${row.periodEndsAt},
              ${row.pending}::json, false, ${row.version})`;
  };

  const insertCharge = (
    scope: BusinessScope,
    rowId: string,
    overrides: Overrides = {},
  ) => {
    const row = {
      businessId: scope.businessId,
      kind: 'renewal',
      currency: 'XAF',
      amount: '23000',
      creditApplied: '0',
      due: '23000',
      status: 'OPEN',
      collection: 'manual',
      issuedAt: '2026-04-01T08:00:00Z',
      expiresAt: '2026-04-22T08:00:00Z',
      paidAt: null,
      terms: '{}',
      // No standing: no tax (ADR 0128).
      taxTreatment: null,
      taxStandingId: null,
      taxCode: null,
      taxAmount: '0',
      ...overrides,
    };
    return sql`insert into ${table('billing_charges')}
        (id, tenant_id, business_id, kind, currency, amount, credit_applied, due, status,
         collection, issued_at, expires_at, paid_at, terms,
         tax_treatment, tax_standing_id, tax_code, tax_amount)
      values (${rowId}, ${scope.tenantId}, ${row.businessId}, ${row.kind}, ${row.currency},
              ${row.amount}, ${row.creditApplied}, ${row.due}, ${row.status}, ${row.collection},
              ${row.issuedAt}, ${row.expiresAt}, ${row.paidAt}, ${row.terms}::json,
              ${row.taxTreatment}, ${row.taxStandingId}, ${row.taxCode}, ${row.taxAmount})`;
  };

  const insertCredit = (
    scope: BusinessScope,
    rowId: string,
    overrides: Overrides = {},
  ) => {
    const row = {
      currency: 'XAF',
      amount: '5000',
      reason: 'payment_credited',
      chargeId: id(0xc1),
      paymentId: 'payment-1',
      ...overrides,
    };
    return sql`insert into ${table('billing_credit_entries')}
        (id, tenant_id, business_id, currency, amount, reason, charge_id, payment_id, at)
      values (${rowId}, ${scope.tenantId}, ${scope.businessId}, ${row.currency}, ${row.amount},
              ${row.reason}, ${row.chargeId}, ${row.paymentId}, '2026-04-02T08:00:00Z')`;
  };

  const insertPayment = (
    scope: BusinessScope,
    rowId: string,
    overrides: Overrides = {},
  ) => {
    const row = {
      paymentId: 'payment-1',
      chargeId: id(0xc1),
      amount: '23000',
      currency: 'XAF',
      outcome: 'paid',
      reason: null,
      ...overrides,
    };
    return sql`insert into ${table('billing_payments')}
        (id, tenant_id, business_id, payment_id, charge_id, amount, currency, received_at, outcome, reason)
      values (${rowId}, ${scope.tenantId}, ${scope.businessId}, ${row.paymentId}, ${row.chargeId},
              ${row.amount}, ${row.currency}, '2026-04-05T08:00:00Z', ${row.outcome}, ${row.reason})`;
  };

  const insertBook = (
    bookId: string,
    overrides: Partial<{
      country: string;
      version: number;
      currency: string;
      tenantId: string | null;
      body: string;
    }> = {},
  ) => {
    const row = {
      country: 'XX',
      version: 1,
      currency: 'XAF',
      tenantId: null,
      ...overrides,
    };
    const body =
      overrides.body ??
      JSON.stringify({
        id: bookId,
        country: row.country,
        version: row.version,
        currency: row.currency,
        tenantId: row.tenantId,
      });
    return schema.admin
      .query(
        `insert into ${schema.name}.billing_price_books (id, country, tenant_id, version, currency, body)
         values ($1, $2, $3, $4, $5, $6::json)`,
        [bookId, row.country, row.tenantId, row.version, row.currency, body],
      )
      .then(
        () => 'inserted',
        (error: Error) => error.message,
      );
  };

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'billing',
      define: (pgSchema) => billingTables(pgSchema),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'billing-spec',
      maxConnections: 8,
    });
    storage = {
      priceBooks: new PgPriceBookStore(schema.tables),
      subscriptions: new PgSubscriptionRepository(schema.tables),
      charges: new PgChargeRepository(schema.tables),
      credit: new PgCreditLedger(schema.tables),
      payments: new PgPaymentLog(schema.tables, sequentialIds(0xbb)),
      unitOfWork: createPgBillingUnitOfWork(database),
      renewals: new PgRenewalNotes(schema.tables.renewals, database),
      taxStandings: new PgTaxStandingStore(schema.tables),
    };
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.admin.query(
      `truncate ${[
        'billing_payments',
        'billing_credit_entries',
        'billing_charges',
        'billing_subscriptions',
        'billing_price_books',
        'billing_renewals',
        'billing_tax_standings',
      ]
        .map((name) => `${schema.name}.${name}`)
        .join(', ')}`,
    );
  });

  describe('the repositories pass the conformance suites', () => {
    for (const testCase of [
      ...priceBookStoreConformance,
      ...subscriptionRepositoryConformance,
      ...chargeRepositoryConformance,
      ...additionChargeConformance,
      ...creditLedgerConformance,
      ...paymentLogConformance,
      ...taxStandingStoreConformance,
    ]) {
      it(testCase.name, () => testCase.run(storage));
    }
    // ⚑ Written first, and merged as it.failing (ADR 0077).
    for (const testCase of chargeStatusGuardConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
    // ⚑ Written first, and merged as it.failing (ADR 0128).
    for (const testCase of chargeTaxConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  describe('the renewal notes pass their conformance suite', () => {
    for (const testCase of renewalNotesConformance) {
      it(testCase.name, () =>
        testCase.run({
          notes: storage.renewals,
          scopeA: SHOP,
          scopeB: DEPOT,
          within: (scope, action) => storage.unitOfWork.tenant(scope, action),
        }),
      );
    }
  });

  describe('the use cases', () => {
    it('renew on PostgreSQL exactly as they do in memory (ADR 0077)', async () => {
      const inMemory = await renewalsOfABusiness(createInMemoryBillingStore());
      expect(await renewalsOfABusiness(storage)).toEqual(inMemory);
      expect(inMemory).toEqual([
        {
          at: '2026-03-20T10:00:00.000Z',
          expired: [],
          issued: null,
          nextDueAt: '2026-05-07T09:00:00.000Z',
          rescheduled: true,
        },
        { at: '2026-05-07T08:59:59.999Z', looked: 0 },
        {
          at: '2026-05-07T09:00:00.000Z',
          expired: [],
          issued: 'renewal OPEN due 15000',
          nextDueAt: '2026-05-23T09:00:00.000Z',
          rescheduled: true,
        },
        { at: '2026-05-21T09:00:00.000Z', looked: 0 },
        {
          at: '2026-05-23T09:00:00.000Z',
          expired: ['renewal EXPIRED'],
          issued: null,
          nextDueAt: null,
          rescheduled: true,
        },
        { at: '2026-07-01T09:00:00.000Z', looked: 0 },
      ]);
      // Nothing is left to look at: the note went with the last look.
      expect(
        (
          await schema.admin.query(
            `select count(*)::int as notes from ${schema.name}.billing_renewals`,
          )
        ).rows,
      ).toEqual([{ notes: 0 }]);
    });

    it('answer on PostgreSQL exactly as they do in memory', async () => {
      const inMemory = await lifeOfABusiness(createInMemoryBillingStore());
      expect(await lifeOfABusiness(storage)).toEqual(inMemory);
      // And what is kept is what was answered.
      const rows = await inBusiness<{ status: string; kind: string }>(
        SHOP,
        sql`select kind, status from ${table('billing_charges')} order by issued_at, id`,
      );
      expect(rows.map((row) => `${row.kind} ${row.status}`).sort()).toEqual([
        'addition PAID',
        'renewal CANCELLED',
        'renewal CANCELLED',
        'renewal PAID',
      ]);
    });
  });

  describe('two requests at the same moment', () => {
    it('count one payment once: one confirmation settles, the other does nothing', async () => {
      const { billing, charging, claims } = servicesOver(storage);
      await billing.publishPriceBook({ staff: pricing, book: CM_BOOK });
      await billing.startSubscription({
        scope: SHOP,
        actor: owner,
        products: ['sales'],
        cycle: 'monthly',
      });
      const { charge } = await charging.issuePeriodCharge({ scope: SHOP });
      const confirm = () =>
        outcomeOf(
          charging.confirmPayment({
            scope: SHOP,
            chargeId: charge.id,
            paymentId: 'pay-1',
            amount: '15000',
            currency: 'XAF',
            receivedAt: '2026-03-25T12:00:00.000Z',
          }),
          (done) =>
            done.replayed ? 'replayed' : `first: ${done.record.outcome}`,
        );
      const outcomes = await Promise.all([confirm(), confirm(), confirm()]);
      // One settled it. Each other was refused, or came after and found it done.
      expect(outcomes.filter((each) => each === 'first: paid')).toHaveLength(1);
      for (const other of outcomes.filter((each) => each !== 'first: paid')) {
        expect([
          'replayed',
          'BILLING_CHANGED_MEANWHILE',
          'BILLING_FIELD_INVALID',
        ]).toContain(other);
      }
      const account = await charging.getAccount({
        scope: SHOP,
        actor: owner,
      });
      expect(account.credit).toEqual({});
      expect(account.creditEntries).toEqual([]);
      expect(account.subscription?.version).toBe(2);
      expect(account.charges.map((each) => each.charge.status)).toEqual([
        'PAID',
      ]);
      expect(
        await inBusiness(
          SHOP,
          sql`select payment_id from ${table('billing_payments')}`,
        ),
      ).toEqual([{ payment_id: 'pay-1' }]);
      expect(claims.written).toHaveLength(1);
      // Sent again afterwards, it is a replay.
      expect(await confirm()).toBe('replayed');
    });

    it('issue one charge for a period, not two', async () => {
      const { billing, charging } = servicesOver(storage);
      await billing.publishPriceBook({ staff: pricing, book: CM_BOOK });
      await billing.startSubscription({
        scope: SHOP,
        actor: owner,
        products: ['sales'],
        cycle: 'monthly',
      });
      const issue = () =>
        outcomeOf(charging.issuePeriodCharge({ scope: SHOP }), () => 'issued');
      const outcomes = await Promise.all([issue(), issue(), issue()]);
      expect(outcomes).toContain('issued');
      for (const other of outcomes.filter((each) => each !== 'issued')) {
        expect(other).toBe('BILLING_CHANGED_MEANWHILE');
      }
      expect(
        await inBusiness(
          SHOP,
          sql`select status from ${table('billing_charges')}`,
        ),
      ).toEqual([{ status: 'OPEN' }]);
      // Asked again, it is the one that is open.
      expect(await issue()).toBe('issued');
      expect(
        (await charging.getAccount({ scope: SHOP, actor: owner })).charges,
      ).toHaveLength(1);
    });

    // Written before the code (ADR 0102): the implementation PR turns it
    // into `it` and changes nothing else in it.
    it('add two products: one is charged, the other is refused, and none is lost', async () => {
      // Both have read that no addition is open before either writes.
      let meet = false;
      let arrived = 0;
      let open: () => void = () => undefined;
      const both = new Promise<void>((resolve) => {
        open = resolve;
      });
      const { charges } = storage;
      const meeting: ChargeRepository = {
        insertCharge: (stored) => charges.insertCharge(stored),
        findCharge: (chargeId) => charges.findCharge(chargeId),
        findOpenCharge: () => charges.findOpenCharge(),
        saveCharge: (charge, was) => charges.saveCharge(charge, was),
        listCharges: () => charges.listCharges(),
        findOpenAddition: async () => {
          const found = await charges.findOpenAddition();
          if (!meet) return found;
          arrived += 1;
          if (arrived === 2) open();
          await both;
          return found;
        },
      };
      const { billing, charging, changes, clock } = servicesOver({
        ...storage,
        charges: meeting,
      });
      await billing.publishPriceBook({ staff: pricing, book: CM_BOOK });
      await billing.startSubscription({
        scope: SHOP,
        actor: owner,
        products: ['sales'],
        cycle: 'monthly',
      });
      const first = await charging.issuePeriodCharge({ scope: SHOP });
      await charging.confirmPayment({
        scope: SHOP,
        chargeId: first.charge.id,
        paymentId: 'pay-1',
        amount: '15000',
        currency: 'XAF',
        receivedAt: '2026-03-25T12:00:00.000Z',
      });
      clock.set('2026-04-29T09:00:00.000Z');
      meet = true;
      const add = (product: 'inventory' | 'purchases') =>
        outcomeOf(
          changes.addProducts({
            scope: SHOP,
            actor: owner,
            products: [product],
          }),
          () => product,
        );
      const outcomes = await Promise.all([add('inventory'), add('purchases')]);
      const charged = outcomes.filter(
        (each) => each !== 'BILLING_CHANGED_MEANWHILE',
      );
      expect(charged).toHaveLength(1);
      const account = await charging.getAccount({
        scope: SHOP,
        actor: owner,
      });
      expect(account.openAddition?.terms.products).toEqual([
        'sales',
        ...charged,
      ]);
    });

    it('issue one charge for an addition, not two', async () => {
      const { billing, charging, changes, clock } = servicesOver(storage);
      await billing.publishPriceBook({ staff: pricing, book: CM_BOOK });
      await billing.startSubscription({
        scope: SHOP,
        actor: owner,
        products: ['sales'],
        cycle: 'monthly',
      });
      const first = await charging.issuePeriodCharge({ scope: SHOP });
      await charging.confirmPayment({
        scope: SHOP,
        chargeId: first.charge.id,
        paymentId: 'pay-1',
        amount: '15000',
        currency: 'XAF',
        receivedAt: '2026-03-25T12:00:00.000Z',
      });
      clock.set('2026-04-29T09:00:00.000Z');
      const add = () =>
        outcomeOf(
          changes.addProducts({
            scope: SHOP,
            actor: owner,
            products: ['inventory'],
          }),
          (change) => (change.addition ? 'charged' : 'given'),
        );
      const outcomes = await Promise.all([add(), add(), add()]);
      expect(outcomes).toContain('charged');
      // Each other was refused, or came after and replaced the first.
      for (const other of outcomes.filter((each) => each !== 'charged')) {
        expect(other).toBe('BILLING_CHANGED_MEANWHILE');
      }
      expect(
        await inBusiness(
          SHOP,
          sql`select amount::text from ${table('billing_charges')}
              where kind = 'addition' and status = 'OPEN'`,
        ),
      ).toEqual([{ amount: '4000.0000' }]);
      // Nothing was given: no charge was paid.
      expect(
        (await charging.getAccount({ scope: SHOP, actor: owner })).subscription
          ?.subscription.products,
      ).toEqual(['sales']);
    });

    it('never take credit below zero between them', async () => {
      await inBusiness(SHOP, insertCharge(SHOP, id(0xc1)));
      await storage.unitOfWork.tenant(SHOP, () =>
        storage.credit.addEntry({
          id: id(0xce01),
          currency: 'XAF',
          amount: '5000',
          reason: 'payment_credited',
          chargeId: id(0xc1),
          paymentId: 'payment-1',
          at: '2026-04-02T08:00:00.000Z',
        }),
      );
      const take = (n: number) =>
        outcomeOf(
          storage.unitOfWork.tenant(SHOP, () =>
            storage.credit.addEntry({
              id: id(0xce10 + n),
              currency: 'XAF',
              amount: '-5000',
              reason: 'credit_applied',
              chargeId: id(0xc1),
              paymentId: null,
              at: '2026-04-03T08:00:00.000Z',
            }),
          ),
          () => 'taken',
        );
      expect((await Promise.all([take(1), take(2), take(3)])).sort()).toEqual([
        'BILLING_FIELD_INVALID',
        'BILLING_FIELD_INVALID',
        'taken',
      ]);
      expect(
        await storage.unitOfWork.tenant(SHOP, () =>
          storage.credit.balance('XAF'),
        ),
      ).toBe('0');
    });
  });

  describe('an expiry and a payment that meet', () => {
    /**
     * The storage, with two reads held until both have read, or two
     * seconds have passed: so that both see the charge open, as two
     * requests at the same moment can. Armed only for the race itself.
     */
    const meeting = () => {
      const holds = { findCharge: 0, findOpenCharge: 0 };
      const calls = { findCharge: 0, findOpenCharge: 0 };
      let arrived = 0;
      let release = (): void => undefined;
      const met = new Promise<void>((resolve) => {
        release = resolve;
      });
      const wait = async (): Promise<void> => {
        arrived += 1;
        if (arrived === 2) release();
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          met,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 2000);
          }),
        ]);
        clearTimeout(timer);
      };
      const held = async <T>(
        name: keyof typeof holds,
        read: () => Promise<T>,
      ): Promise<T> => {
        const found = await read();
        calls[name] += 1;
        if (calls[name] === holds[name]) await wait();
        return found;
      };
      const base = storage.charges;
      const charges: ChargeRepository = {
        insertCharge: (stored) => base.insertCharge(stored),
        findCharge: (chargeId) =>
          held('findCharge', () => base.findCharge(chargeId)),
        findOpenCharge: () =>
          held('findOpenCharge', () => base.findOpenCharge()),
        findOpenAddition: () => base.findOpenAddition(),
        saveCharge: (charge, was) => base.saveCharge(charge, was),
        listCharges: () => base.listCharges(),
      };
      return {
        storage: { ...storage, charges },
        /** Holds the nth call of each read, counted from now. */
        arm: (nth: Readonly<Record<keyof typeof holds, number>>) => {
          Object.assign(holds, nth);
          calls.findCharge = 0;
          calls.findOpenCharge = 0;
        },
        disarm: () => {
          holds.findCharge = 0;
          holds.findOpenCharge = 0;
        },
      };
    };

    /**
     * Sales at 15 000 francs a month. A payment of the wrong amount left
     * 5 000 francs of credit; the trial and its grace ended unpaid, and the
     * owner asked to restart on 21 April at 10:00. The restart charge used
     * the credit: 10 000 is due, until 28 April at 10:00.
     */
    const restarted = async () => {
      const meet = meeting();
      const services = servicesOver(meet.storage);
      const { billing, charging, clock } = services;
      await billing.publishPriceBook({ staff: pricing, book: CM_BOOK });
      await billing.startSubscription({
        scope: SHOP,
        actor: owner,
        products: ['sales'],
        cycle: 'monthly',
      });
      clock.set('2026-03-20T10:00:00.000Z');
      const first = await charging.issuePeriodCharge({ scope: SHOP });
      await charging.confirmPayment({
        scope: SHOP,
        chargeId: first.charge.id,
        paymentId: 'pay-0',
        amount: '5000',
        currency: 'XAF',
        receivedAt: '2026-03-20T10:00:00.000Z',
      });
      clock.set('2026-04-21T10:00:00.000Z');
      const restart = await charging.issuePeriodCharge({ scope: SHOP });
      expect(restart.charge).toMatchObject({
        kind: 'restart',
        creditApplied: '5000',
        due: '10000',
        expiresAt: '2026-04-28T10:00:00.000Z',
      });
      clock.set('2026-04-28T11:00:00.000Z');
      return { ...services, meet, restart };
    };

    /** Both at once, each read held until the other has read; then whoever was refused tries again. */
    const race = async (
      made: Awaited<ReturnType<typeof restarted>>,
      receivedAt: string,
    ) => {
      const { charging, meet, restart } = made;
      const confirm = () =>
        outcomeOf(
          charging.confirmPayment({
            scope: SHOP,
            chargeId: restart.charge.id,
            paymentId: 'pay-1',
            amount: '10000',
            currency: 'XAF',
            receivedAt,
          }),
          (done) => `confirmed: ${done.record.outcome}`,
        );
      const sweep = () =>
        outcomeOf(charging.sweepCharges({ scope: SHOP }), (swept) =>
          swept ? `swept: ${swept.charge.status}` : 'nothing to sweep',
        );
      // The confirmation reads the charge a second time in the unit of work that settles it.
      meet.arm({ findCharge: 2, findOpenCharge: 1 });
      const first = await Promise.all([confirm(), sweep()]);
      meet.disarm();
      // core/payments sends a refused confirmation again; the scheduler looks again.
      const again = [
        first[0] === 'BILLING_CHANGED_MEANWHILE' ? await confirm() : first[0],
        first[1] === 'BILLING_CHANGED_MEANWHILE' ? await sweep() : first[1],
      ];
      const account = await charging.getAccount({ scope: SHOP, actor: owner });
      return {
        first,
        again,
        status: account.charges.find(
          ({ charge }) => charge.id === restart.charge.id,
        )?.charge.status,
        period: account.subscription?.subscription.period ?? null,
        credit: account.credit,
        returned: account.creditEntries.filter(
          (entry) =>
            entry.reason === 'credit_returned' &&
            entry.chargeId === restart.charge.id,
        ).length,
      };
    };

    it('count once when the money came in time: the charge is paid, or its credit returned, never both', async () => {
      const made = await restarted();
      const after = await race(made, '2026-04-28T09:00:00.000Z');
      for (const outcome of [...after.first, ...after.again]) {
        expect(outcome).not.toMatch(/^failed/);
      }
      if (after.status === 'PAID') {
        // The payment came first: the period is given, and the credit stays used.
        expect(after.again).toEqual(['confirmed: paid', 'nothing to sweep']);
        expect(after.period).not.toBeNull();
        expect(after.returned).toBe(0);
        expect(after.credit).toEqual({});
      } else {
        // The expiry came first: its credit is returned once, and the payment becomes credit.
        expect(after.again).toEqual(['confirmed: credited', 'swept: EXPIRED']);
        expect(after.status).toBe('EXPIRED');
        expect(after.period).toBeNull();
        expect(after.returned).toBe(1);
        expect(after.credit).toEqual({ XAF: '15000' });
      }
    });

    it('give a charge’s credit back once when the money came late', async () => {
      const made = await restarted();
      const after = await race(made, '2026-04-28T10:30:00.000Z');
      for (const outcome of [...after.first, ...after.again]) {
        expect(outcome).not.toMatch(/^failed/);
      }
      expect(after.status).toBe('EXPIRED');
      expect(after.period).toBeNull();
      expect(after.returned).toBe(1);
      // 5 000 given back, and the 10 000 paid.
      expect(after.credit).toEqual({ XAF: '15000' });
    });
  });

  describe('the tables', () => {
    it('keep a business’s rows behind the tenancy rules; the price books, the renewal notes and HK’s tax standings are the global tables', async () => {
      const { priceBooks, renewals, taxStandings, ...scoped } = schema.tables;
      expect(findTenantSchemaViolations(tablesOf(scoped))).toEqual([]);
      const inDatabase = await withSystemTransaction(database, () =>
        findTenantCatalogViolations(requireSystemTransaction(), schema.name, {
          exempt: BILLING_GLOBAL_TABLES.map((name) => `${schema.name}.${name}`),
        }),
      );
      expect(inDatabase).toEqual([]);
      expect(BILLING_GLOBAL_TABLES).toEqual([
        'billing_price_books',
        'billing_renewals',
        'billing_tax_standings',
      ]);
      expect(
        findTenantSchemaViolations(tablesOf({ taxStandings })).length,
      ).toBeGreaterThan(0);
      expect(
        findTenantSchemaViolations(tablesOf({ priceBooks })).length,
      ).toBeGreaterThan(0);
      expect(
        findTenantSchemaViolations(tablesOf({ renewals })).length,
      ).toBeGreaterThan(0);
    });

    it('show a business its own rows and no other’s, even to raw SQL', async () => {
      await inBusiness(
        SHOP,
        insertSubscription(SHOP, id(0x5b1)),
        insertCharge(SHOP, id(0xc1)),
        insertCredit(SHOP, id(0xce1)),
        insertPayment(SHOP, id(0xbb1)),
      );
      for (const name of [
        'billing_subscriptions',
        'billing_charges',
        'billing_credit_entries',
        'billing_payments',
      ]) {
        expect(
          await inBusiness(DEPOT, sql`select id from ${table(name)}`),
        ).toEqual([]);
        expect(
          await inBusiness(
            DEPOT,
            sql`update ${table(name)} set updated_at = now() returning id`,
          ),
        ).toEqual([]);
        expect(
          await inBusiness(DEPOT, sql`delete from ${table(name)} returning id`),
        ).toEqual([]);
        expect(
          await inBusiness(SHOP, sql`select id from ${table(name)}`),
        ).toHaveLength(1);
      }
      expect(
        await errorOf(() =>
          inBusiness(
            SHOP,
            insertCharge(SHOP, id(0xc2), {
              businessId: DEPOT.businessId,
              kind: 'addition',
            }),
          ),
        ),
      ).toMatch(/row-level security/);
    });

    it.each<[string, Overrides, string]>([
      [
        'a kind that does not exist',
        { kind: 'refund' },
        'billing_charges_kind',
      ],
      [
        'a status that does not exist',
        { status: 'VOID' },
        'billing_charges_status',
      ],
      [
        'a collection that does not exist',
        { collection: 'cash' },
        'billing_charges_collection',
      ],
      [
        'a currency that is not a code',
        { currency: 'xaf' },
        'billing_charges_currency',
      ],
      [
        'a due that is not what is left',
        { creditApplied: '3000', due: '23000' },
        'billing_charges_amounts',
      ],
      [
        'a negative amount',
        { amount: '-1', due: '-1' },
        'billing_charges_amounts',
      ],
      [
        'more credit than it costs',
        { creditApplied: '23001', due: '-1' },
        'billing_charges_amounts',
      ],
      [
        'an expiry before it was issued',
        { expiresAt: '2026-03-31T08:00:00Z' },
        'billing_charges_expiry',
      ],
      ['paid without saying when', { status: 'PAID' }, 'billing_charges_paid'],
      [
        'open with a payment time',
        { paidAt: '2026-04-02T08:00:00Z' },
        'billing_charges_paid',
      ],
      [
        'terms that are not an object',
        { terms: '[]' },
        'billing_charges_terms',
      ],
      // ⚑ The tax (ADR 0128).
      [
        'a due that leaves out its tax',
        {
          taxTreatment: 'standard',
          taxStandingId: id(0x7a01),
          taxCode: 'TVA_STD',
          taxAmount: '4428',
        },
        'billing_charges_amounts',
      ],
      [
        'a tax without a standing',
        { taxAmount: '4428', due: '27428' },
        'billing_charges_tax',
      ],
      [
        'a tax charged under a reverse charge',
        {
          taxTreatment: 'reverse_charge',
          taxStandingId: id(0x7a01),
          taxAmount: '4428',
          due: '27428',
        },
        'billing_charges_tax',
      ],
      [
        'the standard tax without the pack’s code',
        {
          taxTreatment: 'standard',
          taxStandingId: id(0x7a01),
          taxAmount: '4428',
          due: '27428',
        },
        'billing_charges_tax',
      ],
    ])(
      'refuse a charge with %s, whatever code writes it',
      async (_what, overrides, constraint) => {
        expect(
          await errorOf(() =>
            inBusiness(SHOP, insertCharge(SHOP, id(0xc1), overrides)),
          ),
        ).toContain(constraint);
      },
    );

    it('refuse a second open charge for a period, and a second open addition; closed ones are no obstacle', async () => {
      await inBusiness(
        SHOP,
        insertCharge(SHOP, id(0xc1)),
        insertCharge(SHOP, id(0xc2), { kind: 'addition' }),
        insertCharge(SHOP, id(0xc3), { status: 'CANCELLED' }),
        insertCharge(SHOP, id(0xc4), {
          status: 'PAID',
          paidAt: '2026-04-02T08:00:00Z',
        }),
        insertCharge(SHOP, id(0xc5), { kind: 'addition', status: 'EXPIRED' }),
      );
      expect(
        await errorOf(() =>
          inBusiness(SHOP, insertCharge(SHOP, id(0xc6), { kind: 'first' })),
        ),
      ).toContain('billing_charges_open_period_uq');
      expect(
        await errorOf(() =>
          inBusiness(SHOP, insertCharge(SHOP, id(0xc7), { kind: 'addition' })),
        ),
      ).toContain('billing_charges_open_addition_uq');
      // Another business has its own.
      await inBusiness(DEPOT, insertCharge(DEPOT, id(0xc8)));
    });

    it.each<[string, Overrides, string]>([
      [
        'a reason that does not exist',
        { reason: 'gift', paymentId: null },
        'billing_credit_entries_reason',
      ],
      ['an amount of zero', { amount: '0' }, 'billing_credit_entries_sign'],
      [
        'credit applied that adds',
        { reason: 'credit_applied', paymentId: null },
        'billing_credit_entries_sign',
      ],
      [
        'a credited payment that takes',
        { amount: '-5000' },
        'billing_credit_entries_sign',
      ],
      [
        'a credited payment with no payment',
        { paymentId: null },
        'billing_credit_entries_payment',
      ],
      [
        'credit returned that names a payment',
        { reason: 'credit_returned' },
        'billing_credit_entries_payment',
      ],
      [
        'a currency that is not a code',
        { currency: 'francs' },
        'billing_credit_entries_currency',
      ],
      [
        'a charge that does not exist',
        { chargeId: id(0xdead) },
        'billing_credit_entries_charge_fk',
      ],
      [
        'another business’s charge',
        { chargeId: id(0xc9) },
        'billing_credit_entries_charge_fk',
      ],
    ])(
      'refuse a credit line with %s, whatever code writes it',
      async (_what, overrides, constraint) => {
        await inBusiness(SHOP, insertCharge(SHOP, id(0xc1)));
        await inBusiness(DEPOT, insertCharge(DEPOT, id(0xc9)));
        expect(
          await errorOf(() =>
            inBusiness(SHOP, insertCredit(SHOP, id(0xce1), overrides)),
          ),
        ).toContain(constraint);
      },
    );

    it.each<[string, Overrides, string]>([
      [
        'an outcome that does not exist',
        { outcome: 'refunded' },
        'billing_payments_outcome',
      ],
      ['an amount of zero', { amount: '0' }, 'billing_payments_amount'],
      [
        'a credited one with no reason',
        { outcome: 'credited' },
        'billing_payments_reason',
      ],
      [
        'a settled one with a reason',
        { reason: 'expired' },
        'billing_payments_reason',
      ],
      [
        'a reason that does not exist',
        { outcome: 'credited', reason: 'late' },
        'billing_payments_reason',
      ],
      ['an empty payment id', { paymentId: '' }, 'billing_payments_payment_id'],
      [
        'a currency that is not a code',
        { currency: 'XA' },
        'billing_payments_currency',
      ],
      [
        'a charge that does not exist',
        { chargeId: id(0xdead) },
        'billing_payments_charge_fk',
      ],
      [
        'another business’s charge',
        { chargeId: id(0xc9) },
        'billing_payments_charge_fk',
      ],
    ])(
      'refuse a payment with %s, whatever code writes it',
      async (_what, overrides, constraint) => {
        await inBusiness(SHOP, insertCharge(SHOP, id(0xc1)));
        await inBusiness(DEPOT, insertCharge(DEPOT, id(0xc9)));
        expect(
          await errorOf(() =>
            inBusiness(SHOP, insertPayment(SHOP, id(0xbb1), overrides)),
          ),
        ).toContain(constraint);
      },
    );

    it('refuse the same payment twice in a business, and take it in another', async () => {
      await inBusiness(
        SHOP,
        insertCharge(SHOP, id(0xc1)),
        insertPayment(SHOP, id(0xbb1)),
      );
      expect(
        await errorOf(() =>
          inBusiness(
            SHOP,
            insertPayment(SHOP, id(0xbb2), {
              amount: '1',
              outcome: 'credited',
              reason: 'not_open',
            }),
          ),
        ),
      ).toContain('billing_payments_payment_uq');
      await inBusiness(
        DEPOT,
        insertCharge(DEPOT, id(0xc9)),
        insertPayment(DEPOT, id(0xbb3), { chargeId: id(0xc9) }),
      );
    });

    it.each<[string, Overrides, string]>([
      [
        'a cycle that does not exist',
        { cycle: 'weekly' },
        'billing_subscriptions_cycle',
      ],
      [
        'an anchor day of 0',
        { anchorDay: 0 },
        'billing_subscriptions_anchor_day',
      ],
      [
        'an anchor day of 32',
        { anchorDay: 32 },
        'billing_subscriptions_anchor_day',
      ],
      [
        'a period with one end',
        { periodStartsAt: '2026-04-14T09:00:00Z' },
        'billing_subscriptions_period',
      ],
      [
        'a period that ends before it starts',
        {
          periodStartsAt: '2026-04-14T09:00:00Z',
          periodEndsAt: '2026-04-01T09:00:00Z',
        },
        'billing_subscriptions_period',
      ],
      [
        'products that are not a list',
        { products: '{}' },
        'billing_subscriptions_products',
      ],
      [
        'pending with no list of removals',
        { pending: '{}' },
        'billing_subscriptions_pending',
      ],
      [
        'pending that is not an object',
        { pending: '[]' },
        'billing_subscriptions_pending',
      ],
      [
        'no price book',
        { priceBookId: '' },
        'billing_subscriptions_price_book',
      ],
      [
        'a price book version of 0',
        { priceBookVersion: 0 },
        'billing_subscriptions_price_book',
      ],
      ['a version of 0', { version: 0 }, 'billing_subscriptions_version'],
    ])(
      'refuse a subscription with %s, whatever code writes it',
      async (_what, overrides, constraint) => {
        expect(
          await errorOf(() =>
            inBusiness(SHOP, insertSubscription(SHOP, id(0x5b1), overrides)),
          ),
        ).toContain(constraint);
      },
    );

    it('refuse a business a second subscription', async () => {
      await inBusiness(SHOP, insertSubscription(SHOP, id(0x5b1)));
      expect(
        await errorOf(() =>
          inBusiness(SHOP, insertSubscription(SHOP, id(0x5b2))),
        ),
      ).toContain('billing_subscriptions_business_uq');
      await inBusiness(DEPOT, insertSubscription(DEPOT, id(0x5b3)));
    });

    it('keep price book versions in order, and each book as its columns say', async () => {
      expect(await insertBook('book-1')).toBe('inserted');
      expect(await insertBook('book-2', { version: 2 })).toBe('inserted');
      // A tenant's books count on their own.
      expect(await insertBook('book-t1', { tenantId: id(0xf001) })).toBe(
        'inserted',
      );
      expect(await insertBook('book-y1', { country: 'YY' })).toBe('inserted');
      expect(await insertBook('book-1')).toContain('billing_price_books_pkey');
      expect(await insertBook('', { version: 12 })).toContain(
        'billing_price_books_id',
      );
      expect(await insertBook('book-3', { version: 2 })).toContain(
        'billing_price_books_public_uq',
      );
      expect(await insertBook('book-t2', { tenantId: id(0xf001) })).toContain(
        'billing_price_books_tenant_uq',
      );
      expect(await insertBook('book-4', { version: 0 })).toContain(
        'billing_price_books_version',
      );
      expect(
        await insertBook('book-5', { country: 'xx', version: 5 }),
      ).toContain('billing_price_books_country');
      expect(
        await insertBook('book-6', { currency: 'francs', version: 6 }),
      ).toContain('billing_price_books_currency');
      const says = (body: Record<string, unknown>) =>
        insertBook('book-7', {
          version: 7,
          body: JSON.stringify({
            id: 'book-7',
            country: 'XX',
            version: 7,
            currency: 'XAF',
            tenantId: null,
            ...body,
          }),
        });
      for (const body of [
        { id: 'book-8' },
        { country: 'YY' },
        { version: 8 },
        { currency: 'AED' },
        { tenantId: id(0xf001) },
      ]) {
        expect(await says(body)).toContain('billing_price_books_body');
      }
      expect(await insertBook('book-9', { version: 9, body: '[]' })).toContain(
        'billing_price_books_body',
      );
      // A book that does not say is refused too.
      expect(
        await insertBook('book-10', { version: 10, body: '{}' }),
      ).toContain('billing_price_books_body');
      expect(
        await insertBook('book-11', {
          version: 11,
          body: JSON.stringify({ id: 'book-11', country: 'XX', version: 11 }),
        }),
      ).toContain('billing_price_books_body');
      expect(await says({})).toBe('inserted');
    });
  });
});
