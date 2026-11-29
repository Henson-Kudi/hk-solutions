import { CATALOG_ERRORS } from '@hk/core/catalog/domain';
import { isDomainError } from '@hk/platform/universal';
import { CATALOG_USE_CASES, createCatalog } from './catalog';
import {
  CATALOG_PARITY_TRANSCRIPT,
  catalogRepositoryConformance,
  catalogRepositoryFailureConformance,
  runCatalogParityScenario,
} from './conformance';
import {
  createFakeCatalogGate,
  createInMemoryCatalogStore,
  createRecordingCatalogAudit,
  createTestCatalogUsage,
} from './in-memory';
import type { Actor, BusinessScope } from './ports';

/**
 * Units and categories, through their use cases. Cases ported from
 * BizTrack's unit-of-measures.service.spec.ts, categories.service.spec.ts
 * and the till's units.test.ts, adapted to ADR 0036. Every name and id here
 * is invented.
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
const stranger: Actor = { userId: id(0xa4), isOwner: false, permissions: [] };
const outsider: Actor = { userId: id(0xa5), isOwner: true, permissions: [] };

const world = () => {
  const store = createInMemoryCatalogStore();
  const audit = createRecordingCatalogAudit();
  const usage = createTestCatalogUsage();
  const service = createCatalog({
    ...store,
    usage,
    gate: createFakeCatalogGate({ refuse: [outsider.userId] }),
    audit,
  });
  const on = { scope: SHOP, actor: storekeeper };
  return { store, audit, usage, service, on };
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

describe('the in-memory storage', () => {
  for (const testCase of [
    ...catalogRepositoryConformance,
    ...catalogRepositoryFailureConformance,
  ]) {
    it(testCase.name, () => testCase.run(createInMemoryCatalogStore()));
  }

  it('answers what a till asks offline as every other storage does', async () => {
    expect(
      await runCatalogParityScenario(createInMemoryCatalogStore()),
    ).toEqual(CATALOG_PARITY_TRANSCRIPT);
  });
});

describe('the use cases', () => {
  it('read offline, and change only on the server', () => {
    const offline = Object.entries(CATALOG_USE_CASES)
      .filter(([, useCase]) => useCase.offline)
      .map(([name]) => name);
    expect(offline).toEqual(['listUnits', 'listCategories']);
  });

  it('are refused to whoever may not configure the catalog, and lists to whoever may not see it', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.service.createUnit({
          scope: SHOP,
          actor: cashier,
          unitId: id(0x5001),
          fields: { name: 'Tas', kind: 'CUSTOM' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.ACCESS_DENIED);
    expect(
      await errorOf(() =>
        made.service.createCategory({
          scope: SHOP,
          actor: cashier,
          categoryId: id(0x6001),
          fields: { name: 'Riz' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.ACCESS_DENIED);
    expect(
      await errorOf(() =>
        made.service.listUnits({ scope: SHOP, actor: stranger }),
      ),
    ).toBe(CATALOG_ERRORS.ACCESS_DENIED);
    expect(
      await errorOf(() =>
        made.service.listCategories({ scope: SHOP, actor: stranger }),
      ),
    ).toBe(CATALOG_ERRORS.ACCESS_DENIED);
    expect(
      (await made.service.listUnits({ scope: SHOP, actor: cashier })).length,
    ).toBeGreaterThan(0);
    expect(made.audit.events).toEqual([]);
  });

  it('are refused to someone the business does not let in, owner or not', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.service.listUnits({ scope: SHOP, actor: outsider }),
      ),
    ).toBe('TENANCY_NOT_A_MEMBER');
  });
});

describe('units', () => {
  // BizTrack: unit-of-measures.service.spec.ts, "lists system units and the business's own, defaults first".
  it('are the system units, then the business’s own by name, archived ones only when asked', async () => {
    const made = world();
    for (const [n, name] of [
      [1, 'Seau'],
      [2, 'bassine'],
      [3, 'Régime'],
    ] as const) {
      await made.service.createUnit({
        ...made.on,
        unitId: id(0x5000 + n),
        fields: { name, kind: 'CUSTOM' },
      });
    }
    await made.service.archiveUnit({ ...made.on, unitId: id(0x5001) });
    const names = (units: Awaited<ReturnType<typeof made.service.listUnits>>) =>
      units.map((unit) => (unit.system ? unit.id : unit.name));
    const listed = names(await made.service.listUnits(made.on));
    expect(listed.slice(0, 2)).toEqual(['system:piece', 'system:box']);
    expect(listed.slice(-2)).toEqual(['bassine', 'Régime']);
    expect(
      names(
        await made.service.listUnits({ ...made.on, includeArchived: true }),
      ).slice(-3),
    ).toEqual(['bassine', 'Régime', 'Seau']);
  });

  it('are created once by a command sent twice, and the audit trail says so once', async () => {
    const made = world();
    const create = () =>
      made.service.createUnit({
        ...made.on,
        unitId: id(0x5001),
        fields: { name: 'Tas', kind: 'weight' },
      });
    const first = await create();
    expect(first).toEqual({
      id: id(0x5001),
      name: 'Tas',
      abbreviation: null,
      kind: 'WEIGHT',
      fractional: true,
      status: 'ACTIVE',
      version: 1,
    });
    expect(await create()).toEqual(first);
    expect(made.audit.events).toEqual([
      {
        scope: SHOP,
        actorUserId: storekeeper.userId,
        action: 'create',
        entityType: 'core.unit',
        entityId: id(0x5001),
        details: { kind: 'WEIGHT', fractional: true },
      },
    ]);
    expect(
      await errorOf(() =>
        made.service.createUnit({
          ...made.on,
          unitId: id(0x5001),
          fields: { name: 'Autre', kind: 'CUSTOM' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.ID_TAKEN);
  });

  // BizTrack: unit-of-measures.service.spec.ts, "name uniqueness is per business".
  it('are named uniquely within the business, not across businesses', async () => {
    const made = world();
    await made.service.createUnit({
      ...made.on,
      unitId: id(0x5001),
      fields: { name: 'Tas', kind: 'CUSTOM' },
    });
    expect(
      await errorOf(() =>
        made.service.createUnit({
          ...made.on,
          unitId: id(0x5002),
          fields: { name: 'TAS', kind: 'CUSTOM' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.UNIT_NAME_TAKEN);
    await made.service.createUnit({
      scope: DEPOT,
      actor: owner,
      unitId: id(0x5003),
      fields: { name: 'Tas', kind: 'CUSTOM' },
    });
  });

  // BizTrack: unit-rules.test.ts and units.test.ts, "system units are immutable".
  it('of the system are never changed, archived or deleted by a business', async () => {
    const made = world();
    const on = { ...made.on, unitId: 'system:piece' };
    expect(
      await errorOf(() =>
        made.service.updateUnit({ ...on, version: 1, changes: { name: 'Pc' } }),
      ),
    ).toBe(CATALOG_ERRORS.UNIT_SYSTEM);
    expect(await errorOf(() => made.service.archiveUnit(on))).toBe(
      CATALOG_ERRORS.UNIT_SYSTEM,
    );
    expect(await errorOf(() => made.service.deleteUnit(on))).toBe(
      CATALOG_ERRORS.UNIT_SYSTEM,
    );
    expect(
      await errorOf(() =>
        made.service.createUnit({
          ...made.on,
          unitId: 'system:acre',
          fields: { name: 'Acre', kind: 'CUSTOM' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.UNIT_SYSTEM);
  });

  it('are changed from the version a person saw, and not over a change made since', async () => {
    const made = world();
    await made.service.createUnit({
      ...made.on,
      unitId: id(0x5001),
      fields: { name: 'Tas', kind: 'CUSTOM' },
    });
    const renamed = await made.service.updateUnit({
      ...made.on,
      unitId: id(0x5001),
      version: 1,
      changes: { name: 'Gros tas', abbreviation: 'gt' },
    });
    expect(renamed).toMatchObject({
      name: 'Gros tas',
      abbreviation: 'gt',
      version: 2,
    });
    expect(
      await errorOf(() =>
        made.service.updateUnit({
          ...made.on,
          unitId: id(0x5001),
          version: 1,
          changes: { name: 'Late' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.CHANGED_MEANWHILE);
    expect(made.audit.events.at(-1)).toMatchObject({
      action: 'update',
      details: { changed: ['name', 'abbreviation'] },
    });
  });

  it('change nothing, and record nothing, when nothing changes', async () => {
    const made = world();
    await made.service.createUnit({
      ...made.on,
      unitId: id(0x5001),
      fields: { name: 'Tas', kind: 'CUSTOM' },
    });
    const same = await made.service.updateUnit({
      ...made.on,
      unitId: id(0x5001),
      version: 1,
      changes: { name: 'Tas' },
    });
    expect(same.version).toBe(1);
    expect(made.audit.events).toHaveLength(1);
  });

  it('keep what they measure while items use them, and take a new name', async () => {
    const made = world();
    await made.service.createUnit({
      ...made.on,
      unitId: id(0x5001),
      fields: { name: 'Tas', kind: 'CUSTOM' },
    });
    made.usage.set(id(0x5001), true);
    expect(
      await errorOf(() =>
        made.service.updateUnit({
          ...made.on,
          unitId: id(0x5001),
          version: 1,
          changes: { fractional: true },
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.UNIT_IN_USE} measure_fixed`);
    expect(
      (
        await made.service.updateUnit({
          ...made.on,
          unitId: id(0x5001),
          version: 1,
          changes: { name: 'Pile' },
        })
      ).name,
    ).toBe('Pile');
  });

  it('may not take another unit’s name on a change', async () => {
    const made = world();
    await made.service.createUnit({
      ...made.on,
      unitId: id(0x5001),
      fields: { name: 'Tas', kind: 'CUSTOM' },
    });
    await made.service.createUnit({
      ...made.on,
      unitId: id(0x5002),
      fields: { name: 'Seau', kind: 'CUSTOM' },
    });
    expect(
      await errorOf(() =>
        made.service.updateUnit({
          ...made.on,
          unitId: id(0x5002),
          version: 1,
          changes: { name: 'tas' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.UNIT_NAME_TAKEN);
  });

  // BizTrack: unit-rules.test.ts, "refuses to delete a unit in use".
  it('are deleted only while nothing uses them; archived and restored otherwise', async () => {
    const made = world();
    await made.service.createUnit({
      ...made.on,
      unitId: id(0x5001),
      fields: { name: 'Tas', kind: 'CUSTOM' },
    });
    made.usage.set(id(0x5001), true);
    expect(
      await errorOf(() =>
        made.service.deleteUnit({ ...made.on, unitId: id(0x5001) }),
      ),
    ).toBe(`${CATALOG_ERRORS.UNIT_IN_USE} delete`);
    const archived = await made.service.archiveUnit({
      ...made.on,
      unitId: id(0x5001),
    });
    expect(archived).toMatchObject({ status: 'ARCHIVED', version: 2 });
    expect(
      await made.service.archiveUnit({ ...made.on, unitId: id(0x5001) }),
    ).toEqual(archived);
    expect(
      await errorOf(() =>
        made.service.updateUnit({
          ...made.on,
          unitId: id(0x5001),
          version: 2,
          changes: { name: 'X' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.UNIT_ARCHIVED);
    expect(
      (await made.service.restoreUnit({ ...made.on, unitId: id(0x5001) }))
        .status,
    ).toBe('ACTIVE');
    made.usage.set(id(0x5001), false);
    await made.service.deleteUnit({ ...made.on, unitId: id(0x5001) });
    expect(
      await errorOf(() =>
        made.service.deleteUnit({ ...made.on, unitId: id(0x5001) }),
      ),
    ).toBe(CATALOG_ERRORS.UNIT_NOT_FOUND);
    expect(
      made.audit.events.map(
        (event) => `${event.action}:${event.details['status'] ?? ''}`,
      ),
    ).toEqual(['create:', 'update:ARCHIVED', 'update:ACTIVE', 'delete:']);
  });

  it('are refused with a field that is not valid, before anything is read', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.service.createUnit({
          ...made.on,
          unitId: id(0x5001),
          fields: { name: '', kind: 'CUSTOM' },
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.FIELD_INVALID} name required`);
    expect(
      await errorOf(() =>
        made.service.createUnit({
          ...made.on,
          unitId: '',
          fields: { name: 'Tas', kind: 'CUSTOM' },
        }),
      ),
    ).toBe(`${CATALOG_ERRORS.FIELD_INVALID} unitId required`);
  });
});

describe('categories', () => {
  const grow = async () => {
    const made = world();
    const add = (n: number, name: string, parentId: string | null = null) =>
      made.service.createCategory({
        ...made.on,
        categoryId: id(0x6000 + n),
        fields: { name, parentId },
      });
    const food = await add(1, 'Vivres');
    const cereals = await add(2, 'Céréales', food.id);
    const rice = await add(3, 'Riz', cereals.id);
    const local = await add(4, 'Riz local', rice.id);
    const drinks = await add(5, 'Boissons');
    return { ...made, add, food, cereals, rice, local, drinks };
  };

  it('grow to any depth, and are listed by name for the client to build the tree', async () => {
    const made = await grow();
    expect(
      (await made.service.listCategories(made.on)).map((each) => each.name),
    ).toEqual(['Boissons', 'Céréales', 'Riz', 'Riz local', 'Vivres']);
  });

  it('are created once by a command sent twice', async () => {
    const made = await grow();
    expect(await made.add(5, 'Boissons')).toEqual(made.drinks);
    expect(await errorOf(() => made.add(5, 'Jus'))).toBe(
      CATALOG_ERRORS.ID_TAKEN,
    );
    expect(
      made.audit.events.filter((event) => event.entityId === made.drinks.id),
    ).toHaveLength(1);
  });

  it('are named uniquely under one parent', async () => {
    const made = await grow();
    expect(await errorOf(() => made.add(6, 'riz', made.cereals.id))).toBe(
      CATALOG_ERRORS.CATEGORY_NAME_TAKEN,
    );
    await made.add(7, 'Riz', made.drinks.id);
  });

  // BizTrack: catalog-rules.test.ts, "parent missing".
  it('are refused under a parent that is not there or is archived', async () => {
    const made = await grow();
    expect(await errorOf(() => made.add(6, 'Jus', id(0x6999)))).toBe(
      CATALOG_ERRORS.CATEGORY_PARENT_INVALID,
    );
    await made.service.archiveCategory({
      ...made.on,
      categoryId: made.drinks.id,
    });
    expect(await errorOf(() => made.add(6, 'Jus', made.drinks.id))).toBe(
      CATALOG_ERRORS.CATEGORY_PARENT_INVALID,
    );
  });

  it('move under another category, with all their sub-categories, but never under their own', async () => {
    const made = await grow();
    const moved = await made.service.moveCategory({
      ...made.on,
      categoryId: made.rice.id,
      version: 1,
      parentId: made.drinks.id,
    });
    expect(moved).toMatchObject({ parentId: made.drinks.id, version: 2 });
    // Boissons now holds Riz, which holds Riz local.
    expect(
      await errorOf(() =>
        made.service.moveCategory({
          ...made.on,
          categoryId: made.drinks.id,
          version: 1,
          parentId: made.local.id,
        }),
      ),
    ).toBe(CATALOG_ERRORS.CATEGORY_CYCLE);
    expect(made.audit.events.at(-1)).toMatchObject({
      details: {
        changed: ['parentId'],
        from: made.cereals.id,
        to: made.drinks.id,
      },
    });
  });

  it('move to the top, and not onto a name already there', async () => {
    const made = await grow();
    await made.add(6, 'Riz');
    expect(
      await errorOf(() =>
        made.service.moveCategory({
          ...made.on,
          categoryId: made.rice.id,
          version: 1,
          parentId: null,
        }),
      ),
    ).toBe(CATALOG_ERRORS.CATEGORY_NAME_TAKEN);
    expect(
      (
        await made.service.moveCategory({
          ...made.on,
          categoryId: made.local.id,
          version: 1,
          parentId: null,
        })
      ).parentId,
    ).toBeNull();
  });

  it('staying where they are, change nothing', async () => {
    const made = await grow();
    expect(
      await made.service.moveCategory({
        ...made.on,
        categoryId: made.rice.id,
        version: 1,
        parentId: made.cereals.id,
      }),
    ).toEqual(made.rice);
  });

  it('are renamed from the version a person saw', async () => {
    const made = await grow();
    const renamed = await made.service.updateCategory({
      ...made.on,
      categoryId: made.rice.id,
      version: 1,
      changes: { name: 'Riz blanc', description: 'Parfumé' },
    });
    expect(renamed).toMatchObject({
      name: 'Riz blanc',
      description: 'Parfumé',
      version: 2,
    });
    expect(
      await errorOf(() =>
        made.service.updateCategory({
          ...made.on,
          categoryId: made.rice.id,
          version: 1,
          changes: { name: 'X' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.CHANGED_MEANWHILE);
    // Its parent's name is not a sibling's: no clash.
    expect(
      (
        await made.service.updateCategory({
          ...made.on,
          categoryId: made.cereals.id,
          version: 1,
          changes: { name: 'vivres' },
        })
      ).name,
    ).toBe('vivres');
  });

  it('are archived once their sub-categories are, and restored only under an active parent', async () => {
    const made = await grow();
    const archive = (categoryId: string) =>
      made.service.archiveCategory({ ...made.on, categoryId });
    expect(await errorOf(() => archive(made.rice.id))).toBe(
      CATALOG_ERRORS.CATEGORY_HAS_CHILDREN,
    );
    await archive(made.local.id);
    await archive(made.rice.id);
    expect(
      await errorOf(() =>
        made.service.restoreCategory({ ...made.on, categoryId: made.local.id }),
      ),
    ).toBe(CATALOG_ERRORS.CATEGORY_PARENT_INVALID);
    await made.service.restoreCategory({
      ...made.on,
      categoryId: made.rice.id,
    });
    expect(
      (
        await made.service.restoreCategory({
          ...made.on,
          categoryId: made.local.id,
        })
      ).status,
    ).toBe('ACTIVE');
  });

  it('archived, are not edited or moved until restored', async () => {
    const made = await grow();
    await made.service.archiveCategory({
      ...made.on,
      categoryId: made.drinks.id,
    });
    expect(
      await errorOf(() =>
        made.service.updateCategory({
          ...made.on,
          categoryId: made.drinks.id,
          version: 2,
          changes: { name: 'X' },
        }),
      ),
    ).toBe(CATALOG_ERRORS.CATEGORY_ARCHIVED);
    expect(
      await errorOf(() =>
        made.service.moveCategory({
          ...made.on,
          categoryId: made.drinks.id,
          version: 2,
          parentId: made.food.id,
        }),
      ),
    ).toBe(CATALOG_ERRORS.CATEGORY_ARCHIVED);
    expect(
      (await made.service.listCategories(made.on)).map((each) => each.name),
    ).not.toContain('Boissons');
  });

  // BizTrack: catalog-rules.test.ts, "delete with children / with products / empty".
  it('are deleted only without sub-categories and while nothing uses them', async () => {
    const made = await grow();
    const remove = (categoryId: string) =>
      made.service.deleteCategory({ ...made.on, categoryId });
    expect(await errorOf(() => remove(made.rice.id))).toBe(
      CATALOG_ERRORS.CATEGORY_HAS_CHILDREN,
    );
    made.usage.set(made.local.id, true);
    expect(await errorOf(() => remove(made.local.id))).toBe(
      CATALOG_ERRORS.CATEGORY_IN_USE,
    );
    await remove(made.drinks.id);
    expect(await errorOf(() => remove(made.drinks.id))).toBe(
      CATALOG_ERRORS.CATEGORY_NOT_FOUND,
    );
    expect(made.audit.events.at(-1)).toMatchObject({
      action: 'delete',
      entityId: made.drinks.id,
    });
  });

  it('of one business are never seen by another', async () => {
    const made = await grow();
    expect(
      await made.service.listCategories({ scope: DEPOT, actor: owner }),
    ).toEqual([]);
    expect(
      await errorOf(() =>
        made.service.archiveCategory({
          scope: DEPOT,
          actor: owner,
          categoryId: made.rice.id,
        }),
      ),
    ).toBe(CATALOG_ERRORS.CATEGORY_NOT_FOUND);
  });
});
