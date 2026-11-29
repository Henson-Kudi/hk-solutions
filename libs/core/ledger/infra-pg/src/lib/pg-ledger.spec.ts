import {
  createFakeLedgerGate,
  createLedger,
  createTestChartReader,
  createTestLedgerProfiles,
  ledgerRepositoryConformance,
  ledgerReportsConformance,
  type Actor,
  type BusinessScope,
  type LedgerStorageSubject,
} from '@hk/core/ledger/application';
import {
  TEST_CONTACT_IDS,
  LEDGER_ERRORS,
  TEST_LEDGER_IDS,
  createTestPeriods,
  testIntent,
  testJournalEntry,
  testPeriodId,
  type Period,
} from '@hk/core/ledger/domain';
import { createDatabase, type Database } from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { createUuidV7Generator, isDomainError } from '@hk/platform/universal';
import { ledgerIntegrityStatements } from './integrity';
import { PgLedgerRepository, createPgLedgerUnitOfWork } from './pg-ledger';
import { ledgerTables, type LedgerTables } from './schema';

/**
 * The ledger on PostgreSQL, doing what it is asked. The refusals are in
 * pg-ledger.failure.spec.ts.
 *
 * Every name, amount and id here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };

const TABLES = [
  'fiscal_years',
  'periods',
  'journals',
  'journal_lines',
  'posting_exceptions',
  'account_balances',
  'journal_sequences',
];

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('the ledger on PostgreSQL', () => {
  let schema: TestSchema<LedgerTables>;
  let database: Database;
  let storage: LedgerStorageSubject;

  const asAdmin = async <Row extends Record<string, unknown>>(
    query: string,
  ): Promise<Row[]> => (await schema.admin.query(query)).rows as Row[];

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'ledger',
      define: (pgSchema) => ledgerTables(pgSchema),
    });
    for (const statement of ledgerIntegrityStatements({
      schema: schema.name,
      appRole: `${schema.name}_app`,
    })) {
      await schema.admin.query(statement);
    }
    database = createDatabase({
      url: schema.appUrl,
      name: 'ledger-spec',
      maxConnections: 8,
    });
    storage = {
      ledger: new PgLedgerRepository(schema.tables, createUuidV7Generator()),
      unitOfWork: createPgLedgerUnitOfWork(database),
    };
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    // In one statement: the tables refer to one another.
    await schema.admin.query(
      `truncate ${TABLES.map((name) => `${schema.name}.${name}`).join(', ')}`,
    );
  });

  describe('PgLedgerRepository conformance', () => {
    for (const testCase of ledgerRepositoryConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  describe('PgLedgerRepository reads lines for reports', () => {
    for (const testCase of ledgerReportsConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  it('carries a business through a year: opening, posting, an exception fixed, a reversal, a close', async () => {
    const profiles = createTestLedgerProfiles();
    const chart = createTestChartReader();
    const ledger = createLedger({
      ...storage,
      chart,
      profiles,
      gate: createFakeLedgerGate(),
      newId: createUuidV7Generator(),
    });
    const on = { scope: SHOP, actor: owner };
    const { periods } = await ledger.openFiscalYear({
      ...on,
      startDate: '2026-01-01',
    });

    // A sale in foreign money, that needs a rounding line.
    const sale = await ledger.postEvent({
      scope: SHOP,
      intent: testIntent({
        currency: 'XXA',
        exchangeRate: '1.005',
        lines: [
          {
            kind: 'line.receivable',
            amount: '10.00',
            contactId: TEST_CONTACT_IDS.customer,
          },
          { kind: 'line.revenue', amount: '3.33' },
          { kind: 'line.revenue', amount: '3.33' },
          { kind: 'line.revenue', amount: '3.34' },
        ],
      }),
    });
    if (sale.outcome !== 'posted') throw new Error('not posted');
    expect(sale.journal.lines).toHaveLength(5);

    // An event with a line no rule covers: kept, then fixed and retried.
    const failed = await ledger.postEvent({
      scope: SHOP,
      intent: testIntent({
        eventId: id(0xe102),
        lines: [
          {
            kind: 'line.receivable',
            amount: '50.00',
            contactId: TEST_CONTACT_IDS.customer,
          },
          { kind: 'line.deposit', amount: '50.00' },
        ],
      }),
    });
    if (failed.outcome !== 'exception') throw new Error('not an exception');
    profiles.set({
      rules: [
        ...(await profiles.current()).rules,
        {
          eventType: testIntent().eventType,
          lineKind: 'line.deposit',
          role: 'income.sales.goods',
          side: 'credit',
        },
      ],
    });
    const retried = await ledger.retryException({
      ...on,
      exceptionId: failed.exceptionId,
    });
    expect(retried).toMatchObject({
      outcome: 'posted',
      journal: { number: 'SALES-000002' },
    });
    expect(await ledger.listOpenExceptions(on)).toEqual([]);

    await ledger.reverseJournal({
      ...on,
      journalId: sale.journal.id,
      postingDate: '2026-03-31',
      requestId: 'reversal-1',
    });
    for (const month of [1, 2, 3]) {
      await ledger.changePeriodStatus({
        ...on,
        periodId: (periods[month - 1] as Period).id,
        to: 'CLOSED',
      });
    }

    expect(await ledger.verifyBalances({ scope: SHOP })).toEqual({
      matches: true,
      differences: [],
    });
    // In the database itself: every journal balances, and so do the books.
    expect(
      await asAdmin(
        `select count(*)::int as journals from ${schema.name}.journals`,
      ),
    ).toEqual([{ journals: 3 }]);
    expect(
      await asAdmin(
        `select (sum(debit) - sum(credit))::text as difference from ${schema.name}.journal_lines`,
      ),
    ).toEqual([{ difference: '0.0000' }]);
    expect(
      await asAdmin(
        `select (sum(debit) - sum(credit))::text as difference from ${schema.name}.account_balances`,
      ),
    ).toEqual([{ difference: '0.0000' }]);
  });

  describe('what only an overlap in time can show', () => {
    const YEAR = {
      id: TEST_LEDGER_IDS.fiscalYear,
      startDate: '2026-01-01',
      endDate: '2026-12-31',
    };

    const service = () =>
      createLedger({
        ...storage,
        chart: createTestChartReader(),
        profiles: createTestLedgerProfiles(),
        gate: createFakeLedgerGate(),
        newId: createUuidV7Generator(),
      });

    /**
     * Runs `first` inside a unit of work that holds the calendar for
     * writing, starts `second` while it is held, and says whether `second`
     * waited and what it gave in the end.
     */
    const overlapping = async <T>(
      first: () => Promise<void>,
      second: () => Promise<T>,
    ): Promise<{ early: T | 'waiting'; late: T | string }> => {
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let lockTaken = (): void => undefined;
      const taken = new Promise<void>((resolve) => {
        lockTaken = resolve;
      });
      const holder = storage.unitOfWork.tenant(SHOP, async () => {
        await storage.ledger.lockCalendar('write');
        lockTaken();
        await held;
        await first();
      });
      await taken;
      const attempt = second().catch((error: unknown) =>
        isDomainError(error) ? error.code : `not a domain error: ${error}`,
      );
      const early = await Promise.race([
        attempt,
        new Promise<'waiting'>((resolve) => {
          setTimeout(() => resolve('waiting'), 400);
        }),
      ]);
      release();
      await holder;
      return { early: early as T | 'waiting', late: await attempt };
    };

    it('makes an event wait for a period that is being closed, and then refuses it', async () => {
      const ledger = service();
      await storage.unitOfWork.tenant(SHOP, () =>
        storage.ledger.insertFiscalYear(YEAR, createTestPeriods()),
      );
      const { early, late } = await overlapping(
        // The close: not committed yet when the event arrives.
        async () => {
          for (const month of [1, 2, 3]) {
            await storage.ledger.updatePeriodStatus(
              testPeriodId(month),
              'CLOSED',
            );
          }
        },
        () => ledger.postEvent({ scope: SHOP, intent: testIntent() }),
      );
      expect(early).toBe('waiting');
      expect(late).toMatchObject({
        outcome: 'exception',
        reason: 'period_closed',
      });
      expect(await asAdmin(`select id from ${schema.name}.journals`)).toEqual(
        [],
      );
    });

    it('makes a fiscal year wait for one being opened, and then refuses the overlap', async () => {
      const ledger = service();
      const { early, late } = await overlapping(
        () => storage.ledger.insertFiscalYear(YEAR, createTestPeriods()),
        // Another start date, so no unique index stands in the way.
        () =>
          ledger.openFiscalYear({
            scope: SHOP,
            actor: owner,
            startDate: '2026-07-01',
          }),
      );
      expect(early).toBe('waiting');
      expect(late).toBe(LEDGER_ERRORS.FISCAL_YEAR_INVALID);
      expect(
        await asAdmin(
          `select start_date::text from ${schema.name}.fiscal_years`,
        ),
      ).toEqual([{ start_date: '2026-01-01' }]);
    });
  });

  it('refuses a fiscal year that overlaps another even when it brings no periods', async () => {
    // With periods, their own unique index would refuse it: this is the
    // check on the years themselves.
    await storage.unitOfWork.tenant(SHOP, () =>
      storage.ledger.insertFiscalYear(
        {
          id: TEST_LEDGER_IDS.fiscalYear,
          startDate: '2026-01-01',
          endDate: '2026-12-31',
        },
        createTestPeriods(),
      ),
    );
    await expect(
      storage.unitOfWork.tenant(SHOP, () =>
        storage.ledger.insertFiscalYear(
          { id: id(0xd100), startDate: '2026-07-01', endDate: '2027-06-30' },
          [],
        ),
      ),
    ).rejects.toMatchObject({ code: LEDGER_ERRORS.FISCAL_YEAR_INVALID });
  });

  it('gives a journal’s lines back in the order they were posted, whatever their row ids', async () => {
    // Row ids that count down: the order must come from the line numbers.
    let next = 0xffff;
    const descending = new PgLedgerRepository(schema.tables, () => {
      next -= 1;
      return id(next);
    });
    const journal = testJournalEntry();
    const [debit, credit] = journal.lines;
    journal.lines = [
      { ...debit, debit: '60.00', amountTxn: '60', memo: 'first' },
      { ...debit, debit: '40.00', amountTxn: '40', memo: 'second' },
      { ...credit, credit: '70.00', amountTxn: '-70', memo: 'third' },
      { ...credit, credit: '30.00', amountTxn: '-30', memo: 'fourth' },
    ] as typeof journal.lines;
    const read = await storage.unitOfWork.tenant(SHOP, async () => {
      await descending.insertFiscalYear(
        {
          id: TEST_LEDGER_IDS.fiscalYear,
          startDate: '2026-01-01',
          endDate: '2026-12-31',
        },
        createTestPeriods(),
      );
      await descending.insertJournal(journal);
      return descending.findJournal(journal.id);
    });
    expect(read?.lines.map((line) => line.memo)).toEqual([
      'first',
      'second',
      'third',
      'fourth',
    ]);
  });

  it('stamps every row with its business', async () => {
    const ledger = createLedger({
      ...storage,
      chart: createTestChartReader(),
      profiles: createTestLedgerProfiles(),
      gate: createFakeLedgerGate(),
      newId: createUuidV7Generator(),
    });
    await ledger.openFiscalYear({
      scope: SHOP,
      actor: owner,
      startDate: '2026-01-01',
    });
    await ledger.postEvent({ scope: SHOP, intent: testIntent() });
    for (const name of TABLES.filter((item) => item !== 'posting_exceptions')) {
      expect([
        name,
        await asAdmin(
          `select distinct tenant_id, business_id from ${schema.name}.${name}`,
        ),
      ]).toEqual([
        name,
        [{ tenant_id: SHOP.tenantId, business_id: SHOP.businessId }],
      ]);
    }
  });
});
