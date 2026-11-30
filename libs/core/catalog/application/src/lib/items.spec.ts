import { CATALOG_ERRORS } from '@hk/core/catalog/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import { createCatalog } from './catalog';
import {
  createFakeCatalogGate,
  createFixedCatalogProfiles,
  createFixedPick,
  createInMemoryCatalogStore,
  createRecordingCatalogAudit,
  createTestCatalogUsage,
} from './in-memory';
import { ITEM_USE_CASES } from './items';
import type { Actor, BusinessScope } from './ports';

/**
 * Items, through their use cases. Cases ported from BizTrack's
 * products.service.spec.ts, sku.service.ts, barcode.service.ts,
 * catalog-usage.int-spec.ts and the till's product-sku.test.ts, adapted to
 * ADR 0038. Every name, code and amount here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const storekeeper: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: [
    'catalog:view',
    'catalog:configure',
    'catalog:create',
    'catalog:update',
    'catalog:archive',
  ],
};
const cashier: Actor = {
  userId: id(0xa3),
  isOwner: false,
  permissions: ['catalog:view'],
};

const world = async (options: { profiles?: boolean } = {}) => {
  const store = createInMemoryCatalogStore();
  const audit = createRecordingCatalogAudit();
  const usage = createTestCatalogUsage();
  const service = createCatalog({
    ...store,
    usage,
    gate: createFakeCatalogGate(),
    audit,
    newId: sequentialIds(0x9),
    pick: createFixedPick(),
    ...(options.profiles === false
      ? {}
      : { profiles: createFixedCatalogProfiles() }),
  });
  const on = { scope: SHOP, actor: storekeeper };
  const phones = await service.createCategory({
    ...on,
    categoryId: id(0x6001),
    fields: { name: 'Téléphones' },
  });
  const samsung = await service.createBrand({
    ...on,
    brandId: id(0x7001),
    fields: { name: 'Samsung' },
  });
  const a15 = await service.createModel({
    ...on,
    modelId: id(0x7101),
    brandId: samsung.id,
    name: 'A15',
  });
  const tecno = await service.createBrand({
    ...on,
    brandId: id(0x7002),
    fields: { name: 'Tecno' },
  });
  audit.events.length = 0;
  const create = (
    n: number,
    fields: Record<string, unknown>,
    actor: Actor = storekeeper,
  ) =>
    service.createItem({ scope: SHOP, actor, itemId: id(0x9000 + n), fields });
  return {
    store,
    audit,
    usage,
    service,
    on,
    phones,
    samsung,
    a15,
    tecno,
    create,
  };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error)
      ? [error.code, error.details?.['field'], error.details?.['reason']]
          .filter(Boolean)
          .join(' ')
      : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

describe('the item use cases', () => {
  it('read and find offline, and change only on the server', () => {
    expect(
      Object.entries(ITEM_USE_CASES)
        .filter(([, useCase]) => useCase.offline)
        .map(([name]) => name),
    ).toEqual(['listItems', 'getItem', 'findItemByCode']);
  });

  it('are refused to whoever may only look, and need the business’s currency and tax codes', async () => {
    const made = await world();
    expect(
      await errorOf(() => made.create(1, { name: 'Riz', price: '1' }, cashier)),
    ).toBe(CATALOG_ERRORS.ACCESS_DENIED);
    const bare = await world({ profiles: false });
    expect(
      await errorOf(() => bare.create(1, { name: 'Riz', price: '1' })),
    ).toBe('CATALOG_NOT_CONFIGURED');
  });
});

describe('creating an item', () => {
  it('makes up a code from its category when none is given, and says so in the audit trail', async () => {
    const made = await world();
    const phone = await made.create(1, {
      name: 'Galaxy A15 128 Go',
      price: '95000',
      categoryId: made.phones.id,
      brandId: made.samsung.id,
      modelId: made.a15.id,
      serial: 'IMEI',
    });
    expect(phone).toMatchObject({
      sku: 'TEL-ABCDEF',
      serial: 'IMEI',
      tracksStock: true,
      version: 1,
    });
    const plain = await made.create(2, { name: 'Sac', price: '500' });
    expect(plain.sku).toMatch(/^GEN-[A-Z2-9]{6}$/);
    expect(made.audit.events[0]).toMatchObject({
      action: 'create',
      entityType: 'core.item',
      details: { kind: 'goods', sku: 'TEL-ABCDEF', generatedSku: true },
    });
    // Never an amount in the audit trail.
    expect(JSON.stringify(made.audit.events)).not.toContain('95000');
  });

  it('makes another code when the first it makes is taken, and gives up after ten', async () => {
    const made = await world();
    await made.create(1, { name: 'Sac', price: '500', sku: 'GEN-ABCDEF' });
    const second = await made.create(2, { name: 'Sac bleu', price: '500' });
    expect(second.sku).not.toBe('GEN-ABCDEF');
    const stuck = createCatalog({
      ...made.store,
      usage: made.usage,
      gate: createFakeCatalogGate(),
      profiles: createFixedCatalogProfiles(),
      pick: () => 0,
    });
    await stuck.createItem({
      ...made.on,
      itemId: id(0x9003),
      fields: { name: 'A', price: '1' },
    });
    expect(
      await errorOf(() =>
        stuck.createItem({
          ...made.on,
          itemId: id(0x9004),
          fields: { name: 'B', price: '1' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.SKU_NOT_GENERATED);
  });

  // BizTrack: sku.service.ts, "SKU already used, deleted included → SKU_IN_USE".
  it('refuses a code another item has, archived or not', async () => {
    const made = await world();
    const first = await made.create(1, {
      name: 'Riz',
      price: '5000',
      sku: 'riz-5',
    });
    expect(first.sku).toBe('RIZ-5');
    await made.service.archiveItem({ ...made.on, itemId: first.id });
    expect(
      await errorOf(() =>
        made.create(2, { name: 'Riz bis', price: '1', sku: 'RIZ-5' }),
      ),
    ).toBe(CATALOG_ERRORS.SKU_TAKEN);
    // Another business may use it.
    await made.service.createItem({
      scope: DEPOT,
      actor: owner,
      itemId: id(0x9005),
      fields: { name: 'Riz', price: '1', sku: 'RIZ-5' },
    });
  });

  // BizTrack: barcode.service.ts, "barcode used by another product → BARCODE_IN_USE".
  it('refuses a barcode another item or packaging carries', async () => {
    const made = await world();
    await made.create(1, {
      name: 'Eau',
      price: '300',
      barcode: '6001',
      packagings: [{ name: 'Carton', quantity: 24, barcode: '6024' }],
    });
    for (const fields of [
      { name: 'Eau 2', price: '1', barcode: '6024' },
      {
        name: 'Eau 3',
        price: '1',
        packagings: [{ name: 'Pack', quantity: 6, barcode: '6001' }],
      },
    ]) {
      expect(await errorOf(() => made.create(2, fields))).toBe(
        CATALOG_ERRORS.BARCODE_TAKEN,
      );
    }
  });

  it('refuses a unit, category, brand or model it cannot use, and a model of another brand', async () => {
    const made = await world();
    await made.service.createUnit({
      ...made.on,
      unitId: id(0x5001),
      fields: { name: 'Tas', kind: 'WEIGHT' },
    });
    await made.service.archiveBrand({ ...made.on, brandId: made.tecno.id });
    for (const [fields, reason] of [
      [{ unitId: 'system:acre' }, 'unitId not_found'],
      [{ unitId: id(0x5999) }, 'unitId not_found'],
      [{ unitId: id(0x5001), serial: 'IMEI' }, 'unitId fractional_with_serial'],
      [{ categoryId: id(0x6999) }, 'categoryId not_found'],
      [{ brandId: made.tecno.id }, 'brandId not_found'],
      [{ brandId: made.samsung.id, modelId: id(0x7199) }, 'modelId not_found'],
    ] as const) {
      expect(
        await errorOf(() =>
          made.create(1, { name: 'X', price: '1', ...fields }),
        ),
      ).toBe(`${CATALOG_ERRORS.ITEM_REFERENCE_INVALID} ${reason}`);
    }
    await made.service.restoreBrand({ ...made.on, brandId: made.tecno.id });
    expect(
      await errorOf(() =>
        made.create(1, {
          name: 'X',
          price: '1',
          brandId: made.tecno.id,
          modelId: made.a15.id,
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.ITEM_REFERENCE_INVALID} modelId other_brand`);
    await made.create(2, { name: 'Banane', price: '200', unitId: id(0x5001) });
  });

  it('is done once by a command sent twice', async () => {
    const made = await world();
    const fields = {
      name: 'Riz',
      price: '5000',
      packagings: [{ name: 'Sac', quantity: 10 }],
    };
    const first = await made.create(1, fields);
    expect(await made.create(1, fields)).toEqual(first);
    expect(
      await made.create(1, { ...fields, sku: first.sku.toLowerCase() }),
    ).toEqual(first);
    expect(
      await errorOf(() => made.create(1, { ...fields, price: '6000' })),
    ).toBe(CATALOG_ERRORS.ID_TAKEN);
    expect(made.audit.events).toHaveLength(1);
  });
});

describe('finding items', () => {
  const shelf = async () => {
    const made = await world();
    const water = await made.create(1, {
      name: 'Eau minérale 1,5 L',
      price: '300',
      sku: 'EAU-15',
      barcode: '6001',
      packagings: [
        { name: 'Pack de 6', quantity: 6, barcode: '6006', price: '1700' },
      ],
    });
    const rice = await made.create(2, {
      name: 'Riz parfumé',
      price: '5000',
      sku: 'RIZ-5',
      categoryId: made.phones.id,
    });
    const soap = await made.create(3, {
      name: 'Savon',
      price: '250',
      brandId: made.samsung.id,
    });
    return { ...made, water, rice, soap };
  };

  // BizTrack: products.service.ts resolveScan, "product barcode or SKU, then variant".
  it('by a scanned barcode, which says which packaging, or by code in any letters', async () => {
    const made = await shelf();
    const find = (code: string) =>
      made.service.findItemByCode({ scope: SHOP, actor: cashier, code });
    expect(await find(' 6006 ')).toEqual({
      item: made.water,
      packaging: made.water.packagings[0],
    });
    expect(await find('6001')).toEqual({ item: made.water, packaging: null });
    expect(await find('riz-5')).toEqual({ item: made.rice, packaging: null });
    expect(await find('nothing')).toBeNull();
    expect(await find('   ')).toBeNull();
  });

  it('by name, code or barcode, a page at a time, active ones unless asked', async () => {
    const made = await shelf();
    const names = async (query: Record<string, unknown> = {}) =>
      (await made.service.listItems({ ...made.on, ...query })).map(
        (item) => item.name,
      );
    expect(await names()).toEqual([
      'Eau minérale 1,5 L',
      'Riz parfumé',
      'Savon',
    ]);
    expect(await names({ search: 'minerale' })).toEqual(['Eau minérale 1,5 L']);
    expect(await names({ search: 'riz-' })).toEqual(['Riz parfumé']);
    expect(await names({ search: '600' })).toEqual(['Eau minérale 1,5 L']);
    expect(await names({ categoryId: made.phones.id })).toEqual([
      'Riz parfumé',
    ]);
    expect(await names({ brandId: made.samsung.id })).toEqual(['Savon']);
    expect(await names({ limit: 2 })).toEqual([
      'Eau minérale 1,5 L',
      'Riz parfumé',
    ]);
    expect(
      await names({ after: { nameKey: 'riz parfume', id: made.rice.id } }),
    ).toEqual(['Savon']);
    await made.service.archiveItem({ ...made.on, itemId: made.soap.id });
    expect(await names()).toEqual(['Eau minérale 1,5 L', 'Riz parfumé']);
    expect(await names({ status: 'ARCHIVED' })).toEqual(['Savon']);
  });

  it('of one business are never found by another', async () => {
    const made = await shelf();
    const there = { scope: DEPOT, actor: owner };
    expect(
      await made.service.findItemByCode({ ...there, code: '6001' }),
    ).toBeNull();
    expect(await made.service.listItems(there)).toEqual([]);
    expect(
      await errorOf(() =>
        made.service.getItem({ ...there, itemId: made.water.id }),
      ),
    ).toBe(CATALOG_ERRORS.ITEM_NOT_FOUND);
  });
});

describe('changing an item', () => {
  it('saves what changed from the version a person saw, and records which fields', async () => {
    const made = await world();
    const rice = await made.create(1, { name: 'Riz', price: '5000' });
    const update = (version: number, changes: unknown) =>
      made.service.updateItem({
        ...made.on,
        itemId: rice.id,
        version,
        changes,
      });
    expect(await update(1, { price: '5500', cost: '4200' })).toMatchObject({
      item: { price: '5500', cost: '4200', version: 2 },
      changed: ['price', 'cost'],
    });
    expect(await errorOf(() => update(1, { price: '6000' }))).toBe(
      CATALOG_ERRORS.CHANGED_MEANWHILE,
    );
    expect(await update(2, { price: '5500' })).toMatchObject({ changed: [] });
    expect(made.audit.events.at(-1)).toEqual(
      expect.objectContaining({
        action: 'update',
        details: { changed: ['price', 'cost'] },
      }),
    );
    expect(JSON.stringify(made.audit.events)).not.toContain('5500');
  });

  it('keeps its unit while in use, and checks a new barcode against others', async () => {
    const made = await world();
    await made.create(1, { name: 'Eau', price: '300', barcode: '6001' });
    const rice = await made.create(2, { name: 'Riz', price: '5000' });
    made.usage.set(rice.id, true);
    expect(
      await errorOf(() =>
        made.service.updateItem({
          ...made.on,
          itemId: rice.id,
          version: 1,
          changes: { unitId: 'system:kilogram' },
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.ITEM_IN_USE} measure_fixed`);
    expect(
      await errorOf(() =>
        made.service.updateItem({
          ...made.on,
          itemId: rice.id,
          version: 1,
          changes: { barcode: '6001' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.BARCODE_TAKEN);
  });

  it('keeps a category or brand archived since, and refuses a new one archived', async () => {
    const made = await world();
    const phone = await made.create(1, {
      name: 'A15',
      price: '1',
      categoryId: made.phones.id,
      brandId: made.samsung.id,
    });
    await made.service.createCategory({
      ...made.on,
      categoryId: id(0x6002),
      fields: { name: 'Vieux' },
    });
    await made.service.archiveCategory({ ...made.on, categoryId: id(0x6002) });
    await made.service.archiveBrand({ ...made.on, brandId: made.samsung.id });
    expect(
      (
        await made.service.updateItem({
          ...made.on,
          itemId: phone.id,
          version: 1,
          changes: { price: '2' },
        })
      ).changed,
    ).toEqual(['price']);
    expect(
      await errorOf(() =>
        made.service.updateItem({
          ...made.on,
          itemId: phone.id,
          version: 2,
          changes: { categoryId: id(0x6002) },
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.ITEM_REFERENCE_INVALID} categoryId not_found`);
  });
});

describe('archiving and deleting items', () => {
  // BizTrack: catalog-usage.int-spec.ts, units, categories, brands and models in use.
  it('keeps units, categories, brands and models an item uses from being deleted', async () => {
    const made = await world();
    await made.service.createUnit({
      ...made.on,
      unitId: id(0x5001),
      fields: { name: 'Tas', kind: 'CUSTOM' },
    });
    const item = await made.create(1, {
      name: 'A15',
      price: '1',
      unitId: id(0x5001),
      categoryId: made.phones.id,
      brandId: made.samsung.id,
      modelId: made.a15.id,
    });
    expect(
      await errorOf(() =>
        made.service.deleteUnit({ ...made.on, unitId: id(0x5001) }),
      ),
    ).toBe(`${CATALOG_ERRORS.UNIT_IN_USE} delete`);
    expect(
      await errorOf(() =>
        made.service.deleteCategory({ ...made.on, categoryId: made.phones.id }),
      ),
    ).toBe(CATALOG_ERRORS.CATEGORY_IN_USE);
    expect(
      await errorOf(() =>
        made.service.deleteModel({ ...made.on, modelId: made.a15.id }),
      ),
    ).toBe(CATALOG_ERRORS.MODEL_IN_USE);
    expect(
      await errorOf(() =>
        made.service.deleteBrand({ ...made.on, brandId: made.samsung.id }),
      ),
    ).toBe(CATALOG_ERRORS.BRAND_IN_USE);
    // Even archived, the item still names them.
    await made.service.archiveItem({ ...made.on, itemId: item.id });
    expect(
      await errorOf(() =>
        made.service.deleteModel({ ...made.on, modelId: made.a15.id }),
      ),
    ).toBe(CATALOG_ERRORS.MODEL_IN_USE);
  });

  it('archives and restores, refuses changes while archived, and deletes only what nothing used', async () => {
    const made = await world();
    const rice = await made.create(1, { name: 'Riz', price: '5000' });
    const archived = await made.service.archiveItem({
      ...made.on,
      itemId: rice.id,
    });
    expect(archived).toMatchObject({ status: 'ARCHIVED', version: 2 });
    expect(
      await errorOf(() =>
        made.service.updateItem({
          ...made.on,
          itemId: rice.id,
          version: 2,
          changes: { price: '1' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.ITEM_ARCHIVED);
    await made.service.restoreItem({ ...made.on, itemId: rice.id });
    made.usage.set(rice.id, true);
    expect(
      await errorOf(() =>
        made.service.deleteItem({ ...made.on, itemId: rice.id }),
      ),
    ).toBe(`${CATALOG_ERRORS.ITEM_IN_USE} delete`);
    made.usage.set(rice.id, false);
    await made.service.deleteItem({ ...made.on, itemId: rice.id });
    expect(
      await errorOf(() =>
        made.service.getItem({ ...made.on, itemId: rice.id }),
      ),
    ).toBe(CATALOG_ERRORS.ITEM_NOT_FOUND);
    expect(made.audit.events.at(-1)).toMatchObject({
      action: 'delete',
      details: { sku: rice.sku },
    });
  });
});
