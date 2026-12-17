import {
  CATALOG_PREFIX,
  CORE_CATALOG_ROUTES,
  attributeList,
  brandList,
  catalogListQuery,
  createAttributeRequest,
  createCategoryRequest,
  createItemRequest,
  itemLookupQuery,
  listItemsQuery,
  updateItemRequest,
  variantPlanRequest,
  createUnitRequest,
  createValueRequest,
  moveCategoryRequest,
  reorderRequest,
  seedAttributesRequest,
  unitList,
  updateCategoryRequest,
  updateUnitRequest,
} from './catalog';
import { CORE_PUBLIC_ROUTES } from './gateway';

const ID = '018f2c1e-7a3b-7c4d-8e5f-60718293a4b5';
const OTHER = '018f2c1e-7a3b-7c4d-8e5f-60718293a4b6';

describe('the catalog routes', () => {
  it('all sit under /catalog, which the gateway forwards as a business route', () => {
    for (const path of Object.values(CORE_CATALOG_ROUTES)) {
      expect(path.startsWith(`${CATALOG_PREFIX}/`)).toBe(true);
    }
    expect(CORE_PUBLIC_ROUTES).toContainEqual({
      prefix: CATALOG_PREFIX,
      kind: 'business',
    });
  });

  it('are each declared once', () => {
    const paths = Object.values(CORE_CATALOG_ROUTES);
    expect(new Set(paths).size).toBe(paths.length);
  });
});

describe('a list of the catalog', () => {
  it('leaves archived entries out unless asked', () => {
    expect(catalogListQuery.parse({})).toEqual({ includeArchived: false });
    expect(catalogListQuery.parse({ includeArchived: 'true' })).toEqual({
      includeArchived: true,
    });
  });

  it('refuses a question it does not know', () => {
    expect(catalogListQuery.safeParse({ includeArchived: 'yes' }).success).toBe(
      false,
    );
    expect(catalogListQuery.safeParse({ search: 'x' }).success).toBe(false);
  });
});

describe('a unit', () => {
  it('is made under an id the app chose, its decimals following its kind when left out', () => {
    expect(
      createUnitRequest.parse({
        unitId: ID,
        fields: { name: 'Bale', kind: 'QUANTITY' },
      }),
    ).toEqual({ unitId: ID, fields: { name: 'Bale', kind: 'QUANTITY' } });
  });

  it('refuses a kind it does not know, a long abbreviation, or a field it does not know', () => {
    const fields = { name: 'Bale', kind: 'QUANTITY' };
    for (const bad of [
      { ...fields, kind: 'MOOD' },
      { ...fields, abbreviation: 'x'.repeat(11) },
      { ...fields, colour: '#000000' },
      { kind: 'QUANTITY' },
    ]) {
      expect(
        createUnitRequest.safeParse({ unitId: ID, fields: bad }).success,
      ).toBe(false);
    }
    expect(
      createUnitRequest.safeParse({ unitId: 'system:piece', fields }).success,
    ).toBe(false);
  });

  it('is changed from the version the person saw, naming at least one field', () => {
    expect(
      updateUnitRequest.parse({ version: 2, changes: { abbreviation: null } }),
    ).toEqual({ version: 2, changes: { abbreviation: null } });
    expect(
      updateUnitRequest.safeParse({ version: 2, changes: {} }).success,
    ).toBe(false);
    expect(
      updateUnitRequest.safeParse({ changes: { name: 'Bale' } }).success,
    ).toBe(false);
    expect(
      updateUnitRequest.safeParse({ version: 2, changes: { size: 3 } }).success,
    ).toBe(false);
  });

  it('is listed as the system ones, named in every language, then the business own', () => {
    const list = {
      units: [
        {
          id: 'system:piece',
          name: { en: 'Piece', fr: 'Pièce' },
          abbreviation: { en: 'pc', fr: 'pce' },
          kind: 'QUANTITY',
          fractional: false,
          system: true,
          status: 'ACTIVE',
        },
        {
          id: ID,
          name: 'Bale',
          abbreviation: null,
          kind: 'QUANTITY',
          fractional: false,
          status: 'ACTIVE',
          version: 1,
          system: false,
        },
      ],
    };
    expect(unitList.parse(list)).toEqual(list);
  });
});

describe('a category', () => {
  it('sits at the top when no parent is given', () => {
    expect(
      createCategoryRequest.parse({
        categoryId: ID,
        fields: { name: 'Phones' },
      }),
    ).toEqual({ categoryId: ID, fields: { name: 'Phones' } });
  });

  it('is moved under another, or to the top with null, but never left unsaid', () => {
    expect(moveCategoryRequest.parse({ version: 1, parentId: null })).toEqual({
      version: 1,
      parentId: null,
    });
    expect(moveCategoryRequest.safeParse({ version: 1 }).success).toBe(false);
  });

  it('is not moved by a change to its name', () => {
    expect(
      updateCategoryRequest.safeParse({
        version: 1,
        changes: { parentId: OTHER },
      }).success,
    ).toBe(false);
  });
});

