import {
  CATALOG_PARITY_TRANSCRIPT,
  catalogRepositoryConformance,
  catalogRepositoryFailureConformance,
  runCatalogParityScenario,
  type BusinessScope,
  type CatalogStorageSubject,
} from '@hk/core/catalog/application';
import { CATALOG_ERRORS, type Category } from '@hk/core/catalog/domain';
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
import { isDomainError } from '@hk/platform/universal';
import { sql } from 'drizzle-orm';
import { PgCatalogRepository, createPgCatalogUnitOfWork } from './pg-catalog';
import { catalogTables, type CatalogTables } from './schema';

/**
 * The catalog on PostgreSQL. Every name and id here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };

const TABLES = ['catalog_units', 'catalog_categories'];

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('the catalog on PostgreSQL', () => {
  let schema: TestSchema<CatalogTables>;
  let database: Database;
  let storage: CatalogStorageSubject;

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

  const insertUnit = (
    scope: BusinessScope,
    unitId: string,
    overrides: Partial<Record<string, string | null>> = {},
  ) => {
    const row = {
      businessId: scope.businessId,
      name: 'Tas',
      nameKey: 'tas',
      abbreviation: null as string | null,
      kind: 'CUSTOM',
      status: 'ACTIVE',
      ...overrides,
    };
    return sql`insert into ${table('catalog_units')}
        (id, tenant_id, business_id, name, name_key, abbreviation, kind, fractional, status)
      values (${unitId}, ${scope.tenantId}, ${row.businessId}, ${row.name},
              ${row.nameKey}, ${row.abbreviation}, ${row.kind}, false, ${row.status})`;
  };

  const category = (
    n: number,
    overrides: Partial<Category> = {},
  ): Category => ({
    id: id(0x6000 + n),
    name: `Category ${n}`,
    description: null,
    parentId: null,
    status: 'ACTIVE',
    version: 1,
    ...overrides,
  });

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'catalog',
      define: (pgSchema) => catalogTables(pgSchema),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'catalog-spec',
      maxConnections: 8,
    });
    storage = {
      catalog: new PgCatalogRepository(schema.tables),
      unitOfWork: createPgCatalogUnitOfWork(database),
    };
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    // In one statement: a category refers to its parent.
    await schema.admin.query(
      `truncate ${TABLES.map((name) => `${schema.name}.${name}`).join(', ')}`,
    );
  });

  describe('PgCatalogRepository conformance', () => {
    for (const testCase of [
      ...catalogRepositoryConformance,
      ...catalogRepositoryFailureConformance,
    ]) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  it('answers what a till asks offline as every other storage does', async () => {
    expect(await runCatalogParityScenario(storage)).toEqual(
      CATALOG_PARITY_TRANSCRIPT,
    );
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

    it('show a business its own units and categories and no other’s, even to raw SQL', async () => {
      await inBusiness(SHOP, insertUnit(SHOP, id(0x5001)));
      await storage.unitOfWork.tenant(SHOP, () =>
        storage.catalog.insertCategory(category(1)),
      );
      for (const name of TABLES) {
        expect([
          name,
          await inBusiness(DEPOT, sql`select id from ${table(name)}`),
        ]).toEqual([name, []]);
      }
      expect(
        await inBusiness(
          DEPOT,
          sql`update ${table('catalog_units')} set name = 'X' returning id`,
        ),
      ).toEqual([]);
    });

    it('refuse a unit written for another business', async () => {
      expect(
        await errorOf(() =>
          inBusiness(
            SHOP,
            insertUnit(SHOP, id(0x5001), { businessId: DEPOT.businessId }),
          ),
        ),
      ).toMatch(/row-level security/);
    });

    it.each([
      ['a kind that does not exist', { kind: 'AREA' }, 'catalog_units_kind'],
      [
        'a status that does not exist',
        { status: 'DELETED' },
        'catalog_units_status',
      ],
      ['an empty name key', { nameKey: '' }, 'catalog_units_name'],
      [
        'an empty abbreviation',
        { abbreviation: '' },
        'catalog_units_abbreviation',
      ],
    ])('refuse a unit with %s', async (_what, overrides, constraint) => {
      expect(
        await errorOf(() =>
          inBusiness(SHOP, insertUnit(SHOP, id(0x5001), overrides)),
        ),
      ).toContain(constraint);
    });

    it('refuse two units of one business with the same name key, as the domain would', async () => {
      await inBusiness(SHOP, insertUnit(SHOP, id(0x5001)));
      expect(
        await errorOf(() =>
          storage.unitOfWork.tenant(SHOP, () =>
            storage.catalog.insertUnit({
              id: id(0x5002),
              name: 'TAS',
              abbreviation: null,
              kind: 'CUSTOM',
              fractional: false,
              status: 'ACTIVE',
              version: 1,
            }),
          ),
        ),
      ).toBe(CATALOG_ERRORS.UNIT_NAME_TAKEN);
      // Another business may have its own.
      await inBusiness(DEPOT, insertUnit(DEPOT, id(0x5003)));
    });

    it('refuse two categories with the same name under one parent, the top included', async () => {
      const top = category(1, { name: 'Riz' });
      await storage.unitOfWork.tenant(SHOP, async () => {
        await storage.catalog.insertCategory(top);
        await storage.catalog.insertCategory(
          category(2, { name: 'Riz', parentId: top.id }),
        );
      });
      for (const parentId of [null, top.id]) {
        expect(
          await errorOf(() =>
            storage.unitOfWork.tenant(SHOP, () =>
              storage.catalog.insertCategory(
                category(3, { name: 'riz', parentId }),
              ),
            ),
          ),
        ).toBe(CATALOG_ERRORS.CATEGORY_NAME_TAKEN);
      }
    });

    it('refuse a parent of another business, and the deletion of a category that has sub-categories', async () => {
      const top = category(1);
      await storage.unitOfWork.tenant(SHOP, async () => {
        await storage.catalog.insertCategory(top);
        await storage.catalog.insertCategory(category(2, { parentId: top.id }));
      });
      expect(
        await errorOf(() =>
          storage.unitOfWork.tenant(DEPOT, () =>
            storage.catalog.insertCategory(category(3, { parentId: top.id })),
          ),
        ),
      ).toBe(CATALOG_ERRORS.CATEGORY_HAS_CHILDREN);
      expect(
        await errorOf(() =>
          storage.unitOfWork.tenant(SHOP, () =>
            storage.catalog.deleteCategory(top.id),
          ),
        ),
      ).toBe(CATALOG_ERRORS.CATEGORY_HAS_CHILDREN);
    });

    it('refuse a category that is its own parent', async () => {
      expect(
        await errorOf(() =>
          storage.unitOfWork.tenant(SHOP, () =>
            storage.catalog.insertCategory(
              category(1, { parentId: id(0x6001) }),
            ),
          ),
        ),
      ).toContain('catalog_categories_not_own_parent');
    });
  });
});
