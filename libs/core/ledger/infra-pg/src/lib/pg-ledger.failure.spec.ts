import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
} from '@hk/core/accounts/domain';
import {
  createFakeLedgerGate,
  createLedger,
  createRecordingLedgerAudit,
  createTestChartReader,
  createTestLedgerProfiles,
  ledgerRepositoryFailureConformance,
  type Actor,
  type BusinessScope,
  type LedgerStorageSubject,
  type PostEventResult,
} from '@hk/core/ledger/application';
import {
  LEDGER_ERRORS,
  TEST_LEDGER_IDS,
  createTestPeriods,
  testIntent,
  testJournalDraft,
  testJournalEntry,
  testPeriodId,
  type Period,
} from '@hk/core/ledger/domain';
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
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { createUuidV7Generator, isDomainError } from '@hk/platform/universal';
import { sql } from 'drizzle-orm';
import { ledgerIntegrityStatements } from './integrity';
import { PgLedgerRepository, createPgLedgerUnitOfWork } from './pg-ledger';
import { ledgerTables, type LedgerTables } from './schema';

/**
 * FAILURE-PATH TESTS FOR THE LEDGER (plan row 3.6). They are written and
 * reviewed before the implementation. Each is marked `it.failing`: Jest
 * reports it as passing only while its body fails, and fails the run if it
 * ever passes by accident. When the implementation lands, `it.failing`
 * becomes `it` and nothing else in a test changes. If a test looks wrong,
 * stop and raise it. Do not edit it to make the code pass.
 *
 * What the ledger refuses on PostgreSQL: what every storage refuses, what
 * the tables themselves refuse whatever code writes to them, and what
 * happens when two requests arrive at the same moment.
 *
 * Every name, amount and id here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const TENANT = id(0xf001);
const SHOP: BusinessScope = { tenantId: TENANT, businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: TENANT, businessId: id(0xb002) };
const ELSEWHERE: BusinessScope = {
  tenantId: id(0xf002),
  businessId: id(0xb003),
};
const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };

const TABLES = [
  'fiscal_years',
  'periods',
  'journals',
  'journal_lines',
  'posting_exceptions',
  'account_balances',
  'journal_sequences',
] as const;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describe('ledgerIntegrityStatements', () => {
  it.failing(
    'takes update, delete and truncate on the journals away from the app role, and adds the balance trigger',
    () => {
      const statements = ledgerIntegrityStatements({
        schema: 'core',
        appRole: 'hk_core_app',
      });
      expect(statements.slice(0, 2)).toEqual([
        'revoke update, delete, truncate on table core.journals from hk_core_app',
        'revoke update, delete, truncate on table core.journal_lines from hk_core_app',
      ]);
      expect(statements.join('\n')).toContain(
        'create constraint trigger journals_balanced',
      );
      expect(statements.join('\n')).toContain(
        'create constraint trigger journal_lines_balanced',
      );
    },
  );

  it.failing.each([
    ['core; drop table x', 'hk_core_app'],
    ['core', 'hk_core_app; --'],
    ['Core', 'hk_core_app'],
    ['core', ''],
  ])(
    'refuses names that are not plain identifiers: %s / %s',
    (schema, appRole) => {
      expect(() => ledgerIntegrityStatements({ schema, appRole })).toThrow(
        /identifier/,
      );
    },
  );
});

describeWithPostgres('the ledger on PostgreSQL: what is refused', () => {
  let schema: TestSchema<LedgerTables>;
  let database: Database;
  let storage: LedgerStorageSubject;
  const newRowId = createUuidV7Generator();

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

  /** Runs raw SQL as the app role inside one business, as a service would. */
  const inBusiness = <Row extends Record<string, unknown>>(
    scope: BusinessScope,
    ...statements: ReturnType<typeof sql>[]
  ): Promise<Row[]> =>
    storage.unitOfWork.tenant(scope, async () => {
      let rows: Row[] = [];
      for (const statement of statements) {
        const result = await requireTenantTransaction().execute<Row>(statement);
        rows = result.rows as unknown as Row[];
      }
      return rows;
    });

  /** Reads as the database superuser: past row-level security, for checking. */
  const asAdmin = async <Row extends Record<string, unknown>>(
    query: string,
  ): Promise<Row[]> => (await schema.admin.query(query)).rows as Row[];

  const count = async (name: string): Promise<number> =>
    (
      await asAdmin<{ n: number }>(
        `select count(*)::int as n from ${schema.name}.${name}`,
      )
    )[0]?.n ?? -1;

  const YEAR = {
    id: TEST_LEDGER_IDS.fiscalYear,
    startDate: '2026-01-01',
    endDate: '2026-12-31',
  };

  /** The depot's period for a month: row ids are unique across businesses. */
  const depotPeriodId = (month: number): string => id(0xd500 + month);

  /** Opens 2026. The shop gets the made-up ledger's ids, the depot its own. */
  const openYear = (scope: BusinessScope = SHOP) =>
    storage.unitOfWork.tenant(scope, () =>
      scope === SHOP
        ? storage.ledger.insertFiscalYear(YEAR, createTestPeriods())
        : storage.ledger.insertFiscalYear(
            { ...YEAR, id: id(0xd500) },
            createTestPeriods().map((period) => ({
              ...period,
              id: depotPeriodId(period.index),
              fiscalYearId: id(0xd500),
            })),
          ),
    );

  /** A ledger service on this storage, with settings the test can change. */
  const service = () => {
    const profiles = createTestLedgerProfiles();
    const audit = createRecordingLedgerAudit();
    const ledger = createLedger({
      ...storage,
      chart: createTestChartReader(),
      profiles,
      audit,
      gate: createFakeLedgerGate(),
      newId: createUuidV7Generator(),
    });
    return { ledger, profiles, audit };
  };

  /** A journal row written with raw SQL: valid unless overridden. */
  const rawJournal = (
    scope: BusinessScope,
    journalId: string,
    overrides: Partial<Record<string, string | null>> = {},
  ) => {
    const row = {
      businessId: scope.businessId,
      number: `RAW-${journalId.slice(-4)}`,
      journalType: 'GENERAL',
      postingDate: '2026-03-15',
      periodId: testPeriodId(3),
      eventId: `raw-${journalId.slice(-4)}`,
      currency: 'XTS',
      exchangeRate: '1',
      reversalOf: null,
      ...overrides,
    };
    return sql`insert into ${table('journals')}
        (id, tenant_id, business_id, number, journal_type, posting_date,
         document_date, period_id, source_product, source_document_type,
         source_document_id, event_id, currency, exchange_rate, reversal_of)
      values (${journalId}, ${scope.tenantId}, ${row.businessId}, ${row.number},
              ${row.journalType}, ${row.postingDate}, ${row.postingDate},
              ${row.periodId}, 'test', 'test.raw', 'doc', ${row.eventId},
              ${row.currency}, ${row.exchangeRate}, ${row.reversalOf})`;
  };

  /** A line row written with raw SQL. */
  const rawLine = (
    scope: BusinessScope,
    journalId: string,
    lineNo: number,
    debit: string,
    credit: string,
    overrides: Partial<Record<string, string | null>> = {},
  ) => {
    const row = {
      businessId: scope.businessId,
      amountTxn: debit !== '0' ? debit : `-${credit}`,
      memo: null,
      ...overrides,
    };
    return sql`insert into ${table('journal_lines')}
        (id, tenant_id, business_id, journal_id, line_no, account_id, debit,
         credit, amount_txn, branch_id, memo)
      values (${newRowId()}, ${scope.tenantId}, ${row.businessId}, ${journalId},
              ${lineNo}, ${ACCOUNTS.sales}, ${debit}, ${credit},
              ${row.amountTxn}, ${TEST_BRANCH_1}, ${row.memo})`;
  };

  const JOURNAL = id(0xe001);

  /** A balanced journal of two lines, by raw SQL, in one transaction. */
  const rawBalanced = (scope: BusinessScope, journalId: string = JOURNAL) =>
    inBusiness(
      scope,
      rawJournal(scope, journalId),
      rawLine(scope, journalId, 1, '100', '0'),
      rawLine(scope, journalId, 2, '0', '100'),
    );

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'ledgerfail',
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
      name: 'ledger-failure-spec',
      maxConnections: 16,
    });
    storage = {
      ledger: new PgLedgerRepository(schema.tables, newRowId),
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

  describe('PgLedgerRepository refuses what every storage refuses', () => {
    for (const testCase of ledgerRepositoryFailureConformance) {
      it.failing(testCase.name, () => testCase.run(storage));
    }
  });

  describe('the tables', () => {
    it.failing('are behind the tenancy rules, with no exemption', async () => {
      expect(findTenantSchemaViolations(tablesOf(schema.tables))).toEqual([]);
      const inDatabase = await withSystemTransaction(database, () =>
        findTenantCatalogViolations(requireSystemTransaction(), schema.name, {
          exempt: [],
        }),
      );
      expect(inDatabase).toEqual([]);
    });

    it.failing(
      'show a business its own books and no other’s, even to raw SQL',
      async () => {
        await openYear(SHOP);
        const { ledger } = service();
        await ledger.postEvent({ scope: SHOP, intent: testIntent() });
        await ledger.postEvent({
          scope: SHOP,
          intent: testIntent({
            eventId: id(0xe102),
            lines: [{ kind: 'line.unknown', amount: '1' }],
          }),
        });
        for (const other of [DEPOT, ELSEWHERE]) {
          for (const name of TABLES) {
            expect([
              name,
              await inBusiness(other, sql`select id from ${table(name)}`),
            ]).toEqual([name, []]);
          }
          expect(
            await inBusiness(
              other,
              sql`update ${table('periods')} set status = 'CLOSED' returning id`,
            ),
          ).toEqual([]);
          expect(
            await inBusiness(
              other,
              sql`delete from ${table('account_balances')} returning id`,
            ),
          ).toEqual([]);
        }
        expect(await count('journals')).toBe(1);
        expect(await count('account_balances')).toBe(2);
        expect(
          await asAdmin(`select distinct status from ${schema.name}.periods`),
        ).toEqual([{ status: 'OPEN' }]);
      },
    );

    it.failing('refuse a row written for another business', async () => {
      await openYear(SHOP);
      expect(
        await errorOf(() =>
          inBusiness(
            SHOP,
            rawJournal(SHOP, JOURNAL, { businessId: DEPOT.businessId }),
          ),
        ),
      ).toMatch(/row-level security/);
      expect(await count('journals')).toBe(0);
    });

    it.failing(
      'never let the app role change or remove a journal or a line',
      async () => {
        await openYear(SHOP);
        await rawBalanced(SHOP);
        for (const statement of [
          sql`update ${table('journals')} set posting_date = '2026-04-01'`,
          sql`update ${table('journal_lines')} set debit = 1 where debit > 0`,
          sql`delete from ${table('journal_lines')}`,
          sql`delete from ${table('journals')}`,
          sql`truncate ${table('journal_lines')}`,
        ]) {
          expect(await errorOf(() => inBusiness(SHOP, statement))).toMatch(
            /permission denied/,
          );
        }
        expect(await count('journals')).toBe(1);
        expect(
          await asAdmin(
            `select debit::text, credit::text from ${schema.name}.journal_lines order by line_no`,
          ),
        ).toEqual([
          { debit: '100.0000', credit: '0.0000' },
          { debit: '0.0000', credit: '100.0000' },
        ]);
      },
    );

    it.failing(
      'refuse, when the transaction commits, a journal whose debits and credits differ',
      async () => {
        await openYear(SHOP);
        expect(
          await errorOf(() =>
            inBusiness(
              SHOP,
              rawJournal(SHOP, JOURNAL),
              rawLine(SHOP, JOURNAL, 1, '100', '0'),
              rawLine(SHOP, JOURNAL, 2, '0', '99.99'),
            ),
          ),
        ).toContain('does not balance');
        expect(await count('journals')).toBe(0);
        expect(await count('journal_lines')).toBe(0);
      },
    );

    it.failing.each([
      ['no lines', []],
      ['one line', [['100', '0']]],
    ] as const)('refuse a journal with %s', async (_what, lines) => {
      await openYear(SHOP);
      expect(
        await errorOf(() =>
          inBusiness(
            SHOP,
            rawJournal(SHOP, JOURNAL),
            ...lines.map(([debit, credit], index) =>
              rawLine(SHOP, JOURNAL, index + 1, debit, credit),
            ),
          ),
        ),
      ).toContain('does not balance');
      expect(await count('journals')).toBe(0);
    });

    it.failing(
      'refuse a line added later that would unbalance a journal already posted',
      async () => {
        await openYear(SHOP);
        await rawBalanced(SHOP);
        expect(
          await errorOf(() =>
            inBusiness(SHOP, rawLine(SHOP, JOURNAL, 3, '5', '0')),
          ),
        ).toContain('does not balance');
        expect(await count('journal_lines')).toBe(2);
      },
    );

    it.failing.each([
      [
        'a debit and a credit on one line',
        ['100', '100', {}],
        'journal_lines_one_side',
      ],
      [
        'neither a debit nor a credit',
        ['0', '0', { amountTxn: '0' }],
        'journal_lines_one_side',
      ],
      [
        'a negative debit',
        ['-100', '0', { amountTxn: '-100' }],
        'journal_lines_one_side',
      ],
      [
        'a document amount against the line’s side',
        ['100', '0', { amountTxn: '-100' }],
        'journal_lines_txn_sign',
      ],
      [
        'a memo of 501 characters',
        ['100', '0', { memo: 'x'.repeat(501) }],
        'journal_lines_memo',
      ],
    ] as const)(
      'refuse a line with %s',
      async (_what, [debit, credit, overrides], constraint) => {
        await openYear(SHOP);
        expect(
          await errorOf(() =>
            inBusiness(
              SHOP,
              rawJournal(SHOP, JOURNAL),
              rawLine(SHOP, JOURNAL, 1, debit, credit, overrides),
              rawLine(SHOP, JOURNAL, 2, '0', '100'),
            ),
          ),
        ).toContain(constraint);
        expect(await count('journals')).toBe(0);
      },
    );

    it.failing.each([
      ['a type that does not exist', { journalType: 'MISC' }, 'journals_type'],
      [
        'a currency that is not a code',
        { currency: 'xts' },
        'journals_currency',
      ],
      ['a rate of zero', { exchangeRate: '0' }, 'journals_rate'],
      ['no event behind it', { eventId: '' }, 'journals_source'],
      [
        'a period the business does not have',
        { periodId: id(0xdead) },
        'journals_period_fk',
      ],
      [
        'a reversal of a journal the business does not have',
        { reversalOf: id(0xdead) },
        'journals_reversal_fk',
      ],
      [
        'itself as the journal it reverses',
        { reversalOf: JOURNAL },
        'journals_not_own_reversal',
      ],
    ])('refuse a journal with %s', async (_what, overrides, constraint) => {
      await openYear(SHOP);
      expect(
        await errorOf(() =>
          inBusiness(
            SHOP,
            rawJournal(SHOP, JOURNAL, overrides),
            rawLine(SHOP, JOURNAL, 1, '100', '0'),
            rawLine(SHOP, JOURNAL, 2, '0', '100'),
          ),
        ),
      ).toContain(constraint);
      expect(await count('journals')).toBe(0);
    });

    it.failing(
      'refuse a second journal for an event, a number used twice, and a second reversal',
      async () => {
        await openYear(SHOP);
        await rawBalanced(SHOP);
        const second = id(0xe002);
        const third = id(0xe003);
        const attempt = (
          journalId: string,
          overrides: Record<string, string>,
        ) =>
          errorOf(() =>
            inBusiness(
              SHOP,
              rawJournal(SHOP, journalId, overrides),
              rawLine(SHOP, journalId, 1, '100', '0'),
              rawLine(SHOP, journalId, 2, '0', '100'),
            ),
          );
        expect(await attempt(second, { eventId: 'raw-e001' })).toContain(
          'journals_business_event_uq',
        );
        expect(await attempt(second, { number: 'RAW-e001' })).toContain(
          'journals_business_number_uq',
        );
        expect(await attempt(second, { reversalOf: JOURNAL })).toBe(
          'nothing was thrown',
        );
        expect(await attempt(third, { reversalOf: JOURNAL })).toContain(
          'journals_business_reversal_uq',
        );
        // Another business may use the same event id and number.
        await openYear(DEPOT);
        const theirs = id(0xe011);
        await inBusiness(
          DEPOT,
          rawJournal(DEPOT, theirs, {
            eventId: 'raw-e001',
            number: 'RAW-e001',
            periodId: depotPeriodId(3),
          }),
          rawLine(DEPOT, theirs, 1, '100', '0'),
          rawLine(DEPOT, theirs, 2, '0', '100'),
        );
        expect(await count('journals')).toBe(3);
      },
    );

    it.failing(
      'refuse a period that is not one calendar month, or a status that does not exist',
      async () => {
        await openYear(SHOP);
        for (const [statement, constraint] of [
          [
            sql`update ${table('periods')} set status = 'LOCKED'`,
            'periods_status',
          ],
          [
            sql`update ${table('periods')} set end_date = end_date + 1 where index = 3`,
            'periods_span',
          ],
          [
            sql`update ${table('fiscal_years')} set end_date = end_date + 1`,
            'fiscal_years_span',
          ],
        ] as const) {
          expect(await errorOf(() => inBusiness(SHOP, statement))).toContain(
            constraint,
          );
        }
      },
    );

    it.failing(
      'refuse an exception marked resolved with no journal, and one with a journal left open',
      async () => {
        await openYear(SHOP);
        await rawBalanced(SHOP);
        const insert = (status: string, journalId: string | null) =>
          errorOf(() =>
            inBusiness(
              SHOP,
              sql`insert into ${table('posting_exceptions')}
                  (id, tenant_id, business_id, event_id, event_type, reason,
                   intent, status, journal_id, attempts)
                values (${newRowId()}, ${SHOP.tenantId}, ${SHOP.businessId},
                        'event-9', 'test.sale.issued', 'unbalanced', '{}',
                        ${status}, ${journalId}, 1)`,
            ),
          );
        expect(await insert('RESOLVED', null)).toContain(
          'posting_exceptions_resolved',
        );
        expect(await insert('OPEN', JOURNAL)).toContain(
          'posting_exceptions_resolved',
        );
        expect(await insert('DONE', null)).toContain(
          'posting_exceptions_status',
        );
        expect(await count('posting_exceptions')).toBe(0);
      },
    );
  });

  describe('a posting is whole or not made', () => {
    it.failing(
      'keeps no journal, no line, no balance and no number when the journal cannot be recorded',
      async () => {
        await openYear(SHOP);
        const { ledger, audit } = service();
        audit.record = async () => {
          throw new Error('the audit log is down');
        };
        const draft = testJournalDraft();
        await expect(
          ledger.postManualJournal({
            scope: SHOP,
            actor: owner,
            requestId: 'request-1',
            journal: {
              journalType: 'GENERAL',
              postingDate: draft.postingDate,
              currency: draft.currency,
              exchangeRate: draft.exchangeRate,
              lines: draft.lines,
            },
          }),
        ).rejects.toThrow('the audit log is down');
        for (const name of [
          'journals',
          'journal_lines',
          'account_balances',
          'journal_sequences',
        ]) {
          expect([name, await count(name)]).toEqual([name, 0]);
        }
      },
    );

    it.failing(
      'keeps an exception, and nothing of a journal, when an event cannot be posted',
      async () => {
        await openYear(SHOP);
        const { ledger } = service();
        const result = await ledger.postEvent({
          scope: SHOP,
          intent: testIntent({
            lines: [
              { kind: 'line.receivable', amount: '100.00' },
              { kind: 'line.revenue', amount: '90.00' },
            ],
          }),
        });
        expect(result).toMatchObject({
          outcome: 'exception',
          reason: 'unbalanced',
        });
        expect(await count('posting_exceptions')).toBe(1);
        for (const name of [
          'journals',
          'journal_lines',
          'account_balances',
          'journal_sequences',
        ]) {
          expect([name, await count(name)]).toEqual([name, 0]);
        }
      },
    );
  });

  describe('two requests at the same moment', () => {
    const outcomes = (results: PostEventResult[]): string[] =>
      results.map((result) => result.outcome).sort();

    it.failing(
      'post an event delivered five times at once exactly once',
      async () => {
        await openYear(SHOP);
        const { ledger } = service();
        const results = await Promise.all(
          Array.from({ length: 5 }, () =>
            ledger.postEvent({ scope: SHOP, intent: testIntent() }),
          ),
        );
        expect(outcomes(results)).toEqual([
          'duplicate',
          'duplicate',
          'duplicate',
          'duplicate',
          'posted',
        ]);
        const posted = results.find((result) => result.outcome === 'posted');
        expect(
          new Set(
            results.map((result) =>
              result.outcome === 'posted'
                ? result.journal.id
                : result.outcome === 'duplicate'
                  ? result.journalId
                  : 'exception',
            ),
          ),
        ).toEqual(
          new Set([posted?.outcome === 'posted' ? posted.journal.id : '']),
        );
        expect(await count('journals')).toBe(1);
        expect(
          await asAdmin(
            `select debit::text, credit::text from ${schema.name}.account_balances order by debit`,
          ),
        ).toEqual([
          { debit: '0.0000', credit: '100.0000' },
          { debit: '100.0000', credit: '0.0000' },
        ]);
        expect(
          await asAdmin(
            `select last_number from ${schema.name}.journal_sequences`,
          ),
        ).toEqual([{ last_number: 1 }]);
      },
    );

    it.failing(
      'keep one exception for an unpostable event delivered five times at once',
      async () => {
        await openYear(SHOP);
        const { ledger } = service();
        const results = await Promise.all(
          Array.from({ length: 5 }, () =>
            ledger.postEvent({
              scope: SHOP,
              intent: testIntent({
                lines: [{ kind: 'line.unknown', amount: '1' }],
              }),
            }),
          ),
        );
        expect(outcomes(results)).toEqual(Array(5).fill('exception'));
        expect(
          new Set(
            results.map((result) =>
              result.outcome === 'exception' ? result.exceptionId : '',
            ),
          ).size,
        ).toBe(1);
        expect(await count('posting_exceptions')).toBe(1);
      },
    );

    it.failing(
      'number twelve events posted at once one to twelve, with no gap and none twice',
      async () => {
        await openYear(SHOP);
        const { ledger } = service();
        const results = await Promise.all(
          Array.from({ length: 12 }, (_, index) =>
            ledger.postEvent({
              scope: SHOP,
              intent: testIntent({ eventId: id(0xe100 + index) }),
            }),
          ),
        );
        expect(
          results
            .map((result) =>
              result.outcome === 'posted'
                ? result.journal.number
                : 'not posted',
            )
            .sort(),
        ).toEqual(
          Array.from(
            { length: 12 },
            (_, index) => `SALES-${String(index + 1).padStart(6, '0')}`,
          ),
        );
        // And the balances are the sum of all twelve.
        expect(
          await asAdmin(
            `select debit::text, credit::text from ${schema.name}.account_balances order by debit`,
          ),
        ).toEqual([
          { debit: '0.0000', credit: '1200.0000' },
          { debit: '1200.0000', credit: '0.0000' },
        ]);
        expect((await ledger.verifyBalances({ scope: SHOP })).matches).toBe(
          true,
        );
      },
    );

    it.failing(
      'reverse a journal once when two requests to reverse it arrive together',
      async () => {
        await openYear(SHOP);
        const { ledger } = service();
        const sale = await ledger.postEvent({
          scope: SHOP,
          intent: testIntent(),
        });
        if (sale.outcome !== 'posted') throw new Error('not posted');
        const reverse = (requestId: string) =>
          errorOf(() =>
            ledger.reverseJournal({
              scope: SHOP,
              actor: owner,
              journalId: sale.journal.id,
              postingDate: '2026-03-31',
              requestId,
            }),
          );
        expect(
          (
            await Promise.all([
              reverse('reversal-1'),
              reverse('reversal-2'),
              reverse('reversal-3'),
            ])
          ).sort(),
        ).toEqual([
          LEDGER_ERRORS.ALREADY_REVERSED,
          LEDGER_ERRORS.ALREADY_REVERSED,
          'nothing was thrown',
        ]);
        expect(await count('journals')).toBe(2);
        expect((await ledger.verifyBalances({ scope: SHOP })).matches).toBe(
          true,
        );
      },
    );

    it.failing(
      'open a fiscal year once when two requests to open it arrive together',
      async () => {
        const { ledger } = service();
        const open = () =>
          errorOf(() =>
            ledger.openFiscalYear({
              scope: SHOP,
              actor: owner,
              startDate: '2026-01-01',
            }),
          );
        expect((await Promise.all([open(), open(), open()])).sort()).toEqual([
          LEDGER_ERRORS.FISCAL_YEAR_INVALID,
          LEDGER_ERRORS.FISCAL_YEAR_INVALID,
          'nothing was thrown',
        ]);
        expect(await count('fiscal_years')).toBe(1);
        expect(await count('periods')).toBe(12);
      },
    );

    it.failing(
      'leave no journal in a period that was closed while events dated in it were being posted',
      async () => {
        const { ledger } = service();
        const { periods } = await ledger.openFiscalYear({
          scope: SHOP,
          actor: owner,
          startDate: '2026-01-01',
        });
        const close = async () => {
          for (const month of [1, 2, 3]) {
            await ledger.changePeriodStatus({
              scope: SHOP,
              actor: owner,
              periodId: (periods[month - 1] as Period).id,
              to: 'CLOSED',
            });
          }
        };
        const [, ...results] = await Promise.all([
          close(),
          ...Array.from({ length: 10 }, (_, index) =>
            ledger.postEvent({
              scope: SHOP,
              intent: testIntent({ eventId: id(0xe100 + index) }),
            }),
          ),
        ]);
        // Each event was either posted before March closed, or refused after.
        for (const result of results) {
          expect(['posted', 'exception']).toContain(result.outcome);
          if (result.outcome === 'exception') {
            expect(result.reason).toBe('period_closed');
          }
        }
        // Whatever the order: once March is closed, an event dated in it is
        // refused, and the balances agree with what was posted.
        expect(
          await ledger.postEvent({
            scope: SHOP,
            intent: testIntent({ eventId: id(0xe1ff) }),
          }),
        ).toMatchObject({ outcome: 'exception', reason: 'period_closed' });
        expect(await count('journals')).toBe(
          results.filter((result) => result.outcome === 'posted').length,
        );
        expect((await ledger.verifyBalances({ scope: SHOP })).matches).toBe(
          true,
        );
      },
    );

    it.failing(
      'make a period’s closing wait for a posting that is under way',
      async () => {
        const { ledger } = service();
        const { periods } = await ledger.openFiscalYear({
          scope: SHOP,
          actor: owner,
          startDate: '2026-01-01',
        });
        let release = (): void => undefined;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        let lockTaken = (): void => undefined;
        const taken = new Promise<void>((resolve) => {
          lockTaken = resolve;
        });
        // A posting that has read the calendar and not finished yet.
        const posting = storage.unitOfWork.tenant(SHOP, async () => {
          await storage.ledger.lockCalendar('read');
          lockTaken();
          await held;
          await storage.ledger.insertJournal(
            testJournalEntry({
              periodId: (periods[0] as Period).id,
              postingDate: '2026-01-15',
              documentDate: '2026-01-15',
            }),
          );
        });
        await taken;
        const closing = ledger
          .changePeriodStatus({
            scope: SHOP,
            actor: owner,
            periodId: (periods[0] as Period).id,
            to: 'CLOSED',
          })
          .then(() => 'closed');
        const early = await Promise.race([
          closing,
          new Promise<string>((resolve) => {
            setTimeout(() => resolve('waiting'), 400);
          }),
        ]);
        expect(early).toBe('waiting');
        release();
        await posting;
        expect(await closing).toBe('closed');
        // The journal went in before the period closed, not after.
        expect(await count('journals')).toBe(1);
      },
    );

    it.failing('do not make one business wait for another', async () => {
      await openYear(SHOP);
      await openYear(DEPOT);
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let lockTaken = (): void => undefined;
      const taken = new Promise<void>((resolve) => {
        lockTaken = resolve;
      });
      const shop = storage.unitOfWork.tenant(SHOP, async () => {
        await storage.ledger.lockCalendar('write');
        await storage.ledger.lockEvent(testIntent().eventId);
        lockTaken();
        await held;
      });
      await taken;
      const { ledger } = service();
      expect(
        await ledger.postEvent({ scope: DEPOT, intent: testIntent() }),
      ).toMatchObject({ outcome: 'posted' });
      release();
      await shop;
    });
  });
});
