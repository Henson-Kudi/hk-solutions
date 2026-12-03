import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  testAccount,
  type Account,
} from '@hk/core/accounts/domain';
import {
  createFakeLedgerGate,
  createLedger,
  createOpeningBalances,
  createTestChartReader,
  createTestLedgerProfiles,
  type Actor,
  type BusinessScope,
  type LedgerStorageSubject,
  type PostOpeningBalancesInput,
} from '@hk/core/ledger/application';
import {
  LEDGER_ERRORS,
  TEST_CONTACT_IDS,
  createTestLedgerChart,
  type OpeningBalanceLine,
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
 * ⚑ A business's opening balances on PostgreSQL (ADR 0035, ADR 0058).
 * Written before the code, and merged marked `it.failing`: the
 * implementation PR turns each test into `it` and changes nothing else
 * here.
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
const CAPITAL = id(0x32);

const TABLES = [
  'fiscal_years',
  'periods',
  'journals',
  'journal_lines',
  'posting_exceptions',
  'account_balances',
  'journal_sequences',
];

const chart = (): Account[] => [
  ...createTestLedgerChart(),
  testAccount({
    id: CAPITAL,
    code: '32',
    name: localizedText('Owner’s capital', 'Compte de l’exploitant'),
    type: 'EQUITY',
    parentId: IDS.equity,
  }),
];

const line = (
  accountId: string,
  side: 'debit' | 'credit',
  amount: string,
  contactId?: string,
): OpeningBalanceLine => ({
  accountId,
  debit: side === 'debit' ? amount : '0',
  credit: side === 'credit' ? amount : '0',
  branchId: TEST_BRANCH_1,
  ...(contactId === undefined ? {} : { contactId }),
});

/** 500 in the bank, 200 owed by a customer; 700 of capital. */
const FIRST: OpeningBalanceLine[] = [
  line(IDS.bank, 'debit', '500.00'),
  line(IDS.receivables, 'debit', '200.00', TEST_CONTACT_IDS.customer),
  line(CAPITAL, 'credit', '700.00'),
];

/** The corrected figures: 650 in the bank. */
const CORRECTED: OpeningBalanceLine[] = [
  line(IDS.bank, 'debit', '650.00'),
  line(IDS.receivables, 'debit', '200.00', TEST_CONTACT_IDS.customer),
  line(CAPITAL, 'credit', '850.00'),
];

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('opening balances, on PostgreSQL', () => {
  let schema: TestSchema<LedgerTables>;
  let database: Database;
  let storage: LedgerStorageSubject;

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'opening',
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
      name: 'opening-spec',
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

  /** Both businesses' books, with 2026 open. */
  const books = async () => {
    const parts = {
      ...storage,
      chart: createTestChartReader(chart()),
      profiles: createTestLedgerProfiles(),
      gate: createFakeLedgerGate(),
      newId: createUuidV7Generator(),
    };
    const ledger = createLedger(parts);
    const opening = createOpeningBalances(parts);
    for (const scope of [SHOP, DEPOT]) {
      await ledger.openFiscalYear({
        scope,
        actor: owner,
        startDate: '2026-01-01',
      });
    }
    const post = (overrides: Partial<PostOpeningBalancesInput> = {}) =>
      opening.postOpeningBalances({
        scope: SHOP,
        actor: owner,
        asOf: '2026-03-10',
        lines: FIRST,
        difference: null,
        replaces: null,
        ...overrides,
      });
    return { ledger, opening, post };
  };

  /** The journals stored for a business: type and date, oldest first. */
  const journals = async (scope: BusinessScope = SHOP): Promise<string[]> =>
    (
      await schema.admin.query(
        `select journal_type, posting_date, number
           from ${schema.name}.journals
          where business_id = $1 order by number`,
        [scope.businessId],
      )
    ).rows.map((row) => `${row.journal_type} ${row.number}`);

  /** What the bank account holds, from the stored lines. */
  const inTheBank = async (scope: BusinessScope = SHOP): Promise<string> =>
    (
      await schema.admin.query(
        `select coalesce(sum(debit - credit), 0)::numeric(20, 2)::text as held
           from ${schema.name}.journal_lines
          where business_id = $1 and account_id = $2`,
        [scope.businessId, IDS.bank],
      )
    ).rows[0].held;

  const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
    try {
      await action();
    } catch (error) {
      if (!isDomainError(error)) return `not a domain error: ${error}`;
      const reason = error.details?.['reason'];
      return reason === undefined ? error.code : `${error.code} ${reason}`;
    }
    return 'nothing was thrown';
  };

  it.failing(
    'stores one OPENING journal, and the balances agree with its lines',
    async () => {
      const { ledger, opening, post } = await books();
      const posted = await post();
      expect(posted).toMatchObject({ replacements: 0, replayed: false });
      expect(await journals()).toHaveLength(1);
      expect(await inTheBank()).toBe('500.00');
      expect(await ledger.verifyBalances({ scope: SHOP })).toMatchObject({
        matches: true,
      });
      // Read back from the database, and only by its own business.
      expect(
        (await opening.getOpeningBalances({ scope: SHOP, actor: owner }))
          ?.journal.id,
      ).toBe(posted.journal.id);
      expect(
        await opening.getOpeningBalances({ scope: DEPOT, actor: owner }),
      ).toBe(null);
      expect(await journals(DEPOT)).toEqual([]);
    },
  );

  it.failing(
    'replaces in one transaction: the undoing and the new opening, or neither',
    async () => {
      const { ledger, post } = await books();
      const first = await post();

      // The new opening is refused after the old one was undone: all of it is rolled back.
      expect(
        await errorOf(() =>
          post({ lines: CORRECTED.slice(0, 2), replaces: first.journal.id }),
        ),
      ).toBe(`${LEDGER_ERRORS.OPENING_INVALID} unbalanced`);
      expect(await journals()).toHaveLength(1);
      expect(await inTheBank()).toBe('500.00');

      const second = await post({
        lines: CORRECTED,
        replaces: first.journal.id,
      });
      expect(second).toMatchObject({ replacements: 1, mayReplace: false });
      expect(await journals()).toHaveLength(3);
      expect(await inTheBank()).toBe('650.00');
      expect(await ledger.verifyBalances({ scope: SHOP })).toMatchObject({
        matches: true,
      });

      expect(
        await errorOf(() =>
          post({ lines: FIRST, replaces: second.journal.id }),
        ),
      ).toBe(LEDGER_ERRORS.OPENING_NOT_REPLACEABLE);
      expect(await journals()).toHaveLength(3);
    },
  );

  it.failing(
    'posts one opening when the same request arrives twice at once',
    async () => {
      const { post } = await books();
      const answers = await Promise.all([post(), post()]);
      expect(answers.map((answer) => answer.replayed).sort()).toEqual([
        false,
        true,
      ]);
      expect(answers[0]?.journal.id).toBe(answers[1]?.journal.id);
      expect(await journals()).toHaveLength(1);
      expect(await inTheBank()).toBe('500.00');
    },
  );

  it.failing(
    'refuses an opening dated after what the books already hold',
    async () => {
      const { ledger, post } = await books();
      const bank = IDS.bank;
      await ledger.postManualJournal({
        scope: SHOP,
        actor: owner,
        requestId: 'deposit-1',
        journal: {
          journalType: 'GENERAL',
          postingDate: '2026-03-05',
          currency: 'XTS',
          exchangeRate: '1',
          lines: [
            {
              accountId: bank,
              debit: '40.00',
              credit: '0',
              amountTxn: '40.00',
              branchId: TEST_BRANCH_1,
            },
            {
              accountId: CAPITAL,
              debit: '0',
              credit: '40.00',
              amountTxn: '-40.00',
              branchId: TEST_BRANCH_1,
            },
          ],
        },
      });
      expect(await errorOf(() => post())).toBe(
        `${LEDGER_ERRORS.OPENING_INVALID} held_before`,
      );
      expect(await journals()).toHaveLength(1);
      // Dated the day the business started recording, it goes through.
      expect((await post({ asOf: '2026-03-05' })).replayed).toBe(false);
    },
  );
});