describe('brands, attributes and values', () => {
  it('list brands with their models', () => {
    const list = {
      brands: [
        {
          id: ID,
          name: 'Kora',
          description: null,
          status: 'ACTIVE',
          version: 1,
          models: [
            {
              id: OTHER,
              brandId: ID,
              name: 'K3',
              status: 'ACTIVE',
              version: 1,
            },
          ],
        },
      ],
    };
    expect(brandList.parse(list)).toEqual(list);
  });

  it('list attributes with their values and links', () => {
    const list = {
      attributes: [
        {
          id: ID,
          name: 'Colour',
          display: 'SWATCHES',
          position: 0,
          status: 'ACTIVE',
          version: 1,
          values: [
            {
              id: OTHER,
              attributeId: ID,
              value: 'Black',
              colour: '#000000',
              position: 0,
              status: 'ACTIVE',
              version: 1,
            },
          ],
          links: [{ categoryId: OTHER, attributeId: ID, required: true }],
        },
      ],
    };
    expect(attributeList.parse(list)).toEqual(list);
  });

  it('take a display and a colour only of the forms known', () => {
    expect(
      createAttributeRequest.safeParse({
        attributeId: ID,
        fields: { name: 'Colour', display: 'WHEEL' },
      }).success,
    ).toBe(false);
    expect(
      createValueRequest.safeParse({
        valueId: ID,
        fields: { value: 'Black', colour: 'black' },
      }).success,
    ).toBe(false);
    expect(
      createValueRequest.parse({
        valueId: ID,
        fields: { value: 'Black', colour: '#1a2b3c' },
      }).fields.colour,
    ).toBe('#1a2b3c');
  });

  it('are reordered by their ids, and seeded only for kinds and languages known', () => {
    expect(reorderRequest.safeParse({ order: [] }).success).toBe(false);
    expect(reorderRequest.safeParse({ order: ['one'] }).success).toBe(false);
    expect(
      seedAttributesRequest.safeParse({ kind: 'bakery', language: 'en' })
        .success,
    ).toBe(false);
    expect(
      seedAttributesRequest.safeParse({ kind: 'clothing', language: 'ar' })
        .success,
    ).toBe(false);
  });
});

describe('an item', () => {
  it('is made with its price as a decimal string, never a number', () => {
    expect(
      createItemRequest.safeParse({
        itemId: ID,
        fields: { name: 'Bread', price: '150' },
      }).success,
    ).toBe(true);
    for (const price of [150, '1,50', '-5', '1e3', '']) {
      expect(
        createItemRequest.safeParse({
          itemId: ID,
          fields: { name: 'Bread', price },
        }).success,
      ).toBe(false);
    }
  });

  it('takes kit parts with decimal quantities, and refuses a kind it does not know', () => {
    expect(
      createItemRequest.safeParse({
        itemId: ID,
        fields: {
          kind: 'kit',
          name: 'Gift box',
          price: '5000',
          parts: [{ itemId: OTHER, quantity: '0.5' }],
        },
      }).success,
    ).toBe(true);
    expect(
      createItemRequest.safeParse({
        itemId: ID,
        fields: { kind: 'bundle', name: 'Gift box', price: '5000' },
      }).success,
    ).toBe(false);
  });

  it('never names its kind, serial kind or code in a change', () => {
    for (const changes of [{ kind: 'kit' }, { serial: 'IMEI' }, { sku: 'X' }]) {
      expect(updateItemRequest.safeParse({ version: 1, changes }).success).toBe(
        false,
      );
    }
    expect(
      updateItemRequest.parse({ version: 1, changes: { price: '175' } }),
    ).toEqual({ version: 1, changes: { price: '175' } });
  });

  it('is listed 50 at a time unless asked, never more than 100', () => {
    expect(listItemsQuery.parse({})).toEqual({ limit: 50 });
    expect(listItemsQuery.safeParse({ limit: '101' }).success).toBe(false);
    expect(itemLookupQuery.safeParse({}).success).toBe(false);
  });

  it('plans variants from at least one attribute picked', () => {
    expect(variantPlanRequest.safeParse({ selections: [] }).success).toBe(
      false,
    );
    expect(
      variantPlanRequest.safeParse({
        selections: [{ attributeId: ID, valueIds: [OTHER] }],
        overrides: [{ valueIds: [OTHER], exclude: true }],
      }).success,
    ).toBe(true);
  });
});
