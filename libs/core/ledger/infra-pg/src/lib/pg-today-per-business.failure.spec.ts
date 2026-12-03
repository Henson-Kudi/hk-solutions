import {
  createFakeLedgerGate,
  createLedger,
  createTestChartReader,
  createTestLedgerProfiles,
  type Actor,
  type BusinessScope,
  type LedgerStorageSubject,
  type Today,
} from '@hk/core/ledger/application';
import { LEDGER_ERRORS, testJournalDraft } from '@hk/core/ledger/domain';
import {
  createDatabase,
  requireTenantContext,
  type Database,
} from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import {
  DomainError,
  createUuidV7Generator,
  isDomainError,
} from '@hk/platform/universal';
import { ledgerIntegrityStatements } from './integrity';
import { PgLedgerRepository, createPgLedgerUnitOfWork } from './pg-ledger';
import { ledgerTables, type LedgerTables } from './schema';

/**
 * ⚑ The ledger's `today`, answered for each business, on PostgreSQL (ADR
 * 0059). Written before the code, and merged marked `it.failing`: the
 * implementation PR turns each test into `it` and changes nothing else
 * here.
 *
 * `today` reads the business from the tenant context of the transaction
 * the ledger has open, as core/tenancy's answer reads the business's row
 * there. Every name, amount and id here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const DOUALA: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DUBAI: BusinessScope = { tenantId: id(0xf002), businessId: id(0xb002) };
const NOWHERE: BusinessScope = { tenantId: id(0xf003), businessId: id(0xb003) };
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

describeWithPostgres('today for each business, on PostgreSQL', () => {
  let schema: TestSchema<LedgerTables>;
  let database: Database;
  let storage: LedgerStorageSubject;

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'today',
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
      name: 'today-spec',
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

  /**
   * Half past ten at night on 31 December 2026, in UTC: still the 31st in
   * Douala, already 1 January 2027 in Dubai.
   */
  const today: Today = async () => {
    const { businessId } = requireTenantContext();
    if (businessId === NOWHERE.businessId) {
      throw new DomainError(
        'TEST_BUSINESS_NOT_FOUND',
        'The business was not found.',
        { kind: 'not-found' },
      );
    }
    return businessId === DUBAI.businessId ? '2027-01-01' : '2026-12-31';
  };

  /** One ledger for all three businesses, each with 2026 open. */
  const books = async () => {
    const parts = {
      ...storage,
      chart: createTestChartReader(),
      profiles: createTestLedgerProfiles(),
      gate: createFakeLedgerGate(),
      newId: createUuidV7Generator(),
    };
    const setUp = createLedger(parts);
    for (const scope of [DOUALA, DUBAI, NOWHERE]) {
      await setUp.openFiscalYear({
        scope,
        actor: owner,
        startDate: '2026-01-01',
      });
    }
    const ledger = createLedger({ ...parts, today });
    const post = (scope: BusinessScope, postingDate: string) => {
      const draft = testJournalDraft();
      return ledger.postManualJournal({
        scope,
        actor: owner,
        requestId: `request-${postingDate}`,
        journal: {
          journalType: 'GENERAL',
          postingDate,
          currency: draft.currency,
          exchangeRate: draft.exchangeRate,
          lines: draft.lines,
        },
      });
    };
    return { post };
  };

  const yearsOf = async (scope: BusinessScope): Promise<number> =>
    Number(
      (
        await schema.admin.query(
          `select count(*) as n from ${schema.name}.fiscal_years
            where business_id = $1`,
          [scope.businessId],
        )
      ).rows[0].n,
    );

  const journalsOf = async (scope: BusinessScope): Promise<number> =>
    Number(
      (
        await schema.admin.query(
          `select count(*) as n from ${schema.name}.journals
            where business_id = $1`,
          [scope.businessId],
        )
      ).rows[0].n,
    );

  const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
    try {
      await action();
    } catch (error) {
      return isDomainError(error) ? error.code : `not a domain error: ${error}`;
    }
    return 'nothing was thrown';
  };

  it.failing(
    'opens years up to the one after each business’s own today',
    async () => {
      const { post } = await books();
      // 2028 is the year after today's in Dubai, and two years on in Douala.
      await post(DUBAI, '2028-01-05');
      expect(await yearsOf(DUBAI)).toBe(3);
      expect(await journalsOf(DUBAI)).toBe(1);

      expect(await errorOf(() => post(DOUALA, '2028-01-05'))).toBe(
        LEDGER_ERRORS.PERIOD_NOT_FOUND,
      );
      expect(await yearsOf(DOUALA)).toBe(1);
      expect(await journalsOf(DOUALA)).toBe(0);
    },
  );

  it.failing(
    'refuses the posting and stores nothing when today cannot be told',
    async () => {
      const { post } = await books();
      expect(await errorOf(() => post(NOWHERE, '2026-03-15'))).toBe(
        'TEST_BUSINESS_NOT_FOUND',
      );
      expect(await journalsOf(NOWHERE)).toBe(0);
      expect(await yearsOf(NOWHERE)).toBe(1);
    },
  );
});
