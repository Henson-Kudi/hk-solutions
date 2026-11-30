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
import type { Actor, BusinessScope } from './ports';
import { VARIANT_USE_CASES } from './variants';

/**
 * Variants and kits, through their use cases. Cases ported from BizTrack's
 * product-variants.service.spec.ts, product-variant-management.service.spec.ts,
 * catalog-usage.int-spec.ts and catalog-rules.test.ts, adapted to ADR 0039.
 * Every name, code and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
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

const world = async () => {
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
    profiles: createFixedCatalogProfiles(),
  });
  const on = { scope: SHOP, actor: storekeeper };
  await service.seedAttributes({ ...on, kind: 'electronics', language: 'fr' });
  const [colour, storage] = await service.listAttributes(on);
  if (!colour || !storage) throw new Error('the seed changed');
  const valueOf = (attribute: typeof colour, text: string) => {
    const found = attribute.values.find((each) => each.value === text);
    if (!found) throw new Error(`no ${text}`);
    return found.id;
  };
  const phone = await service.createItem({
    ...on,
    itemId: id(0x9001),
    fields: {
      name: 'Galaxy A15',
      price: '95000',
      sku: 'TEL-A15',
      serial: 'IMEI',
    },
  });
  audit.events.length = 0;
  return {
    store,
    audit,
    usage,
    service,
    on,
    colour,
    storage,
    phone,
    black: valueOf(colour, 'Noir'),
    blue: valueOf(colour, 'Bleu'),
    g128: valueOf(storage, '128 Go'),
    g256: valueOf(storage, '256 Go'),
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

describe('variant use cases', () => {
  it('list and preview offline, and change only on the server', () => {
    expect(
      Object.entries(VARIANT_USE_CASES)
        .filter(([, useCase]) => useCase.offline)
        .map(([name]) => name),
    ).toEqual(['listVariants', 'previewVariants']);
  });

  it('are refused to whoever may only look, except listing and previewing', async () => {
    const made = await world();
    const as = { scope: SHOP, actor: cashier, itemId: made.phone.id };
    const selections = [
      { attributeId: made.colour.id, valueIds: [made.black] },
    ];
    expect(
      await errorOf(() => made.service.createVariants({ ...as, selections })),
    ).toBe(CATALOG_ERRORS.ACCESS_DENIED);
    expect(
      await made.service.previewVariants({ ...as, selections }),
    ).toHaveLength(1);
    expect(await made.service.listVariants(as)).toEqual([]);
  });
});

describe('making variants', () => {
  // BizTrack: product-variants.service.spec.ts, "4 variants named … in group order"; "preview writes nothing".
  it('previews without making, then makes each combination with the item’s code and a number', async () => {
    const made = await world();
    const input = {
      ...made.on,
      itemId: made.phone.id,
      selections: [
        { attributeId: made.storage.id, valueIds: [made.g128, made.g256] },
        { attributeId: made.colour.id, valueIds: [made.black, made.blue] },
      ],
      overrides: [{ valueIds: [made.g256, made.blue], exclude: true }],
    };
    const preview = await made.service.previewVariants(input);
    expect(preview.map((each) => [each.name, each.excluded])).toEqual([
      ['Noir 128 Go', false],
      ['Noir 256 Go', false],
      ['Bleu 128 Go', false],
      ['Bleu 256 Go', true],
    ]);
    expect(
      await made.service.listVariants({ ...made.on, itemId: made.phone.id }),
    ).toEqual([]);
    const created = await made.service.createVariants(input);
    expect(created.map((each) => [each.code, each.name])).toEqual([
      ['TEL-A15/1', 'Noir 128 Go'],
      ['TEL-A15/2', 'Noir 256 Go'],
      ['TEL-A15/3', 'Bleu 128 Go'],
    ]);
    expect(made.audit.events).toEqual([
      expect.objectContaining({
        entityType: 'core.variant_set',
        details: { codes: ['TEL-A15/1', 'TEL-A15/2', 'TEL-A15/3'] },
      }),
    ]);
    // Asked again, makes nothing more; with the left-out one now in, makes it next.
    expect(await made.service.createVariants(input)).toEqual([]);
    const more = await made.service.createVariants({ ...input, overrides: [] });
    expect(more.map((each) => each.code)).toEqual(['TEL-A15/4']);
  });

  it('only for active goods', async () => {
    const made = await world();
    const service = await made.service.createItem({
      ...made.on,
      itemId: id(0x9002),
      fields: { name: 'Pose écran', kind: 'service', price: '2000' },
    });
    const selections = [
      { attributeId: made.colour.id, valueIds: [made.black] },
    ];
    expect(
      await errorOf(() =>
        made.service.createVariants({
          ...made.on,
          itemId: service.id,
          selections,
        }),
      ),
    ).toBe(CATALOG_ERRORS.VARIANTS_NOT_ALLOWED);
    await made.service.archiveItem({ ...made.on, itemId: made.phone.id });
    expect(
      await errorOf(() =>
        made.service.createVariants({
          ...made.on,
          itemId: made.phone.id,
          selections,
        }),
      ),
    ).toBe(CATALOG_ERRORS.ITEM_ARCHIVED);
  });
});

describe('one variant', () => {
  // BizTrack: product-variant-management.service.spec.ts.
  it('is added by its values or a name of its own, once per command, and not twice with the same values', async () => {
    const made = await world();
    const add = (n: number, fields: unknown) =>
      made.service.addVariant({
        ...made.on,
        itemId: made.phone.id,
        variantId: id(0x9100 + n),
        fields,
      });
    const black = await add(1, {
      values: [
        { attributeId: made.storage.id, valueId: made.g128 },
        { attributeId: made.colour.id, valueId: made.black },
      ],
      barcode: '8801',
      price: '96000',
    });
    expect(black).toMatchObject({
      code: 'TEL-A15/1',
      name: 'Noir 128 Go',
      barcode: '8801',
      price: '96000',
    });
    expect(
      await add(1, {
        values: [
          { attributeId: made.storage.id, valueId: made.g128 },
          { attributeId: made.colour.id, valueId: made.black },
        ],
      }),
    ).toEqual(black);
    expect(
      await errorOf(() =>
        add(2, {
          values: [
            { attributeId: made.colour.id, valueId: made.black },
            { attributeId: made.storage.id, valueId: made.g128 },
          ],
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.VARIANT_TAKEN} values`);
    const limited = await add(3, { name: 'Édition limitée' });
    expect(limited).toMatchObject({ code: 'TEL-A15/2', values: [] });
    expect(await errorOf(() => add(4, {}))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} name name_or_values_required`,
    );
    expect(
      await errorOf(() => add(5, { name: 'Autre', barcode: '8801' })),
    ).toBe(CATALOG_ERRORS.BARCODE_TAKEN);
  });

  it('is found by its barcode or code when scanned, with its item', async () => {
    const made = await world();
    const black = await made.service.addVariant({
      ...made.on,
      itemId: made.phone.id,
      variantId: id(0x9101),
      fields: { name: 'Noir', barcode: '8801' },
    });
    const find = (code: string) =>
      made.service.findItemByCode({ scope: SHOP, actor: cashier, code });
    expect(await find('8801')).toEqual({
      item: made.phone,
      packaging: null,
      variant: black,
    });
    expect(await find('tel-a15/1')).toEqual({
      item: made.phone,
      packaging: null,
      variant: black,
    });
    expect(await find('TEL-A15')).toEqual({
      item: made.phone,
      packaging: null,
    });
    expect(await find('TEL-A15/9')).toBeNull();
  });

  it('changes its name, barcode and price from the version a person saw', async () => {
    const made = await world();
    const add = (n: number, name: string) =>
      made.service.addVariant({
        ...made.on,
        itemId: made.phone.id,
        variantId: id(0x9100 + n),
        fields: { name },
      });
    const first = await add(1, 'Noir');
    await add(2, 'Bleu');
    const update = (version: number, changes: unknown) =>
      made.service.updateVariant({
        ...made.on,
        variantId: first.id,
        version,
        changes,
      });
    expect(await update(1, { price: '97000', barcode: '8802' })).toMatchObject({
      price: '97000',
      version: 2,
    });
    expect(await errorOf(() => update(1, { name: 'X' }))).toBe(
      CATALOG_ERRORS.CHANGED_MEANWHILE,
    );
    expect(await errorOf(() => update(2, { name: 'BLEU' }))).toBe(
      `${CATALOG_ERRORS.VARIANT_TAKEN} name`,
    );
    expect(await errorOf(() => update(2, { values: [] }))).toBe(
      `${CATALOG_ERRORS.ITEM_FIXED} values`,
    );
    await made.service.archiveVariant({ ...made.on, variantId: first.id });
    expect(await errorOf(() => update(3, { name: 'Y' }))).toBe(
      CATALOG_ERRORS.VARIANT_ARCHIVED,
    );
    expect(
      await made.service.listVariants({ ...made.on, itemId: made.phone.id }),
    ).toHaveLength(1);
    expect(
      await made.service.listVariants({
        ...made.on,
        itemId: made.phone.id,
        includeArchived: true,
      }),
    ).toHaveLength(2);
  });

  // BizTrack: catalog-usage.int-spec.ts, "group or option used by a variant → refused".
  it('keeps its attribute and value from being deleted, and is deleted only when unused', async () => {
    const made = await world();
    const black = await made.service.addVariant({
      ...made.on,
      itemId: made.phone.id,
      variantId: id(0x9101),
      fields: {
        values: [{ attributeId: made.colour.id, valueId: made.black }],
      },
    });
    expect(
      await errorOf(() =>
        made.service.deleteValue({ ...made.on, valueId: made.black }),
      ),
    ).toBe(CATALOG_ERRORS.VALUE_IN_USE);
    expect(
      await errorOf(() =>
        made.service.deleteAttribute({
          ...made.on,
          attributeId: made.colour.id,
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.ATTRIBUTE_IN_USE}`);
    made.usage.set(black.id, true);
    expect(
      await errorOf(() =>
        made.service.deleteVariant({ ...made.on, variantId: black.id }),
      ),
    ).toBe(CATALOG_ERRORS.VARIANT_IN_USE);
    expect(
      await errorOf(() =>
        made.service.deleteItem({ ...made.on, itemId: made.phone.id }),
      ),
    ).toBe(`${CATALOG_ERRORS.ITEM_IN_USE} delete`);
    made.usage.set(black.id, false);
    await made.service.deleteVariant({ ...made.on, variantId: black.id });
    await made.service.deleteValue({ ...made.on, valueId: made.black });
  });
});

describe('kits', () => {
  const shelf = async () => {
    const made = await world();
    const create = (n: number, fields: Record<string, unknown>) =>
      made.service.createItem({ ...made.on, itemId: id(0x9000 + n), fields });
    const bag = await create(2, { name: 'Sac', price: '3000' });
    const rice = await create(3, {
      name: 'Riz',
      price: '500',
      unitId: 'system:kilogram',
    });
    const black = await made.service.addVariant({
      ...made.on,
      itemId: made.phone.id,
      variantId: id(0x9101),
      fields: { name: 'Noir' },
    });
    return { ...made, create, bag, rice, black };
  };

  it('are made of parts, any of them a variant, in whole or weighed quantities', async () => {
    const made = await shelf();
    const kit = await made.create(10, {
      kind: 'kit',
      name: 'Pack rentrée',
      price: '99000',
      parts: [
        { itemId: made.phone.id, variantId: made.black.id, quantity: '1' },
        { itemId: made.bag.id, quantity: '2' },
        { itemId: made.rice.id, quantity: '0.5' },
      ],
    });
    expect(kit).toMatchObject({
      kind: 'kit',
      tracksStock: false,
      sku: expect.stringMatching(/^GEN-/),
    });
    expect(kit.parts).toHaveLength(3);
  });

  // BizTrack: catalog-rules.test.ts, the component checks; HK adds variants and whole quantities.
  it.each([
    [
      'a part not there',
      () => [{ itemId: id(0x9999), quantity: '1' }],
      'not_found',
    ],
    [
      'an item with variants, without one',
      (made: Awaited<ReturnType<typeof shelf>>) => [
        { itemId: made.phone.id, quantity: '1' },
      ],
      'variant_required',
    ],
    [
      'a variant of another item',
      (made: Awaited<ReturnType<typeof shelf>>) => [
        { itemId: made.bag.id, variantId: made.black.id, quantity: '1' },
      ],
      'variant_not_found',
    ],
    [
      'half a bag',
      (made: Awaited<ReturnType<typeof shelf>>) => [
        { itemId: made.bag.id, quantity: '0.5' },
      ],
      'whole_quantity',
    ],
    ['itself', () => [{ itemId: id(0x9000 + 10), quantity: '1' }], 'itself'],
  ])('are refused with %s', async (_what, parts, reason) => {
    const made = await shelf();
    expect(
      await errorOf(() =>
        made.create(10, {
          kind: 'kit',
          name: 'K',
          price: '1',
          parts: parts(made),
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.KIT_PART_INVALID} ${reason}`);
  });

  it('never contain another kit, nor a part archived when it is added', async () => {
    const made = await shelf();
    const inner = await made.create(10, {
      kind: 'kit',
      name: 'Mini',
      price: '1',
      parts: [{ itemId: made.bag.id, quantity: '1' }],
    });
    expect(
      await errorOf(() =>
        made.create(11, {
          kind: 'kit',
          name: 'K',
          price: '1',
          parts: [{ itemId: inner.id, quantity: '1' }],
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.KIT_PART_INVALID} kit_in_kit`);
    await made.service.archiveItem({ ...made.on, itemId: made.rice.id });
    expect(
      await errorOf(() =>
        made.create(12, {
          kind: 'kit',
          name: 'K2',
          price: '1',
          parts: [{ itemId: made.rice.id, quantity: '1' }],
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.KIT_PART_INVALID} archived`);
  });

  // Decided by Henson: a kit's recipe changes until it is sold.
  it('change their parts until sold, keep a part archived since, and keep their parts from being deleted', async () => {
    const made = await shelf();
    const kit = await made.create(10, {
      kind: 'kit',
      name: 'K',
      price: '5000',
      parts: [{ itemId: made.bag.id, quantity: '1' }],
    });
    await made.service.archiveItem({ ...made.on, itemId: made.bag.id });
    // The archived part stays; a price change is fine.
    expect(
      (
        await made.service.updateItem({
          ...made.on,
          itemId: kit.id,
          version: 1,
          changes: { price: '5500' },
        })
      ).changed,
    ).toEqual(['price']);
    expect(
      (
        await made.service.updateItem({
          ...made.on,
          itemId: kit.id,
          version: 2,
          changes: {
            parts: [
              { itemId: made.bag.id, quantity: '1' },
              { itemId: made.rice.id, quantity: '1' },
            ],
          },
        })
      ).changed,
    ).toEqual(['parts']);
    // A changed recipe is checked like a new one.
    expect(
      await errorOf(() =>
        made.service.updateItem({
          ...made.on,
          itemId: kit.id,
          version: 3,
          changes: { parts: [{ itemId: kit.id, quantity: '1' }] },
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.KIT_PART_INVALID} itself`);
    made.usage.set(kit.id, true);
    expect(
      await errorOf(() =>
        made.service.updateItem({
          ...made.on,
          itemId: kit.id,
          version: 3,
          changes: { parts: [{ itemId: made.rice.id, quantity: '2' }] },
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.ITEM_IN_USE} parts_fixed`);
    // A part of a kit is in use: not deleted.
    expect(
      await errorOf(() =>
        made.service.deleteItem({ ...made.on, itemId: made.rice.id }),
      ),
    ).toBe(`${CATALOG_ERRORS.ITEM_IN_USE} delete`);
  });

  it('keep a variant they name from being deleted', async () => {
    const made = await shelf();
    await made.create(10, {
      kind: 'kit',
      name: 'K',
      price: '1',
      parts: [
        { itemId: made.phone.id, variantId: made.black.id, quantity: '1' },
      ],
    });
    expect(
      await errorOf(() =>
        made.service.deleteVariant({ ...made.on, variantId: made.black.id }),
      ),
    ).toBe(CATALOG_ERRORS.VARIANT_IN_USE);
  });
});
