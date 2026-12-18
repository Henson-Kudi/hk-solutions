import {
  CONTACTS_PARITY_TRANSCRIPT,
  contactRepositoryConformance,
  contactRepositoryFailureConformance,
  runContactsParityScenario,
  type BusinessScope,
  type ContactsStorageSubject,
} from '@hk/core/contacts/application';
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
import { PgContactRepository, createPgContactsUnitOfWork } from './pg-contacts';
import { contactsTables, type ContactsTables } from './schema';

/**
 * Contacts on PostgreSQL. Every name, number and id here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };

const TABLES = [
  'contact_accounts',
  'contacts',
  'contact_account_sequences',
  'contact_account_prefixes',
];

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('contacts on PostgreSQL', () => {
  let schema: TestSchema<ContactsTables>;
  let database: Database;
  let storage: ContactsStorageSubject;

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

  const insertContact = (
    scope: BusinessScope,
    contactId: string,
    overrides: Partial<Record<string, string>> = {},
  ) => {
    const row = {
      businessId: scope.businessId,
      kind: 'person',
      name: 'Ada',
      nameKey: 'ada',
      roles: '{customer}',
      status: 'ACTIVE',
      country: 'US',
      ...overrides,
    };
    return sql`insert into ${table('contacts')}
        (id, tenant_id, business_id, kind, name, name_key, roles, phones,
         phone_numbers, emails, tax_ids, tax_id_keys, status, field_times,
         country)
      values (${contactId}, ${scope.tenantId}, ${row.businessId}, ${row.kind},
              ${row.name}, ${row.nameKey}, ${row.roles}::text[], '[]', '{}',
              '{}', '[]', '{}', ${row.status}, '{}', ${row.country})`;
  };

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'contacts',
      define: (pgSchema) => contactsTables(pgSchema),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'contacts-spec',
      maxConnections: 8,
    });
    storage = {
      contacts: new PgContactRepository(schema.tables, createUuidV7Generator()),
      unitOfWork: createPgContactsUnitOfWork(database),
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

  describe('PgContactRepository conformance', () => {
    for (const testCase of [
      ...contactRepositoryConformance,
      ...contactRepositoryFailureConformance,
    ]) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  it('runs the offline use cases to the same result as every other storage', async () => {
    expect(await runContactsParityScenario(storage)).toEqual(
      CONTACTS_PARITY_TRANSCRIPT,
    );
  });

  it('reads a contact saved before its address had parts (migration 0013)', async () => {
    // Saved then, it kept the times of its address and its city apart, and
    // none for its country and attention line, which came later.
    const made = '2026-03-01T09:00:00.000Z';
    const cityChanged = '2026-03-02T09:00:00.000Z';
    const times = Object.fromEntries(
      [
        'kind',
        'name',
        'roles',
        'phones',
        'emails',
        'address',
        'taxIds',
        'notes',
        'kyc',
      ].map((field) => [field, made]),
    );
    await inBusiness(
      SHOP,
      insertContact(SHOP, id(0xc1)),
      sql`update ${table('contacts')}
          set address = 'Street 1', city = 'Example Town',
              field_times = ${JSON.stringify({ ...times, city: cityChanged })}::jsonb`,
    );
    const read = await storage.unitOfWork.tenant(SHOP, () =>
      storage.contacts.findById(id(0xc1)),
    );
    expect(read).toMatchObject({
      address: { line1: 'Street 1', city: 'Example Town' },
      attention: null,
    });
    // The address takes the later time; the new fields the time it was made.
    expect(read?.fieldTimes).toMatchObject({
      address: cityChanged,
      country: made,
      attention: made,
      name: made,
    });
    expect(Object.keys(read?.fieldTimes ?? {})).not.toContain('city');
  });

  describe('the tables', () => {
    it('are behind the tenancy rules, with no exemption', async () => {
      expect(findTenantSchemaViolations(tablesOf(schema.tables))).toEqual([]);
      const inDatabase = await withSystemTransaction(database, () =>
        findTenantCatalogViolations(requireSystemTransaction(), schema.name, {
          exempt: [],
        }),
      );
      expect(inDatabase).toEqual([]);
    });

    it('show a business its own contacts and no other’s, even to raw SQL', async () => {
      await inBusiness(SHOP, insertContact(SHOP, id(0xc1)));
      for (const name of TABLES) {
        expect([
          name,
          await inBusiness(DEPOT, sql`select id from ${table(name)}`),
        ]).toEqual([name, []]);
      }
      expect(
        await inBusiness(
          DEPOT,
          sql`update ${table('contacts')} set name = 'X' returning id`,
        ),
      ).toEqual([]);
    });

    it('refuse a contact written for another business', async () => {
      expect(
        await errorOf(() =>
          inBusiness(
            SHOP,
            insertContact(SHOP, id(0xc1), { businessId: DEPOT.businessId }),
          ),
        ),
      ).toMatch(/row-level security/);
    });

    it.each([
      ['a kind that does not exist', { kind: 'robot' }, 'contacts_kind'],
      [
        'a status that does not exist',
        { status: 'DELETED' },
        'contacts_status',
      ],
      ['no role', { roles: '{}' }, 'contacts_roles'],
      ['a role that does not exist', { roles: '{investor}' }, 'contacts_roles'],
      ['an empty name key', { nameKey: '' }, 'contacts_name'],
      ['a country in lower case', { country: 'us' }, 'contacts_country'],
    ])(
      'refuse a contact with %s, whatever code writes it',
      async (_what, overrides, constraint) => {
        expect(
          await errorOf(() =>
            inBusiness(SHOP, insertContact(SHOP, id(0xc1), overrides)),
          ),
        ).toContain(constraint);
      },
    );

    it('refuse an account number twice in a business, a malformed one, and an account of no contact', async () => {
      const account = (
        accountId: string,
        contactId: string,
        number: string | null,
        role = 'customer',
      ) =>
        sql`insert into ${table('contact_accounts')}
            (id, tenant_id, business_id, contact_id, role, number)
          values (${accountId}, ${SHOP.tenantId}, ${SHOP.businessId}, ${contactId}, ${role}, ${number})`;
      await inBusiness(
        SHOP,
        insertContact(SHOP, id(0xc1)),
        insertContact(SHOP, id(0xc2)),
      );
      await inBusiness(SHOP, account(id(0xa1), id(0xc1), '4111-00001'));
      expect(
        await errorOf(() =>
          inBusiness(SHOP, account(id(0xa2), id(0xc2), '4111-00001')),
        ),
      ).toContain('contact_accounts_number_uq');
      expect(
        await errorOf(() =>
          inBusiness(SHOP, account(id(0xa3), id(0xc2), '4111 1')),
        ),
      ).toContain('contact_accounts_number');
      expect(
        await errorOf(() =>
          inBusiness(SHOP, account(id(0xa4), id(0xc2), null, 'employee')),
        ),
      ).toContain('contact_accounts_role');
      expect(
        await errorOf(() =>
          inBusiness(SHOP, account(id(0xa5), id(0xdead), null)),
        ),
      ).toContain('contact_accounts_contact_fk');
      // Two accounts may both be waiting for their numbers.
      await inBusiness(
        SHOP,
        account(id(0xa6), id(0xc2), null),
        account(id(0xa7), id(0xc2), null, 'supplier'),
      );
    });
  });
});
