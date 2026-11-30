import {
  CATALOG_ERRORS,
  type BusinessUnit,
  type Category,
} from '@hk/core/catalog/domain';
import {
  expectDomainError,
  expectEqual,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import { createCatalog, type UnitView } from './catalog';
import { createFakeCatalogGate, createTestCatalogUsage } from './in-memory';
import type {
  Actor,
  BusinessScope,
  CatalogRepository,
  CatalogUnitOfWork,
} from './ports';

/**
 * What every storage of the catalog must do, including keeping businesses
 * apart. Each adapter's test file runs these against itself. Every case
 * starts with empty storage.
 *
 * Every name and id here is invented.
 */
export interface CatalogStorageSubject {
  catalog: CatalogRepository;
  unitOfWork: CatalogUnitOfWork;
}

type CatalogCase = ConformanceCase<CatalogStorageSubject>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const TENANT = id(0xf001);
const A: BusinessScope = { tenantId: TENANT, businessId: id(0xb001) };
const B: BusinessScope = { tenantId: TENANT, businessId: id(0xb002) };
const C: BusinessScope = { tenantId: id(0xf002), businessId: id(0xb003) };
const OWNER: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };

const unit = (
  n: number,
  overrides: Partial<BusinessUnit> = {},
): BusinessUnit => ({
  id: id(0x5000 + n),
  name: `Unit ${n}`,
  abbreviation: null,
  kind: 'QUANTITY',
  fractional: false,
  status: 'ACTIVE',
  version: 1,
  ...overrides,
});

const category = (n: number, overrides: Partial<Category> = {}): Category => ({
  id: id(0x6000 + n),
  name: `Category ${n}`,
  description: null,
  parentId: null,
  status: 'ACTIVE',
  version: 1,
  ...overrides,
});

const inA = <T>(subject: CatalogStorageSubject, action: () => Promise<T>) =>
  subject.unitOfWork.tenant(A, action);

export const catalogRepositoryConformance: readonly CatalogCase[] = [
  {
    name: 'stores a unit and reads it back as it was, every field',
    run: async (subject) => {
      const carton = unit(1, {
        name: 'Carton «spécial»',
        abbreviation: 'ctn',
        kind: 'CUSTOM',
        fractional: true,
      });
      await inA(subject, () => subject.catalog.insertUnit(carton));
      await inA(subject, async () => {
        expectEqual(await subject.catalog.findUnit(carton.id), carton, 'found');
        expectEqual(await subject.catalog.findUnit(id(0x5999)), null, 'absent');
      });
    },
  },
  {
    name: 'lists units by name, without case or accents, then by id, archived ones included',
    run: async (subject) => {
      await inA(subject, async () => {
        await subject.catalog.insertUnit(unit(1, { name: 'sac' }));
        await subject.catalog.insertUnit(
          unit(2, { name: 'Botte', status: 'ARCHIVED' }),
        );
        await subject.catalog.insertUnit(unit(3, { name: 'Éponge' }));
      });
      await inA(subject, async () =>
        expectEqual(
          (await subject.catalog.listUnits()).map((each) => each.name),
          ['Botte', 'Éponge', 'sac'],
          'by name key',
        ),
      );
    },
  },
  {
    name: 'saves a unit at its next version, and refuses a change made from an older one',
    run: async (subject) => {
      const first = unit(1);
      await inA(subject, () => subject.catalog.insertUnit(first));
      const saved = await inA(subject, () =>
        subject.catalog.updateUnit({ ...first, name: 'Cuvette' }),
      );
      expectEqual(saved, { ...first, name: 'Cuvette', version: 2 }, 'saved');
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.catalog.updateUnit({ ...first, name: 'Late' }),
          ),
        CATALOG_ERRORS.CHANGED_MEANWHILE,
      );
      await inA(subject, async () =>
        expectEqual(
          (await subject.catalog.findUnit(first.id))?.name,
          'Cuvette',
          'kept',
        ),
      );
    },
  },
  {
    name: 'deletes a unit',
    run: async (subject) => {
      await inA(subject, () => subject.catalog.insertUnit(unit(1)));
      await inA(subject, () => subject.catalog.deleteUnit(unit(1).id));
      await inA(subject, async () =>
        expectEqual(await subject.catalog.listUnits(), [], 'gone'),
      );
    },
  },
  {
    name: 'stores a category tree and reads it back, by name then id',
    run: async (subject) => {
      const top = category(1, {
        name: 'Électronique',
        description: 'Tout «ça»',
      });
      const phones = category(2, { name: 'phones', parentId: top.id });
      const old = category(3, { name: 'Archive', status: 'ARCHIVED' });
      await inA(subject, async () => {
        await subject.catalog.insertCategory(top);
        await subject.catalog.insertCategory(phones);
        await subject.catalog.insertCategory(old);
      });
      await inA(subject, async () => {
        expectEqual(
          await subject.catalog.findCategory(phones.id),
          phones,
          'found',
        );
        expectEqual(
          await subject.catalog.listCategories(),
          [old, top, phones],
          'listed',
        );
      });
    },
  },
  {
    name: 'saves a category at its next version, and refuses a change made from an older one',
    run: async (subject) => {
      const first = category(1);
      await inA(subject, () => subject.catalog.insertCategory(first));
      await inA(subject, () =>
        subject.catalog.updateCategory({ ...first, name: 'Drinks' }),
      );
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.catalog.updateCategory({ ...first, name: 'Late' }),
          ),
        CATALOG_ERRORS.CHANGED_MEANWHILE,
      );
      await inA(subject, () => subject.catalog.deleteCategory(first.id));
      await inA(subject, async () =>
        expectEqual(await subject.catalog.listCategories(), [], 'deleted'),
      );
    },
  },
];

