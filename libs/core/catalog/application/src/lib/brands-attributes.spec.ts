import { CATALOG_ERRORS } from '@hk/core/catalog/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import { BRAND_ATTRIBUTE_USE_CASES } from './brands-attributes';
import { createCatalog } from './catalog';
import {
  createFakeCatalogGate,
  createInMemoryCatalogStore,
  createRecordingCatalogAudit,
  createTestCatalogUsage,
} from './in-memory';
import type { Actor, BusinessScope } from './ports';

/**
 * Brands, models and attributes, through their use cases. Cases ported
 * from BizTrack's brands.service.spec.ts, attribute-groups.service.spec.ts
 * and catalog-usage.int-spec.ts, adapted to ADR 0037. Every name and id
 * here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const storekeeper: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: ['catalog:view', 'catalog:configure'],
};
const cashier: Actor = {
  userId: id(0xa3),
  isOwner: false,
  permissions: ['catalog:view'],
};

const world = (options: { withIds?: boolean } = {}) => {
  const store = createInMemoryCatalogStore();
  const audit = createRecordingCatalogAudit();
  const usage = createTestCatalogUsage();
  const service = createCatalog({
    ...store,
    usage,
    gate: createFakeCatalogGate(),
    audit,
    ...(options.withIds === false ? {} : { newId: sequentialIds(0x9) }),
  });
  const on = { scope: SHOP, actor: storekeeper };
  return { store, audit, usage, service, on };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error)
      ? [
          error.code,
          error.details?.['field'],
          error.details?.['reason'],
          error.details?.['cause'],
        ]
          .filter(Boolean)
          .join(' ')
      : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

describe('the use cases', () => {
  it('read offline, and change only on the server', () => {
    expect(
      Object.entries(BRAND_ATTRIBUTE_USE_CASES)
        .filter(([, useCase]) => useCase.offline)
        .map(([name]) => name),
    ).toEqual(['listBrands', 'listAttributes']);
  });

  it('that change are refused to whoever may only look', async () => {
    const made = world();
    const as = { scope: SHOP, actor: cashier };
    for (const attempt of [
      () =>
        made.service.createBrand({
          ...as,
          brandId: id(0x7001),
          fields: { name: 'Tecno' },
        }),
      () =>
        made.service.createAttribute({
          ...as,
          attributeId: id(0x8001),
          fields: { name: 'Taille' },
        }),
      () =>
        made.service.seedAttributes({
          ...as,
          kind: 'clothing',
          language: 'fr',
        }),
    ]) {
      expect(await errorOf(attempt)).toBe(CATALOG_ERRORS.ACCESS_DENIED);
    }
    expect(await made.service.listBrands(as)).toEqual([]);
    expect(await made.service.listAttributes(as)).toEqual([]);
  });
});

describe('brands and models', () => {
  const stocked = async () => {
    const made = world();
    const samsung = await made.service.createBrand({
      ...made.on,
      brandId: id(0x7001),
      fields: { name: 'Samsung' },
    });
    const a15 = await made.service.createModel({
      ...made.on,
      modelId: id(0x7101),
      brandId: samsung.id,
      name: 'Galaxy A15',
    });
    return { ...made, samsung, a15 };
  };

  it('are listed by name, each brand with its models', async () => {
    const made = await stocked();
    await made.service.createBrand({
      ...made.on,
      brandId: id(0x7002),
      fields: { name: 'apple' },
    });
    await made.service.createModel({
      ...made.on,
      modelId: id(0x7102),
      brandId: made.samsung.id,
      name: 'A05',
    });
    expect(
      (await made.service.listBrands(made.on)).map(
        (each) =>
          `${each.name}: ${each.models.map((one) => one.name).join(', ')}`,
      ),
    ).toEqual(['apple: ', 'Samsung: A05, Galaxy A15']);
  });

  it('are created once by a command sent twice', async () => {
    const made = await stocked();
    expect(
      await made.service.createBrand({
        ...made.on,
        brandId: id(0x7001),
        fields: { name: 'Samsung' },
      }),
    ).toEqual(made.samsung);
    expect(
      await made.service.createModel({
        ...made.on,
        modelId: id(0x7101),
        brandId: made.samsung.id,
        name: 'Galaxy A15',
      }),
    ).toEqual(made.a15);
    expect(
      await errorOf(() =>
        made.service.createBrand({
          ...made.on,
          brandId: id(0x7001),
          fields: { name: 'Tecno' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.ID_TAKEN);
    expect(made.audit.events).toHaveLength(2);
  });

  it('are named uniquely: a brand in the business, a model in its brand', async () => {
    const made = await stocked();
    expect(
      await errorOf(() =>
        made.service.createBrand({
          ...made.on,
          brandId: id(0x7002),
          fields: { name: 'SAMSUNG' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.BRAND_NAME_TAKEN);
    expect(
      await errorOf(() =>
        made.service.createModel({
          ...made.on,
          modelId: id(0x7102),
          brandId: made.samsung.id,
          name: 'galaxy a15',
        }),
      ),
    ).toBe(CATALOG_ERRORS.MODEL_NAME_TAKEN);
    // Another business may have its own Samsung.
    await made.service.createBrand({
      scope: DEPOT,
      actor: owner,
      brandId: id(0x7003),
      fields: { name: 'Samsung' },
    });
  });

  it('are changed from the version a person saw', async () => {
    const made = await stocked();
    const renamed = await made.service.updateBrand({
      ...made.on,
      brandId: made.samsung.id,
      version: 1,
      changes: { description: 'Phones and TVs' },
    });
    expect(renamed).toMatchObject({
      description: 'Phones and TVs',
      version: 2,
    });
    expect(
      await errorOf(() =>
        made.service.updateBrand({
          ...made.on,
          brandId: made.samsung.id,
          version: 1,
          changes: { name: 'X' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.CHANGED_MEANWHILE);
    expect(
      (
        await made.service.renameModel({
          ...made.on,
          modelId: made.a15.id,
          version: 1,
          name: 'A15 5G',
        })
      ).name,
    ).toBe('A15 5G');
    expect(
      await errorOf(() =>
        made.service.renameModel({
          ...made.on,
          modelId: made.a15.id,
          version: 1,
          name: 'X',
        }),
      ),
    ).toBe(CATALOG_ERRORS.CHANGED_MEANWHILE);
  });

  it('archived, hide their models, take no new model, and are not edited until restored', async () => {
    const made = await stocked();
    await made.service.archiveBrand({ ...made.on, brandId: made.samsung.id });
    expect(await made.service.listBrands(made.on)).toEqual([]);
    expect(
      await errorOf(() =>
        made.service.createModel({
          ...made.on,
          modelId: id(0x7102),
          brandId: made.samsung.id,
          name: 'A05',
        }),
      ),
    ).toBe(CATALOG_ERRORS.BRAND_ARCHIVED);
    expect(
      await errorOf(() =>
        made.service.updateBrand({
          ...made.on,
          brandId: made.samsung.id,
          version: 2,
          changes: { name: 'X' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.BRAND_ARCHIVED);
    await made.service.restoreBrand({ ...made.on, brandId: made.samsung.id });
    await made.service.archiveModel({ ...made.on, modelId: made.a15.id });
    // An archived model of an active brand is hidden too.
    expect((await made.service.listBrands(made.on))[0]?.models).toEqual([]);
    await made.service.archiveBrand({ ...made.on, brandId: made.samsung.id });
    expect(
      await errorOf(() =>
        made.service.restoreModel({ ...made.on, modelId: made.a15.id }),
      ),
    ).toBe(CATALOG_ERRORS.BRAND_ARCHIVED);
    await made.service.restoreBrand({ ...made.on, brandId: made.samsung.id });
    await made.service.restoreModel({ ...made.on, modelId: made.a15.id });
    expect(
      (await made.service.listBrands(made.on))[0]?.models.map(
        (one) => one.name,
      ),
    ).toEqual(['Galaxy A15']);
  });

  // BizTrack: catalog-usage.int-spec.ts and brands.service.spec.ts.
  it('are deleted only while no item uses them; a brand takes its models with it', async () => {
    const made = await stocked();
    made.usage.set(made.a15.id, true);
    expect(
      await errorOf(() =>
        made.service.deleteModel({ ...made.on, modelId: made.a15.id }),
      ),
    ).toBe(CATALOG_ERRORS.MODEL_IN_USE);
    made.usage.set(made.samsung.id, true);
    expect(
      await errorOf(() =>
        made.service.deleteBrand({ ...made.on, brandId: made.samsung.id }),
      ),
    ).toBe(CATALOG_ERRORS.BRAND_IN_USE);
    made.usage.set(made.samsung.id, false);
    await made.service.deleteBrand({ ...made.on, brandId: made.samsung.id });
    expect(
      await made.service.listBrands({ ...made.on, includeArchived: true }),
    ).toEqual([]);
    expect(
      await errorOf(() =>
        made.service.archiveModel({ ...made.on, modelId: made.a15.id }),
      ),
    ).toBe(CATALOG_ERRORS.MODEL_NOT_FOUND);
  });

  // BizTrack: brands.service.spec.ts, "removing a model under the wrong brand → MODEL_NOT_FOUND".
  it('of another business are not found', async () => {
    const made = await stocked();
    const there = { scope: DEPOT, actor: owner };
    expect(
      await errorOf(() =>
        made.service.deleteBrand({ ...there, brandId: made.samsung.id }),
      ),
    ).toBe(CATALOG_ERRORS.BRAND_NOT_FOUND);
    expect(
      await errorOf(() =>
        made.service.createModel({
          ...there,
          modelId: id(0x7109),
          brandId: made.samsung.id,
          name: 'X',
        }),
      ),
    ).toBe(CATALOG_ERRORS.BRAND_NOT_FOUND);
  });
});

describe('attributes and their values', () => {
  const sized = async () => {
    const made = world();
    const size = await made.service.createAttribute({
      ...made.on,
      attributeId: id(0x8001),
      fields: { name: 'Taille' },
    });
    const colour = await made.service.createAttribute({
      ...made.on,
      attributeId: id(0x8002),
      fields: { name: 'Couleur', display: 'swatches' },
    });
    const small = await made.service.createValue({
      ...made.on,
      valueId: id(0x8101),
      attributeId: size.id,
      fields: { value: 'S' },
    });
    const large = await made.service.createValue({
      ...made.on,
      valueId: id(0x8102),
      attributeId: size.id,
      fields: { value: 'L' },
    });
    const category = await made.service.createCategory({
      ...made.on,
      categoryId: id(0x6001),
      fields: { name: 'Habits' },
    });
    return { ...made, size, colour, small, large, category };
  };

  it('are listed in the order they were added, each with its values and links', async () => {
    const made = await sized();
    expect(made.size.position).toBe(0);
    expect(made.colour.position).toBe(1);
    expect(made.large.position).toBe(1);
    await made.service.linkAttribute({
      ...made.on,
      categoryId: made.category.id,
      attributeId: made.size.id,
    });
    const listed = await made.service.listAttributes(made.on);
    expect(listed.map((each) => each.name)).toEqual(['Taille', 'Couleur']);
    expect(listed[0]?.values.map((each) => each.value)).toEqual(['S', 'L']);
    expect(listed[0]?.links).toEqual([
      {
        categoryId: made.category.id,
        attributeId: made.size.id,
        required: true,
      },
    ]);
  });

  it('are put in another order, every one named once', async () => {
    const made = await sized();
    const reordered = await made.service.reorderAttributes({
      ...made.on,
      order: [made.colour.id, made.size.id],
    });
    expect(reordered.map((each) => [each.name, each.position])).toEqual([
      ['Couleur', 0],
      ['Taille', 1],
    ]);
    expect(
      (
        await made.service.reorderValues({
          ...made.on,
          attributeId: made.size.id,
          order: [made.large.id, made.small.id],
        })
      ).map((each) => each.value),
    ).toEqual(['L', 'S']);
    expect(
      await errorOf(() =>
        made.service.reorderAttributes({ ...made.on, order: [made.size.id] }),
      ),
    ).toBe(`${CATALOG_ERRORS.FIELD_INVALID} order invalid`);
  });

  // BizTrack: attribute-groups.service.spec.ts, the name and value clashes.
  it('are named uniquely: an attribute in the business, a value in its attribute', async () => {
    const made = await sized();
    expect(
      await errorOf(() =>
        made.service.createAttribute({
          ...made.on,
          attributeId: id(0x8003),
          fields: { name: 'TAILLE' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.ATTRIBUTE_NAME_TAKEN);
    expect(
      await errorOf(() =>
        made.service.createValue({
          ...made.on,
          valueId: id(0x8103),
          attributeId: made.size.id,
          fields: { value: 's' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.VALUE_TAKEN);
    const colourS = await made.service.createValue({
      ...made.on,
      valueId: id(0x8104),
      attributeId: made.colour.id,
      fields: { value: 'S' },
    });
    // First of its attribute's values, whatever other attributes hold.
    expect(colourS.position).toBe(0);
    expect(
      await errorOf(() =>
        made.service.updateValue({
          ...made.on,
          valueId: made.large.id,
          version: 1,
          changes: { value: 'S' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.VALUE_TAKEN);
  });

  it('archived, take no new value and are not edited until restored', async () => {
    const made = await sized();
    await made.service.archiveAttribute({
      ...made.on,
      attributeId: made.size.id,
    });
    expect(
      await errorOf(() =>
        made.service.createValue({
          ...made.on,
          valueId: id(0x8105),
          attributeId: made.size.id,
          fields: { value: 'M' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.ATTRIBUTE_ARCHIVED);
    expect(
      await errorOf(() =>
        made.service.updateAttribute({
          ...made.on,
          attributeId: made.size.id,
          version: 2,
          changes: { name: 'X' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.ATTRIBUTE_ARCHIVED);
    expect(
      (await made.service.listAttributes(made.on)).map((each) => each.name),
    ).toEqual(['Couleur']);
    await made.service.restoreAttribute({
      ...made.on,
      attributeId: made.size.id,
    });
    await made.service.archiveValue({ ...made.on, valueId: made.small.id });
    expect(
      (await made.service.listAttributes(made.on))[0]?.values.map(
        (each) => each.value,
      ),
    ).toEqual(['L']);
    expect(
      await errorOf(() =>
        made.service.updateValue({
          ...made.on,
          valueId: made.small.id,
          version: 2,
          changes: { value: 'XS' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.VALUE_ARCHIVED);
  });

  it('may be linked to any active category, once, and the link changed or removed', async () => {
    const made = await sized();
    const link = {
      ...made.on,
      categoryId: made.category.id,
      attributeId: made.size.id,
    };
    expect(
      await made.service.linkAttribute({ ...link, required: false }),
    ).toEqual({
      categoryId: made.category.id,
      attributeId: made.size.id,
      required: false,
    });
    await made.service.linkAttribute({ ...link, required: false });
    await made.service.linkAttribute(link);
    expect((await made.service.listAttributes(made.on))[0]?.links).toEqual([
      {
        categoryId: made.category.id,
        attributeId: made.size.id,
        required: true,
      },
    ]);
    expect(
      made.audit.events
        .filter((event) => event.entityType === 'core.attribute_link')
        .map((e) => e.action),
    ).toEqual(['create', 'update']);
    await made.service.unlinkAttribute(link);
    await made.service.unlinkAttribute(link);
    expect((await made.service.listAttributes(made.on))[0]?.links).toEqual([]);
    expect(
      await errorOf(() =>
        made.service.linkAttribute({
          ...link,
          required: 'yes' as unknown as boolean,
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.FIELD_INVALID} required invalid`);
    await made.service.archiveCategory({
      ...made.on,
      categoryId: made.category.id,
    });
    expect(await errorOf(() => made.service.linkAttribute(link))).toBe(
      CATALOG_ERRORS.CATEGORY_ARCHIVED,
    );
    expect(
      await errorOf(() =>
        made.service.linkAttribute({ ...link, categoryId: id(0x6999) }),
      ),
    ).toBe(CATALOG_ERRORS.CATEGORY_NOT_FOUND);
  });

  // BizTrack: catalog-rules.test.ts and catalog-usage.int-spec.ts, the delete causes.
  it('are deleted only while no variant uses them and no category is linked', async () => {
    const made = await sized();
    await made.service.linkAttribute({
      ...made.on,
      categoryId: made.category.id,
      attributeId: made.size.id,
    });
    made.usage.set(made.size.id, true);
    expect(
      await errorOf(() =>
        made.service.deleteAttribute({ ...made.on, attributeId: made.size.id }),
      ),
    ).toBe(`${CATALOG_ERRORS.ATTRIBUTE_IN_USE} variants`);
    made.usage.set(made.size.id, false);
    expect(
      await errorOf(() =>
        made.service.deleteAttribute({ ...made.on, attributeId: made.size.id }),
      ),
    ).toBe(`${CATALOG_ERRORS.ATTRIBUTE_IN_USE} categories`);
    made.usage.set(made.small.id, true);
    expect(
      await errorOf(() =>
        made.service.deleteValue({ ...made.on, valueId: made.small.id }),
      ),
    ).toBe(CATALOG_ERRORS.VALUE_IN_USE);
    await made.service.deleteValue({ ...made.on, valueId: made.large.id });
    await made.service.unlinkAttribute({
      ...made.on,
      categoryId: made.category.id,
      attributeId: made.size.id,
    });
    await made.service.deleteAttribute({
      ...made.on,
      attributeId: made.size.id,
    });
    expect(
      await made.service.listAttributes({ ...made.on, includeArchived: true }),
    ).toHaveLength(1);
  });

  it('linked to a category, go with it when the category is deleted', async () => {
    const made = await sized();
    await made.service.linkAttribute({
      ...made.on,
      categoryId: made.category.id,
      attributeId: made.size.id,
    });
    await made.service.deleteCategory({
      ...made.on,
      categoryId: made.category.id,
    });
    await made.service.deleteAttribute({
      ...made.on,
      attributeId: made.size.id,
    });
  });
});

describe('seeding a business’s attributes', () => {
  // BizTrack: attribute-groups.service.spec.ts, "seeding a business with no groups / seeding again".
  it('gives a shop with none those that fit what it sells, in its language, once', async () => {
    const made = world();
    expect(
      await made.service.seedAttributes({
        ...made.on,
        kind: 'shoes',
        language: 'fr',
      }),
    ).toEqual({
      created: 2,
    });
    const listed = await made.service.listAttributes(made.on);
    expect(
      listed.map((each) => `${each.name} ${each.position} ${each.display}`),
    ).toEqual(['Pointure 0 CHIPS', 'Couleur 1 SWATCHES']);
    expect(listed[1]?.values[0]).toMatchObject({
      value: 'Noir',
      colour: '#000000',
      position: 0,
    });
    expect(listed[1]?.values.map((each) => each.position)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7,
    ]);
    expect(
      await made.service.seedAttributes({
        ...made.on,
        kind: 'clothing',
        language: 'fr',
      }),
    ).toEqual({
      created: 0,
    });
    expect(made.audit.events).toEqual([
      expect.objectContaining({
        entityType: 'core.attribute_seed',
        details: { kind: 'shoes', language: 'fr', attributes: 2 },
      }),
    ]);
  });

  it('adds nothing to a business that made its own, and nothing for a general store', async () => {
    const made = world();
    expect(
      await made.service.seedAttributes({
        ...made.on,
        kind: 'other',
        language: 'en',
      }),
    ).toEqual({
      created: 0,
    });
    await made.service.createAttribute({
      ...made.on,
      attributeId: id(0x8001),
      fields: { name: 'Parfum' },
    });
    expect(
      await made.service.seedAttributes({
        ...made.on,
        kind: 'clothing',
        language: 'en',
      }),
    ).toEqual({
      created: 0,
    });
    expect(made.audit.events.map((event) => event.entityType)).toEqual([
      'core.attribute',
    ]);
  });

  it('is refused for a kind or language it does not know, and without an id maker', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.service.seedAttributes({
          ...made.on,
          kind: 'bakery',
          language: 'en',
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.FIELD_INVALID} kind invalid`);
    const bare = world({ withIds: false });
    expect(
      await errorOf(() =>
        bare.service.seedAttributes({
          ...bare.on,
          kind: 'clothing',
          language: 'en',
        }),
      ),
    ).toBe('CATALOG_NOT_CONFIGURED');
  });
});
