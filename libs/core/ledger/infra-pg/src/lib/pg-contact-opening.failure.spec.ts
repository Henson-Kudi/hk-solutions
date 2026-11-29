import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
  testAccount,
} from '@hk/core/accounts/domain';
import {
  createContactLedger,
  createFakeLedgerGate,
  createLedger,
  createTestChartReader,
  createTestLedgerProfiles,
  type Actor,
  type BusinessScope,
  type ContactOpeningRequest,
  type LedgerStorageSubject,
} from '@hk/core/ledger/application';
import {
  LEDGER_ERRORS,
  TEST_CONTACT_IDS,
  createTestFxChart,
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
 * FAILURE-PATH TESTS FOR A CONTACT'S OPENING BALANCE on PostgreSQL (ADR
 * 0035). They were written, reviewed and merged before the implementation,
 * marked `it.failing`. When the implementation lands, `it.failing` becomes
 * `it` and nothing else in a test changes.
 *
 * Every name, amount and id here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const CAPITAL = id(0x32);
const CUSTOMER = TEST_CONTACT_IDS.customer;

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

describeWithPostgres('a contact’s opening balance on PostgreSQL', () => {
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

  /** The books of the shop, with an owner's capital account. */
  const books = async () => {
    const chart = createTestChartReader([
      ...createTestFxChart(),
      testAccount({
        id: CAPITAL,
        code: '32',
        name: localizedText('Owner’s capital', 'Compte de l’exploitant'),
        type: 'EQUITY',
        parentId: ACCOUNTS.equity,
      }),
    ]);
    const profiles = createTestLedgerProfiles();
    const newId = createUuidV7Generator();
    const ledger = createLedger({
      ...storage,
      chart,
      profiles,
      gate: createFakeLedgerGate(),
      newId,
    });
    await ledger.openFiscalYear({
      scope: SHOP,
      actor: owner,
      startDate: '2026-01-01',
    });
    const forContacts = createContactLedger({
      ledger: storage.ledger,
      chart,
      profiles,
      newId,
      today: () => '2026-03-20',
    });
    const post = (overrides: Partial<ContactOpeningRequest> = {}) =>
      storage.unitOfWork.tenant(SHOP, () =>
        forContacts.postOpeningBalance({
          contactId: CUSTOMER,
          kind: 'customer',
          collectiveAccountId: null,
          amount: '150.00',
          side: 'owed_to_us',
          offsetAccountId: CAPITAL,
          branchId: TEST_BRANCH_1,
          ...overrides,
        }),
      );
    return { ledger, post };
  };

  it.failing('posts it, and the balances agree with the lines', async () => {
    const { ledger, post } = await books();
    expect(await post()).toMatchObject({
      journalNumber: 'OPENING-000001',
      replayed: false,
    });
    expect(await post()).toMatchObject({ replayed: true });
    const shares = await storage.unitOfWork.tenant(SHOP, () =>
      storage.ledger.sumBalances({
        accountId: ACCOUNTS.receivables,
        byContact: true,
      }),
    );
    expect(shares.map((total) => [total.contactId, total.debit])).toEqual([
      [CUSTOMER, '150'],
    ]);
    expect(await ledger.verifyBalances({ scope: SHOP })).toEqual({
      matches: true,
      differences: [],
    });
  });

  it.failing(
    'posts one of two different opening balances asked for at once, and refuses the other',
    async () => {
      const { post } = await books();
      const outcomes = await Promise.allSettled([
        post({ amount: '150.00' }),
        post({ amount: '200.00' }),
      ]);
      expect(
        outcomes
          .map((outcome) =>
            outcome.status === 'fulfilled'
              ? 'posted'
              : isDomainError(outcome.reason)
                ? outcome.reason.code
                : 'not a domain error',
          )
          .sort(),
      ).toEqual([LEDGER_ERRORS.OPENING_EXISTS, 'posted'].sort());
      const lines = await storage.unitOfWork.tenant(SHOP, () =>
        storage.ledger.listLines({ from: '2026-01-01', to: '2026-12-31' }),
      );
      expect(lines).toHaveLength(2);
    },
  );
});
