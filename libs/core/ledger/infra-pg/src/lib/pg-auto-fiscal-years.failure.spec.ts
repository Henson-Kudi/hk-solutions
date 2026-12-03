import {
  createFakeLedgerGate,
  createLedger,
  createTestChartReader,
  createTestLedgerProfiles,
  type Actor,
  type BusinessScope,
  type LedgerStorageSubject,
} from '@hk/core/ledger/application';
import { testIntent } from '@hk/core/ledger/domain';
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
 * ⚑ The ledger on PostgreSQL: a posting opens the fiscal year it is dated
 * in (ADR 0053). Written before the code: each test is marked `it.failing`
 * until the implementation PR, which turns it into `it` and changes
 * nothing else here.
 *
 * Every name, amount and id here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };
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

describeWithPostgres('fiscal years opened by postings, on PostgreSQL', () => {
  let schema: TestSchema<LedgerTables>;
  let database: Database;
  let storage: LedgerStorageSubject;

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'autoyears',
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
      name: 'autoyears-spec',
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

  /** The shop's books for 2026, on 28 December 2026. */
  const books = async () => {
    const ledger = createLedger({
      ...storage,
      chart: createTestChartReader(),
      profiles: createTestLedgerProfiles(),
      gate: createFakeLedgerGate(),
      newId: createUuidV7Generator(),
      today: () => '2026-12-28',
    });
    for (const scope of [SHOP, DEPOT]) {
      await ledger.openFiscalYear({
        scope,
        actor: owner,
        startDate: '2026-01-01',
      });
    }
    const yearsOf = (scope: BusinessScope) =>
      storage.unitOfWork.tenant(scope, async () =>
        (await storage.ledger.listFiscalYears())
          .map((year) => `${year.startDate} to ${year.endDate}`)
          .sort(),
      );
    return { ledger, yearsOf };
  };

  it.failing(
    'opens the year in the database, with its twelve periods',
    async () => {
      const { ledger, yearsOf } = await books();
      expect(
        await ledger.postEvent({
          scope: SHOP,
          intent: testIntent({ documentDate: '2027-01-05' }),
        }),
      ).toMatchObject({
        outcome: 'posted',
        journal: { postingDate: '2027-01-05' },
      });
      expect(await yearsOf(SHOP)).toEqual([
        '2026-01-01 to 2026-12-31',
        '2027-01-01 to 2027-12-31',
      ]);
      expect(
        await ledger.listPeriods({ scope: SHOP, actor: owner }),
      ).toHaveLength(24);
      // Another business's books are its own.
      expect(await yearsOf(DEPOT)).toEqual(['2026-01-01 to 2026-12-31']);
      expect(await ledger.verifyBalances({ scope: SHOP })).toEqual({
        matches: true,
        differences: [],
      });
    },
  );

  it.failing(
    'opens it once when several postings need it at the same moment, and posts them all',
    async () => {
      const { ledger, yearsOf } = await books();
      const post = (n: number) =>
        ledger
          .postEvent({
            scope: SHOP,
            intent: testIntent({
              eventId: id(0xe100 + n),
              documentId: id(0xe200 + n),
              documentDate: '2027-01-02',
            }),
          })
          .then(
            (result) => result.outcome,
            (error: unknown) =>
              isDomainError(error) ? error.code : `failed: ${String(error)}`,
          );
      expect(
        await Promise.all([post(1), post(2), post(3), post(4), post(5)]),
      ).toEqual(['posted', 'posted', 'posted', 'posted', 'posted']);
      expect(await yearsOf(SHOP)).toEqual([
        '2026-01-01 to 2026-12-31',
        '2027-01-01 to 2027-12-31',
      ]);
      expect(
        await ledger.listPeriods({ scope: SHOP, actor: owner }),
      ).toHaveLength(24);
      expect(await ledger.verifyBalances({ scope: SHOP })).toEqual({
        matches: true,
        differences: [],
      });
    },
  );

  it.failing('keeps no year when the journal is refused', async () => {
    const { ledger, yearsOf } = await books();
    const refused = await ledger
      .postManualJournal({
        scope: SHOP,
        actor: owner,
        requestId: 'request-1',
        journal: {
          journalType: 'GENERAL',
          postingDate: '2027-02-10',
          currency: testIntent().currency,
          exchangeRate: '1',
          // Nothing to post: refused after the year was opened for it.
          lines: [],
        },
      })
      .then(
        () => 'posted',
        (error: unknown) => (isDomainError(error) ? error.code : 'failed'),
      );
    expect(refused).toBe('LEDGER_JOURNAL_INVALID');
    expect(await yearsOf(SHOP)).toEqual(['2026-01-01 to 2026-12-31']);
    // And the next posting opens it as if nothing had happened.
    expect(
      await ledger.postEvent({
        scope: SHOP,
        intent: testIntent({ documentDate: '2027-01-05' }),
      }),
    ).toMatchObject({ outcome: 'posted' });
    expect(await yearsOf(SHOP)).toHaveLength(2);
  });
});
