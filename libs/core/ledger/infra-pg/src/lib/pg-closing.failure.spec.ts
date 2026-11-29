import {
  createChartOfAccounts,
  createFakeBusinessGate,
  createFixedChartProfiles,
  createRecordingAccountsAudit,
} from '@hk/core/accounts/application';
import {
  ACCOUNT_ERRORS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
  type Account,
} from '@hk/core/accounts/domain';
import {
  PgAccountRepository,
  accountsTables,
  createPgAccountsUnitOfWork,
  type AccountsTables,
} from '@hk/core/accounts/infra-pg';
import {
  createAccountLedger,
  createFakeLedgerGate,
  createLedger,
  createTestLedgerProfiles,
  ledgerTotalsFailureConformance,
  type Actor,
  type BusinessScope,
  type LedgerStorageSubject,
} from '@hk/core/ledger/application';
import {
  LEDGER_ERRORS,
  TEST_FOREIGN_CURRENCY,
  TEST_REVALUATION_CLASSES,
  testIntent,
  type Period,
} from '@hk/core/ledger/domain';
import { createDatabase, type Database } from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import {
  createUuidV7Generator,
  isDomainError,
  localizedText,
} from '@hk/platform/universal';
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
 * The chart of accounts and the ledger together, on PostgreSQL, in one
 * schema as on the server: the chart's use cases ask the real ledger, and
 * a takeover's journal is posted in the chart's own transaction.
 *
 * Every name, amount, rate and id here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const NAME = localizedText('Wholesale customers', 'Clients grossistes');