export const catalogRepositoryFailureConformance: readonly CatalogCase[] = [
  {
    name: 'one business never sees or changes another’s units and categories',
    run: async (subject) => {
      await inA(subject, async () => {
        await subject.catalog.insertUnit(unit(1));
        await subject.catalog.insertCategory(category(1));
      });
      for (const other of [B, C]) {
        await subject.unitOfWork.tenant(other, async () => {
          expectEqual(await subject.catalog.listUnits(), [], 'units');
          expectEqual(await subject.catalog.listCategories(), [], 'categories');
          expectEqual(await subject.catalog.findUnit(unit(1).id), null, 'unit');
          expectEqual(
            await subject.catalog.findCategory(category(1).id),
            null,
            'category',
          );
          await subject.catalog.deleteUnit(unit(1).id);
          await subject.catalog.deleteCategory(category(1).id);
        });
      }
      await inA(subject, async () => {
        expectEqual(
          (await subject.catalog.listUnits()).length,
          1,
          'still there',
        );
        expectEqual(
          (await subject.catalog.listCategories()).length,
          1,
          'still there',
        );
      });
    },
  },
  {
    name: 'refuses an id already in use, by this business or another',
    run: async (subject) => {
      await inA(subject, async () => {
        await subject.catalog.insertUnit(unit(1));
        await subject.catalog.insertCategory(category(1));
      });
      for (const scope of [A, B]) {
        await expectDomainError(
          () =>
            subject.unitOfWork.tenant(scope, () =>
              subject.catalog.insertUnit(unit(1)),
            ),
          CATALOG_ERRORS.ID_TAKEN,
        );
        await expectDomainError(
          () =>
            subject.unitOfWork.tenant(scope, () =>
              subject.catalog.insertCategory(category(1)),
            ),
          CATALOG_ERRORS.ID_TAKEN,
        );
      }
    },
  },
  {
    name: 'keeps nothing of a unit of work that fails',
    run: async (subject) => {
      await expectDomainError(
        () =>
          inA(subject, async () => {
            await subject.catalog.insertUnit(unit(1));
            await subject.catalog.insertCategory(category(1));
            await subject.catalog.insertUnit(unit(1));
          }),
        CATALOG_ERRORS.ID_TAKEN,
      );
      await inA(subject, async () => {
        expectEqual(await subject.catalog.listUnits(), [], 'no unit');
        expectEqual(await subject.catalog.listCategories(), [], 'no category');
      });
    },
  },
  {
    name: 'refuses a change to a unit or category of another business',
    run: async (subject) => {
      await inA(subject, async () => {
        await subject.catalog.insertUnit(unit(1));
        await subject.catalog.insertCategory(category(1));
      });
      await expectDomainError(
        () =>
          subject.unitOfWork.tenant(B, () =>
            subject.catalog.updateUnit({ ...unit(1), name: 'Taken over' }),
          ),
        CATALOG_ERRORS.CHANGED_MEANWHILE,
      );
      await expectDomainError(
        () =>
          subject.unitOfWork.tenant(B, () =>
            subject.catalog.updateCategory({
              ...category(1),
              name: 'Taken over',
            }),
          ),
        CATALOG_ERRORS.CHANGED_MEANWHILE,
      );
    },
  },
];

