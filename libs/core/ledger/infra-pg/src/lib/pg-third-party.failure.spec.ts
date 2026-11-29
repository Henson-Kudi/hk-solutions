import { TEST_BRANCH_1 } from '@hk/core/accounts/domain';
import {
  ledgerContactBalancesConformance,
  type BusinessScope,
  type LedgerStorageSubject,
} from '@hk/core/ledger/application';
import {
  TEST_LEDGER_IDS,
  createTestPeriods,
  testPeriodId,
} from '@hk/core/ledger/domain';
import { createDatabase, type Database } from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { createUuidV7Generator } from '@hk/platform/universal';
import { ledgerIntegrityStatements } from './integrity';
import { PgLedgerRepository, createPgLedgerUnitOfWork } from './pg-ledger';
import { ledgerTables, type LedgerTables } from './schema';

/**
 * FAILURE-PATH TESTS FOR CUSTOMERS' AND SUPPLIERS' ACCOUNTS on PostgreSQL
 * (ADR 0034). They were written, reviewed and merged before the
 * implementation, marked `it.failing`. When the implementation lands,
 * `it.failing` becomes `it` and nothing else in a test changes.
 *
 * Every name, amount and id here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };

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

describeWithPostgres('customers’ and suppliers’ shares on PostgreSQL', () => {
  let schema: TestSchema<LedgerTables>;
  let database: Database;
  let storage: LedgerStorageSubject;

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'thirdparty',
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
      name: 'third-party-spec',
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

  describe('PgLedgerRepository keeps each contact’s share apart', () => {
    for (const testCase of ledgerContactBalancesConformance) {
      it.failing(testCase.name, () => testCase.run(storage));
    }
  });

  it.failing('refuses a balance whose contact is not an id', async () => {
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
    let constraint: unknown = 'nothing was refused';
    try {
      await storage.unitOfWork.tenant(SHOP, () =>
        storage.ledger.replaceBalances([
          {
            accountId: id(0x12),
            periodId: testPeriodId(3),
            branchId: TEST_BRANCH_1,
            currency: 'XTS',
            contactId: 'someone',
            debit: '1',
            credit: '0',
            amountTxn: '1',
          },
        ]),
      );
    } catch (error) {
      constraint = (error as { cause?: { constraint?: string } }).cause
        ?.constraint;
    }
    expect(constraint).toBe('account_balances_contact_key');
  });
});