const TABLES = [
  'accounts',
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

describeWithPostgres('the chart and the ledger together on PostgreSQL', () => {
  let schema: TestSchema<LedgerTables & AccountsTables>;
  let database: Database;
  let storage: LedgerStorageSubject;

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

  const asAdmin = async <Row extends Record<string, unknown>>(
    query: string,
  ): Promise<Row[]> => (await schema.admin.query(query)).rows as Row[];

  const count = async (name: string): Promise<number> =>
    (
      await asAdmin<{ n: number }>(
        `select count(*)::int as n from ${schema.name}.${name}`,
      )
    )[0]?.n ?? -1;

  /**
   * The server in small: the chart's use cases with the real ledger behind
   * them, and the ledger's use cases reading the real chart.
   */
  const server = () => {
    const newId = createUuidV7Generator();
    const accounts = new PgAccountRepository(schema.tables);
    const readChart = { chart: () => accounts.list() };
    const profiles = createTestLedgerProfiles();
    profiles.set({ revaluation: TEST_REVALUATION_CLASSES });
    const audit = createRecordingAccountsAudit();
    let today = '2026-03-20';
    const chart = createChartOfAccounts({
      accounts,
      unitOfWork: createPgAccountsUnitOfWork(database),
      ledger: createAccountLedger({
        ledger: storage.ledger,
        chart: readChart,
        profiles,
        newId,
        today: () => today,
      }),
      profiles: createFixedChartProfiles(),
      gate: createFakeBusinessGate({
        openBranchIds: [TEST_BRANCH_1, TEST_BRANCH_2],
      }),
      audit,
      newId,
    });
    const ledger = createLedger({
      ...storage,
      chart: readChart,
      profiles,
      gate: createFakeLedgerGate(),
      newId,
    });
    return {
      chart,
      ledger,
      profiles,
      audit,
      setToday: (date: string) => {
        today = date;
      },
    };
  };

  /** A shop with the template's chart, 2026 open, and a sale of 100 on credit. */
  const trading = async () => {
    const made = server();
    const on = { scope: SHOP, actor: owner };
    const accounts = await made.chart.createChartFromTemplate(on);
    const { periods } = await made.ledger.openFiscalYear({
      ...on,
      startDate: '2026-01-01',
    });
    const sale = await made.ledger.postEvent({
      scope: SHOP,
      intent: testIntent(),
    });
    if (sale.outcome !== 'posted') throw new Error('the sale was not posted');
    const byCode = (code: string) =>
      accounts.find((account) => account.code === code) as Account;
    made.audit.events.length = 0;
    return {
      ...made,
      on,
      periods,
      receivables: byCode('12'),
      sales: byCode('4'),
    };
  };

  const chartNow = (made: Awaited<ReturnType<typeof trading>>) =>
    made.chart.listAccounts({ ...made.on, includeArchived: true });

  const heir = (code = '121') => ({
    code,
    name: NAME,
    takesOverParent: true,
  });

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'closingfail',
      define: (pgSchema) => ({
        ...ledgerTables(pgSchema),
        ...accountsTables(pgSchema),
      }),
    });
    for (const statement of ledgerIntegrityStatements({
      schema: schema.name,
      appRole: `${schema.name}_app`,
    })) {
      await schema.admin.query(statement);
    }
    database = createDatabase({
      url: schema.appUrl,
      name: 'closing-failure-spec',
      maxConnections: 16,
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

  describe('PgLedgerRepository keeps totals apart as every storage does', () => {
    for (const testCase of ledgerTotalsFailureConformance) {
      it.failing(testCase.name, () => testCase.run(storage));
    }
  });

  describe('the chart asks the real ledger', () => {
    it.failing(
      'refuses a first sub-account that does not take over an account the ledger has postings on',
      async () => {
        const made = await trading();
        const before = await chartNow(made);
        expect(
          await errorOf(() =>
            made.chart.addAccount({
              ...made.on,
              account: {
                code: '121',
                name: NAME,
                parentId: made.receivables.id,
              },
            }),
          ),
        ).toBe(ACCOUNT_ERRORS.PARENT_NEEDS_HEIR);
        // Sales has postings too, and holds a role.
        expect(
          await errorOf(() =>
            made.chart.addAccount({
              ...made.on,
              account: { code: '41', name: NAME, parentId: made.sales.id },
            }),
          ),
        ).toBe(ACCOUNT_ERRORS.PARENT_NEEDS_HEIR);
        expect(await chartNow(made)).toEqual(before);
        expect(await count('journals')).toBe(1);
      },
    );

    it.failing(
      'never deletes an account the ledger has postings on, and does not archive one that holds a balance',
      async () => {
        const made = await trading();
        // Free the account of its role, so only the ledger stands in the way.
        const spare = await made.chart.addAccount({
          ...made.on,
          account: {
            code: '13',
            name: NAME,
            parentId: made.receivables.parentId,
          },
        });
        await made.chart.assignRole({
          ...made.on,
          role: 'ar.trade',
          accountId: spare.account.id,
        });
        const on = { ...made.on, accountId: made.receivables.id };
        expect(await errorOf(() => made.chart.deleteAccount(on))).toBe(
          ACCOUNT_ERRORS.HAS_POSTINGS,
        );
        expect(await errorOf(() => made.chart.archiveAccount(on))).toBe(
          ACCOUNT_ERRORS.BALANCE_NOT_ZERO,
        );
        expect(
          (await chartNow(made)).find(
            (account) => account.id === made.receivables.id,
          ),
        ).toMatchObject({ status: 'ACTIVE' });
      },
    );

    it.failing(
      'still refuses to delete an account whose postings were reversed, though it may now be archived',
      async () => {
        const made = await trading();
        const spare = await made.chart.addAccount({
          ...made.on,
          account: {
            code: '13',
            name: NAME,
            parentId: made.receivables.parentId,
          },
        });
        await made.chart.assignRole({
          ...made.on,
          role: 'ar.trade',
          accountId: spare.account.id,
        });
        const [journal] = await asAdmin<{ id: string }>(
          `select id from ${schema.name}.journals`,
        );
        await made.ledger.reverseJournal({
          ...made.on,
          journalId: journal?.id ?? '',
          postingDate: '2026-03-31',
          requestId: 'reversal-1',
        });
        const on = { ...made.on, accountId: made.receivables.id };
        expect(await errorOf(() => made.chart.deleteAccount(on))).toBe(
          ACCOUNT_ERRORS.HAS_POSTINGS,
        );
        expect((await made.chart.archiveAccount(on)).status).toBe('ARCHIVED');
      },
    );
  });

  describe('a takeover', () => {
    it.failing(
      'moves the balance in the same transaction as the chart’s change',
      async () => {
        const made = await trading();
        const { account, takeover } = await made.chart.addAccount({
          ...made.on,
          account: { ...heir(), parentId: made.receivables.id },
        });
        expect(takeover).toMatchObject({
          role: 'ar.trade',
          reclassBalance: true,
        });
        expect(
          await asAdmin(
            `select account_id, sum(debit - credit)::text as net
             from ${schema.name}.account_balances
            where account_id in ('${made.receivables.id}', '${account.id}')
            group by account_id order by net`,
          ),
        ).toEqual([
          { account_id: made.receivables.id, net: '0.0000' },
          { account_id: account.id, net: '100.0000' },
        ]);
        expect(
          await asAdmin(
            `select number, source_document_type, posting_date::text
             from ${schema.name}.journals where journal_type = 'GENERAL'`,
          ),
        ).toEqual([
          {
            number: 'GENERAL-000001',
            source_document_type: 'account.reclass',
            posting_date: '2026-03-20',
          },
        ]);
        expect(
          (await made.ledger.verifyBalances({ scope: SHOP })).matches,
        ).toBe(true);
        // The next sale finds the role on the sub-account and posts there.
        expect(
          await made.ledger.postEvent({
            scope: SHOP,
            intent: testIntent({ eventId: id(0xe102) }),
          }),
        ).toMatchObject({ outcome: 'posted' });
      },
    );

    it.failing.each([
      ['closed', 'CLOSED', LEDGER_ERRORS.PERIOD_CLOSED],
      ['being closed', 'SOFT_CLOSED', LEDGER_ERRORS.PERIOD_SOFT_CLOSED],
    ])(
      'is refused whole when today’s period is %s: no sub-account, no journal, the parent as it was',
      async (_what, to, code) => {
        const made = await trading();
        for (const month of [1, 2, 3]) {
          await made.ledger.changePeriodStatus({
            ...made.on,
            periodId: (made.periods[month - 1] as Period).id,
            to: month === 3 ? to : 'CLOSED',
          });
        }
        const before = await chartNow(made);
        expect(
          await errorOf(() =>
            made.chart.addAccount({
              ...made.on,
              account: { ...heir(), parentId: made.receivables.id },
            }),
          ),
        ).toBe(code);
        expect(await chartNow(made)).toEqual(before);
        expect(await count('journals')).toBe(1);
        expect(
          await asAdmin(
            `select journal_type from ${schema.name}.journal_sequences`,
          ),
        ).toEqual([{ journal_type: 'SALES' }]);
        expect(made.audit.events).toEqual([]);
      },
    );

    it.failing(
      'is refused whole when the business’s lock date covers today',
      async () => {
        const made = await trading();
        made.profiles.set({ lockDate: '2026-03-20' });
        const before = await chartNow(made);
        expect(
          await errorOf(() =>
            made.chart.addAccount({
              ...made.on,
              account: { ...heir(), parentId: made.receivables.id },
            }),
          ),
        ).toBe(LEDGER_ERRORS.DATE_LOCKED);
        expect(await chartNow(made)).toEqual(before);
        expect(await count('journals')).toBe(1);
      },
    );

    it.failing(
      'leaves no journal behind when the chart’s change cannot be recorded',
      async () => {
        const made = await trading();
        const before = await chartNow(made);
        made.audit.record = async () => {
          throw new Error('the audit log is down');
        };
        await expect(
          made.chart.addAccount({
            ...made.on,
            account: { ...heir(), parentId: made.receivables.id },
          }),
        ).rejects.toThrow('the audit log is down');
        made.audit.record = async () => undefined;
        // The reclass journal had been posted when the record failed: the
        // transaction took it back with the sub-account.
        expect(await chartNow(made)).toEqual(before);
        expect(await count('journals')).toBe(1);
        expect(
          (await made.ledger.verifyBalances({ scope: SHOP })).matches,
        ).toBe(true);
      },
    );

    it.failing(
      'happens once when three requests to take over the same account arrive together',
      async () => {
        const made = await trading();
        const attempt = (code: string) =>
          errorOf(() =>
            made.chart.addAccount({
              ...made.on,
              account: { ...heir(code), parentId: made.receivables.id },
            }),
          );
        expect(
          (
            await Promise.all([attempt('121'), attempt('122'), attempt('123')])
          ).sort(),
        ).toEqual([
          ACCOUNT_ERRORS.HEIR_NOT_NEEDED,
          ACCOUNT_ERRORS.HEIR_NOT_NEEDED,
          'nothing was thrown',
        ]);
        expect(
          await asAdmin(
            `select count(*)::int as n from ${schema.name}.journals where journal_type = 'GENERAL'`,
          ),
        ).toEqual([{ n: 1 }]);
        expect(
          await asAdmin(
            `select count(*)::int as n from ${schema.name}.accounts where system_role = 'ar.trade'`,
          ),
        ).toEqual([{ n: 1 }]);
        expect(
          (await made.ledger.verifyBalances({ scope: SHOP })).matches,
        ).toBe(true);
      },
    );
  });

  describe('revaluing foreign money', () => {
    it.failing(
      'posts once when two requests to revalue arrive together',
      async () => {
        const made = await trading();
        // 10 in foreign money owed by customers, booked at 650.
        await made.ledger.postEvent({
          scope: SHOP,
          intent: testIntent({
            eventId: id(0xe103),
            currency: TEST_FOREIGN_CURRENCY,
            exchangeRate: '650',
            lines: [
              { kind: 'line.receivable', amount: '10' },
              { kind: 'line.revenue', amount: '10' },
            ],
          }),
        });
        // The template has no accounts for exchange differences: add them.
        const sales = made.sales;
        for (const [code, role] of [
          ['71', 'fx.gain.trade'],
          ['72', 'fx.loss.trade'],
        ] as const) {
          const added = await made.chart.addAccount({
            ...made.on,
            account: {
              code,
              name: NAME,
              parentId: null,
              type: role === 'fx.gain.trade' ? sales.type : 'EXPENSE',
              subtype: 'GENERAL',
            },
          });
          await made.chart.assignRole({
            ...made.on,
            role,
            accountId: added.account.id,
          });
        }
        const revalue = (requestId: string) =>
          made.ledger.revalue({
            ...made.on,
            asOf: '2026-03-31',
            rates: { [TEST_FOREIGN_CURRENCY]: '660' },
            requestId,
          });
        const results = await Promise.all([
          revalue('reval-a'),
          revalue('reval-b'),
          revalue('reval-a'),
        ]);
        // One of them posted the journal; the others found nothing left to do
        // or were given that journal back.
        expect(
          new Set(
            results.flatMap((result) =>
              result.journals.map((journal) => journal.id),
            ),
          ).size,
        ).toBe(1);
        expect(
          await asAdmin(
            `select count(*)::int as n from ${schema.name}.journals where journal_type = 'FX'`,
          ),
        ).toEqual([{ n: 1 }]);
        expect(
          await asAdmin(
            `select sum(debit - credit)::text as net
             from ${schema.name}.account_balances
            where account_id = '${made.receivables.id}'
              and currency = '${TEST_FOREIGN_CURRENCY}'`,
          ),
        ).toEqual([{ net: '6600.0000' }]);
        expect(
          (await made.ledger.verifyBalances({ scope: SHOP })).matches,
        ).toBe(true);
      },
    );
  });
});
