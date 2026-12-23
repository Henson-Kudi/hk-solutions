import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
} from '@hk/core/accounts/domain';
import {
  createFakeLedgerGate,
  createLedger,
  createTestChartReader,
  createTestLedgerProfiles,
  ledgerTotalsConformance,
  type Actor,
  type BusinessScope,
  type LedgerStorageSubject,
} from '@hk/core/ledger/application';
import {
  TEST_CONTACT_IDS,
  TEST_FOREIGN_CURRENCY,
  TEST_FX_IDS,
  TEST_REVALUATION_CLASSES,
  createTestFxChart,
  testIntent,
} from '@hk/core/ledger/domain';
import { createDatabase, type Database } from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { Decimal, createUuidV7Generator } from '@hk/platform/universal';
import { ledgerIntegrityStatements } from './integrity';
import { PgLedgerRepository, createPgLedgerUnitOfWork } from './pg-ledger';
import { ledgerTables, type LedgerTables } from './schema';

/**
 * What accounts hold, summed over time, and revaluing foreign money, on
 * PostgreSQL. The refusals are in pg-closing.failure.spec.ts.
 *
 * Every name, amount, rate and id here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const XXA = TEST_FOREIGN_CURRENCY;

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

describeWithPostgres('totals and revaluation on PostgreSQL', () => {
  let schema: TestSchema<LedgerTables>;
  let database: Database;
  let storage: LedgerStorageSubject;

  const asAdmin = async <Row extends Record<string, unknown>>(
    query: string,
  ): Promise<Row[]> => (await schema.admin.query(query)).rows as Row[];

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'closing',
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
      name: 'closing-spec',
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

  describe('PgLedgerRepository sums what accounts hold', () => {
    for (const testCase of ledgerTotalsConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  // ⚑ ADR 0118 changed this test: what is owed is reversed the day after
  // each month-end, so each month starts again from the historical cost.
  // Merged marked it.failing.
  it.failing(
    'follows a receivable in foreign money through two month-ends: a rise, then a fall',
    async () => {
      const profiles = createTestLedgerProfiles();
      profiles.set({ revaluation: TEST_REVALUATION_CLASSES });
      const ledger = createLedger({
        ...storage,
        chart: createTestChartReader(createTestFxChart()),
        profiles,
        gate: createFakeLedgerGate(),
        newId: createUuidV7Generator(),
      });
      const on = { scope: SHOP, actor: owner };
      await ledger.openFiscalYear({ ...on, startDate: '2026-01-01' });
      // 10 in foreign money, sold on credit at 650.
      await ledger.postEvent({
        scope: SHOP,
        intent: testIntent({
          currency: XXA,
          exchangeRate: '650',
          lines: [
            {
              kind: 'line.receivable',
              amount: '10',
              contactId: TEST_CONTACT_IDS.customer,
            },
            { kind: 'line.revenue', amount: '10' },
          ],
        }),
      });

      const march = await ledger.revalue({
        ...on,
        asOf: '2026-03-31',
        rates: { [XXA]: '660' },
        requestId: 'reval-march',
      });
      const april = await ledger.revalue({
        ...on,
        asOf: '2026-04-30',
        rates: { [XXA]: '645' },
        requestId: 'reval-april',
      });
      expect(
        [
          ...march.journals,
          ...march.reversals,
          ...april.journals,
          ...april.reversals,
        ].map((journal) => [
          journal.number,
          journal.postingDate,
          journal.exchangeRate,
        ]),
      ).toEqual([
        ['FX-000001', '2026-03-31', '660'],
        ['FX-000002', '2026-04-01', '660'],
        ['FX-000003', '2026-04-30', '645'],
        ['FX-000004', '2026-05-01', '645'],
      ]);

      const net = async (accountId: string, through?: string) =>
        (
          await storage.unitOfWork.tenant(SHOP, () =>
            storage.ledger.sumBalances({
              accountId,
              ...(through === undefined ? {} : { through }),
            }),
          )
        )
          .reduce(
            (sum, total) => sum.plus(total.debit).minus(total.credit),
            Decimal.ZERO,
          )
          .toString();
      // At the end of April: 10 at 645. March's gain of 100 was reversed on
      // 1 April; April's loss is 50 below the historical 6500.
      expect(await net(ACCOUNTS.receivables, '2026-04-30')).toBe('6450');
      expect(await net(TEST_FX_IDS.gainTrade, '2026-04-30')).toBe('0');
      expect(await net(TEST_FX_IDS.lossTrade, '2026-04-30')).toBe('50');
      // After 1 May: back at the historical cost, nothing left on either.
      expect(await net(ACCOUNTS.receivables)).toBe('6500');
      expect(await net(TEST_FX_IDS.gainTrade)).toBe('0');
      expect(await net(TEST_FX_IDS.lossTrade)).toBe('0');
      // The foreign amount itself never moved.
      expect(
        await asAdmin(
          `select sum(amount_txn)::text as held
           from ${schema.name}.account_balances
          where account_id = '${ACCOUNTS.receivables}' and branch_id = '${TEST_BRANCH_1}'`,
        ),
      ).toEqual([{ held: '10.0000' }]);
      expect(await ledger.verifyBalances({ scope: SHOP })).toEqual({
        matches: true,
        differences: [],
      });
    },
  );
});