/**
 * What a till asks of the catalog offline, after the server made it. Run
 * on every storage, it must give CATALOG_PARITY_TRANSCRIPT: the answer on
 * a phone is the answer on the server.
 */
export const runCatalogParityScenario = async (
  subject: CatalogStorageSubject,
): Promise<string[]> => {
  const service = createCatalog({
    ...subject,
    usage: createTestCatalogUsage(),
    gate: createFakeCatalogGate(),
  });
  const on = { scope: A, actor: OWNER };
  const transcript: string[] = [];
  const showUnit = (each: UnitView): string =>
    each.system
      ? `${each.name.en}/${each.name.fr}${each.fractional ? ' (decimals)' : ''}`
      : `${each.name}${each.fractional ? ' (decimals)' : ''}`;

  await service.createUnit({
    ...on,
    unitId: id(0x5101),
    fields: { name: 'Régime', abbreviation: 'rég', kind: 'custom' },
  });
  await service.createUnit({
    ...on,
    unitId: id(0x5102),
    fields: { name: 'Tas', kind: 'WEIGHT' },
  });
  await service.archiveUnit({ ...on, unitId: id(0x5102) });
  transcript.push(
    `units: ${(await service.listUnits(on)).map(showUnit).join(', ')}`,
  );

  const food = await service.createCategory({
    ...on,
    categoryId: id(0x6101),
    fields: { name: 'Vivres' },
  });
  await service.createCategory({
    ...on,
    categoryId: id(0x6102),
    fields: { name: 'Céréales', parentId: food.id },
  });
  const rice = await service.createCategory({
    ...on,
    categoryId: id(0x6103),
    fields: { name: 'Riz', parentId: id(0x6102) },
  });
  const drinks = await service.createCategory({
    ...on,
    categoryId: id(0x6104),
    fields: { name: 'Boissons' },
  });
  await service.moveCategory({
    ...on,
    categoryId: rice.id,
    version: rice.version,
    parentId: food.id,
  });
  await service.archiveCategory({ ...on, categoryId: drinks.id });
  const names = new Map(
    (await service.listCategories({ ...on, includeArchived: true })).map(
      (each) => [each.id, each.name],
    ),
  );
  for (const each of await service.listCategories({
    ...on,
    includeArchived: true,
  })) {
    transcript.push(
      `category: ${each.name} under ${
        each.parentId === null ? 'top' : names.get(each.parentId)
      } | ${each.status} | v${each.version}`,
    );
  }
  return transcript;
};

/** What runCatalogParityScenario answers on every storage. */
export const CATALOG_PARITY_TRANSCRIPT: readonly string[] = [
  // The system units first, in their order, then the business's by name.
  'units: Piece/Pièce, Box/Boîte, Packet/Paquet, Bottle/Bouteille, Sachet/Sachet, Service/Prestation, Kilogram/Kilogramme (decimals), Gram/Gramme (decimals), Litre/Litre (decimals), Millilitre/Millilitre (decimals), Metre/Mètre (decimals), Régime',
  'category: Boissons under top | ARCHIVED | v2',
  'category: Céréales under Vivres | ACTIVE | v1',
  'category: Riz under Vivres | ACTIVE | v2',
  'category: Vivres under top | ACTIVE | v1',
];
