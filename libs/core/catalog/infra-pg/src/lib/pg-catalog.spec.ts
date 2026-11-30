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
import { createUuidV7Generator, isDomainError } from '@hk/platform/universal';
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

const TABLES = [
  'catalog_units',
  'catalog_categories',
  'catalog_brands',
  'catalog_models',
  'catalog_attributes',
  'catalog_attribute_values',
  'catalog_attribute_links',
  'catalog_items',
  'catalog_variants',
  'catalog_kit_parts',
  'catalog_barcodes',
];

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
      catalog: new PgCatalogRepository(schema.tables, createUuidV7Generator()),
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

    const inShop = <T>(action: () => Promise<T>) =>
      storage.unitOfWork.tenant(SHOP, action);
    const brandRow = (n: number, name: string) => ({
      id: id(0x7000 + n),
      name,
      description: null,
      status: 'ACTIVE' as const,
      version: 1,
    });
    const attributeRow = (n: number, name: string) => ({
      id: id(0x8000 + n),
      name,
      display: 'CHIPS' as const,
      position: n,
      status: 'ACTIVE' as const,
      version: 1,
    });

    it('refuse two brands with the same name key, and two models of one brand with the same name', async () => {
      await inShop(async () => {
        await storage.catalog.insertBrand(brandRow(1, 'Samsung'));
        await storage.catalog.insertModel({
          id: id(0x7101),
          brandId: id(0x7001),
          name: 'A15',
          status: 'ACTIVE',
          version: 1,
        });
      });
      expect(
        await errorOf(() =>
          inShop(() => storage.catalog.insertBrand(brandRow(2, 'SAMSUNG'))),
        ),
      ).toBe(CATALOG_ERRORS.BRAND_NAME_TAKEN);
      expect(
        await errorOf(() =>
          inShop(() =>
            storage.catalog.insertModel({
              id: id(0x7102),
              brandId: id(0x7001),
              name: 'a15',
              status: 'ACTIVE',
              version: 1,
            }),
          ),
        ),
      ).toBe(CATALOG_ERRORS.MODEL_NAME_TAKEN);
    });

    it('refuse a model of another business’s brand', async () => {
      await inShop(() => storage.catalog.insertBrand(brandRow(1, 'Samsung')));
      expect(
        await errorOf(() =>
          storage.unitOfWork.tenant(DEPOT, () =>
            storage.catalog.insertModel({
              id: id(0x7101),
              brandId: id(0x7001),
              name: 'A15',
              status: 'ACTIVE',
              version: 1,
            }),
          ),
        ),
      ).toBe(CATALOG_ERRORS.BRAND_NOT_FOUND);
    });

    it('refuse a value with a colour that is not #RRGGBB, and an attribute shown in an unknown way', async () => {
      await inShop(() =>
        storage.catalog.insertAttribute(attributeRow(1, 'Couleur')),
      );
      expect(
        await errorOf(() =>
          inShop(() =>
            storage.catalog.insertValue({
              id: id(0x8101),
              attributeId: id(0x8001),
              value: 'Rouge',
              colour: 'red',
              position: 0,
              status: 'ACTIVE',
              version: 1,
            }),
          ),
        ),
      ).toContain('catalog_attribute_values_colour');
      expect(
        await errorOf(() =>
          inShop(() =>
            storage.catalog.insertAttribute({
              ...attributeRow(2, 'Taille'),
              display: 'WHEEL' as 'CHIPS',
            }),
          ),
        ),
      ).toContain('catalog_attributes_display');
    });

    it.each([
      [
        'a price that is not a plain decimal',
        { price: '1e3' },
        'catalog_items_price',
      ],
      ['a negative cost', { cost: '-5' }, 'catalog_items_cost'],
      [
        'a stocked service',
        { kind: 'service', tracksStock: true },
        'catalog_items_service_unstocked',
      ],
      [
        'a serial number on a service',
        { kind: 'service', tracksStock: false, serial: 'IMEI' },
        'catalog_items_serial',
      ],
      ['a code in small letters', { sku: 'abc' }, 'catalog_items_sku'],
    ])('refuse an item with %s', async (_what, overrides, constraint) => {
      expect(
        await errorOf(() =>
          inShop(() =>
            storage.catalog.insertItem({
              id: id(0x9001),
              kind: 'goods',
              sku: 'ITEM-1',
              serial: null,
              name: 'Riz',
              description: null,
              categoryId: null,
              brandId: null,
              modelId: null,
              unitId: 'system:piece',
              barcode: null,
              price: '100',
              cost: null,
              taxCode: 'VAT_STD',
              tracksStock: true,
              packagings: [],
              parts: [],
              status: 'ACTIVE',
              version: 1,
              ...(overrides as object),
            }),
          ),
        ),
      ).toContain(constraint);
    });

    const anItem = (n: number, overrides: Record<string, unknown> = {}) => ({
      id: id(0x9000 + n),
      kind: 'goods' as const,
      sku: `ITEM-${n}`,
      serial: null,
      name: `Item ${n}`,
      description: null,
      categoryId: null,
      brandId: null,
      modelId: null,
      unitId: 'system:piece',
      barcode: null,
      price: '100',
      cost: null,
      taxCode: 'VAT_STD',
      tracksStock: true,
      packagings: [],
      parts: [],
      status: 'ACTIVE' as const,
      version: 1,
      ...overrides,
    });
    const aVariant = (n: number, overrides: Record<string, unknown> = {}) => ({
      id: id(0x9500 + n),
      itemId: id(0x9001),
      code: `ITEM-1/${n}`,
      name: `V${n}`,
      values: [] as { attributeId: string; valueId: string }[],
      barcode: null,
      price: null,
      cost: null,
      status: 'ACTIVE' as const,
      version: 1,
      ...overrides,
    });

    it('refuse two variants of one item with the same values, or the same name', async () => {
      const values = [{ attributeId: id(0x8001), valueId: id(0x8101) }];
      await inShop(async () => {
        await storage.catalog.insertItem(anItem(1));
        await storage.catalog.insertVariant(aVariant(1, { values }));
      });
      expect(
        await errorOf(() =>
          inShop(() => storage.catalog.insertVariant(aVariant(2, { values }))),
        ),
      ).toBe(CATALOG_ERRORS.VARIANT_TAKEN);
      expect(
        await errorOf(() =>
          inShop(() =>
            storage.catalog.insertVariant(aVariant(3, { name: 'v1' })),
          ),
        ),
      ).toBe(CATALOG_ERRORS.VARIANT_TAKEN);
      expect(
        await errorOf(() =>
          inShop(() =>
            storage.catalog.insertVariant(aVariant(4, { code: 'ITEM-1' })),
          ),
        ),
      ).toContain('catalog_variants_code');
    });

    it('refuse a kit that is its own part, a part of nothing, and the deletion of a part', async () => {
      await inShop(() => storage.catalog.insertItem(anItem(1)));
      const kit = (n: number, parts: unknown[]) =>
        anItem(n, { kind: 'kit', tracksStock: false, parts });
      expect(
        await errorOf(() =>
          inShop(() =>
            storage.catalog.insertItem(
              kit(2, [{ itemId: id(0x9002), variantId: null, quantity: '1' }]),
            ),
          ),
        ),
      ).toContain('catalog_kit_parts_not_itself');
      expect(
        await errorOf(() =>
          inShop(() =>
            storage.catalog.insertItem(
              kit(3, [{ itemId: id(0x9001), variantId: null, quantity: '0' }]),
            ),
          ),
        ),
      ).toContain('catalog_kit_parts_quantity');
      await inShop(() =>
        storage.catalog.insertItem(
          kit(4, [{ itemId: id(0x9001), variantId: null, quantity: '1' }]),
        ),
      );
      expect(
        await errorOf(() =>
          inShop(() => storage.catalog.deleteItem(id(0x9001))),
        ),
      ).toBe(CATALOG_ERRORS.ITEM_IN_USE);
    });

    it('refuse to delete an attribute or a category a link still names', async () => {
      await inShop(async () => {
        await storage.catalog.insertCategory(category(1));
        await storage.catalog.insertAttribute(attributeRow(1, 'Taille'));
        await storage.catalog.saveLink({
          categoryId: id(0x6001),
          attributeId: id(0x8001),
          required: true,
        });
      });
      expect(
        await errorOf(() =>
          inShop(() => storage.catalog.deleteAttribute(id(0x8001))),
        ),
      ).toBe(CATALOG_ERRORS.ATTRIBUTE_IN_USE);
      expect(
        await errorOf(() =>
          inShop(() => storage.catalog.deleteCategory(id(0x6001))),
        ),
      ).toBe(CATALOG_ERRORS.CATEGORY_IN_USE);
    });
  });
});
