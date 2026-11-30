import {
  CATALOG_ERRORS,
  type Attribute,
  type AttributeValue,
  type Brand,
  type BusinessUnit,
  type Category,
  type Item,
  type Model,
  type Variant,
} from '@hk/core/catalog/domain';
import {
  expectDomainError,
  expectEqual,
  sequentialIds,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import { createCatalog, type UnitView } from './catalog';
import {
  createFakeCatalogGate,
  createFixedCatalogProfiles,
  createFixedPick,
  createTestCatalogUsage,
} from './in-memory';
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

const brand = (n: number, overrides: Partial<Brand> = {}): Brand => ({
  id: id(0x7000 + n),
  name: `Brand ${n}`,
  description: null,
  status: 'ACTIVE',
  version: 1,
  ...overrides,
});

const model = (
  n: number,
  brandId: string,
  overrides: Partial<Model> = {},
): Model => ({
  id: id(0x7100 + n),
  brandId,
  name: `Model ${n}`,
  status: 'ACTIVE',
  version: 1,
  ...overrides,
});

const attribute = (
  n: number,
  overrides: Partial<Attribute> = {},
): Attribute => ({
  id: id(0x8000 + n),
  name: `Attribute ${n}`,
  display: 'CHIPS',
  position: n,
  status: 'ACTIVE',
  version: 1,
  ...overrides,
});

const value = (
  n: number,
  attributeId: string,
  overrides: Partial<AttributeValue> = {},
): AttributeValue => ({
  id: id(0x8100 + n),
  attributeId,
  value: `Value ${n}`,
  colour: null,
  position: n,
  status: 'ACTIVE',
  version: 1,
  ...overrides,
});

const item = (n: number, overrides: Partial<Item> = {}): Item => ({
  id: id(0x9000 + n),
  kind: 'goods',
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
  status: 'ACTIVE',
  version: 1,
  ...overrides,
});

const variant = (
  n: number,
  itemId: string,
  overrides: Partial<Variant> = {},
): Variant => ({
  id: id(0x9500 + n),
  itemId,
  code: `ITEM-1/${n}`,
  name: `Variant ${n}`,
  values: [],
  barcode: null,
  price: null,
  cost: null,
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
  {
    name: 'stores brands and their models, reads them back by name, and deletes a brand with its models',
    run: async (subject) => {
      const samsung = brand(1, {
        name: 'Samsung',
        description: 'Téléphones «Galaxy»',
      });
      const apple = brand(2, { name: 'apple', status: 'ARCHIVED' });
      await inA(subject, async () => {
        await subject.catalog.insertBrand(samsung);
        await subject.catalog.insertBrand(apple);
        await subject.catalog.insertModel(
          model(1, samsung.id, { name: 'Galaxy A15' }),
        );
        await subject.catalog.insertModel(
          model(2, samsung.id, { name: 'A05' }),
        );
        await subject.catalog.insertModel(
          model(3, apple.id, { name: 'iPhone 15' }),
        );
      });
      await inA(subject, async () => {
        expectEqual(
          await subject.catalog.findBrand(samsung.id),
          samsung,
          'brand',
        );
        expectEqual(
          (await subject.catalog.listBrands()).map((each) => each.name),
          ['apple', 'Samsung'],
          'brands by name',
        );
        expectEqual(
          (await subject.catalog.listModels()).map((each) => each.name),
          ['A05', 'Galaxy A15', 'iPhone 15'],
          'models by name',
        );
        expectEqual(
          await subject.catalog.findModel(model(1, samsung.id).id),
          model(1, samsung.id, { name: 'Galaxy A15' }),
          'model',
        );
      });
      await inA(subject, () => subject.catalog.deleteBrand(samsung.id));
      await inA(subject, async () => {
        expectEqual(
          (await subject.catalog.listModels()).map((each) => each.name),
          ['iPhone 15'],
          'models left',
        );
        expectEqual(
          await subject.catalog.findBrand(samsung.id),
          null,
          'brand gone',
        );
      });
    },
  },
  {
    name: 'saves brands and models at their next version, and refuses a change made from an older one',
    run: async (subject) => {
      const first = brand(1);
      const one = model(1, first.id);
      await inA(subject, async () => {
        await subject.catalog.insertBrand(first);
        await subject.catalog.insertModel(one);
      });
      expectEqual(
        await inA(subject, () =>
          subject.catalog.updateBrand({ ...first, name: 'Tecno' }),
        ),
        { ...first, name: 'Tecno', version: 2 },
        'brand saved',
      );
      expectEqual(
        await inA(subject, () =>
          subject.catalog.updateModel({ ...one, name: 'Spark' }),
        ),
        { ...one, name: 'Spark', version: 2 },
        'model saved',
      );
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.catalog.updateBrand({ ...first, name: 'Late' }),
          ),
        CATALOG_ERRORS.CHANGED_MEANWHILE,
      );
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.catalog.updateModel({ ...one, name: 'Late' }),
          ),
        CATALOG_ERRORS.CHANGED_MEANWHILE,
      );
      await inA(subject, () => subject.catalog.deleteModel(one.id));
      await inA(subject, async () =>
        expectEqual(await subject.catalog.listModels(), [], 'model deleted'),
      );
    },
  },
  {
    name: 'stores attributes and values in their order, every field, and deletes an attribute with its values',
    run: async (subject) => {
      const colour = attribute(2, { name: 'Couleur', display: 'SWATCHES' });
      const size = attribute(1, { name: 'Taille' });
      const red = value(1, colour.id, { value: 'Rouge', colour: '#D32F2F' });
      const black = value(2, colour.id, {
        position: 0,
        value: 'Noir',
        colour: '#000000',
      });
      const small = value(3, size.id, {
        position: 0,
        value: 'S',
        status: 'ARCHIVED',
      });
      await inA(subject, async () => {
        for (const each of [colour, size])
          await subject.catalog.insertAttribute(each);
        for (const each of [red, black, small])
          await subject.catalog.insertValue(each);
      });
      await inA(subject, async () => {
        expectEqual(
          await subject.catalog.listAttributes(),
          [size, colour],
          'by position',
        );
        expectEqual(
          await subject.catalog.findAttribute(colour.id),
          colour,
          'attribute',
        );
        expectEqual(await subject.catalog.findValue(red.id), red, 'value');
        expectEqual(
          (await subject.catalog.listValues()).map((each) => each.value),
          // Taille's id sorts before Couleur's.
          ['S', 'Noir', 'Rouge'],
          'by attribute, then position',
        );
      });
      await inA(subject, () => subject.catalog.deleteAttribute(colour.id));
      await inA(subject, async () => {
        expectEqual(
          (await subject.catalog.listValues()).map((each) => each.value),
          ['S'],
          'values left',
        );
        expectEqual(
          (await subject.catalog.listAttributes()).map((each) => each.name),
          ['Taille'],
          'attributes left',
        );
      });
    },
  },
  {
    name: 'saves attributes and values at their next version, and refuses a change made from an older one',
    run: async (subject) => {
      const size = attribute(1);
      const small = value(1, size.id);
      await inA(subject, async () => {
        await subject.catalog.insertAttribute(size);
        await subject.catalog.insertValue(small);
      });
      expectEqual(
        await inA(subject, () =>
          subject.catalog.updateAttribute({ ...size, position: 4 }),
        ),
        { ...size, position: 4, version: 2 },
        'attribute saved',
      );
      expectEqual(
        await inA(subject, () =>
          subject.catalog.updateValue({ ...small, colour: '#FFFFFF' }),
        ),
        { ...small, colour: '#FFFFFF', version: 2 },
        'value saved',
      );
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.catalog.updateAttribute({ ...size, name: 'Late' }),
          ),
        CATALOG_ERRORS.CHANGED_MEANWHILE,
      );
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.catalog.updateValue({ ...small, value: 'Late' }),
          ),
        CATALOG_ERRORS.CHANGED_MEANWHILE,
      );
      await inA(subject, () => subject.catalog.deleteValue(small.id));
      await inA(subject, async () =>
        expectEqual(await subject.catalog.listValues(), [], 'value deleted'),
      );
    },
  },
  {
    name: 'keeps one link per category and attribute, changes whether it is required, and removes it',
    run: async (subject) => {
      const top = category(1);
      const size = attribute(1);
      const colour = attribute(2);
      await inA(subject, async () => {
        await subject.catalog.insertCategory(top);
        await subject.catalog.insertAttribute(size);
        await subject.catalog.insertAttribute(colour);
        await subject.catalog.saveLink({
          categoryId: top.id,
          attributeId: colour.id,
          required: true,
        });
        await subject.catalog.saveLink({
          categoryId: top.id,
          attributeId: size.id,
          required: true,
        });
        await subject.catalog.saveLink({
          categoryId: top.id,
          attributeId: size.id,
          required: false,
        });
      });
      await inA(subject, async () =>
        expectEqual(
          await subject.catalog.listLinks(),
          [
            { categoryId: top.id, attributeId: size.id, required: false },
            { categoryId: top.id, attributeId: colour.id, required: true },
          ],
          'one each, by category then attribute',
        ),
      );
      await inA(subject, () => subject.catalog.deleteLink(top.id, size.id));
      await inA(subject, async () =>
        expectEqual(
          await subject.catalog.listLinks(),
          [{ categoryId: top.id, attributeId: colour.id, required: true }],
          'removed',
        ),
      );
    },
  },
  {
    name: 'stores an item and reads it back as it was, every field, by id, code and barcode',
    run: async (subject) => {
      const top = category(1);
      const samsung = brand(1);
      const phone = item(1, {
        name: 'Téléphone «A15»',
        description: 'Double SIM',
        sku: 'TEL-A15',
        serial: 'IMEI',
        categoryId: top.id,
        brandId: samsung.id,
        modelId: model(1, samsung.id).id,
        barcode: '6001',
        price: '95000',
        cost: '80000',
        taxCode: 'VAT_EXEMPT',
        packagings: [
          { name: 'Carton', quantity: 10, barcode: '6010', price: '900000' },
          { name: 'Lot', quantity: 2, barcode: null, price: null },
        ],
      });
      await inA(subject, async () => {
        await subject.catalog.insertCategory(top);
        await subject.catalog.insertBrand(samsung);
        await subject.catalog.insertModel(model(1, samsung.id));
        await subject.catalog.insertItem(phone);
      });
      await inA(subject, async () => {
        expectEqual(await subject.catalog.findItem(phone.id), phone, 'by id');
        expectEqual(
          await subject.catalog.findItemBySku('TEL-A15'),
          phone,
          'by code',
        );
        expectEqual(
          await subject.catalog.findItemBySku('tel-a15'),
          null,
          'codes are kept in capitals',
        );
        expectEqual(
          await subject.catalog.findItemByBarcode('6001'),
          { item: phone, packaging: null },
          'by its barcode',
        );
        expectEqual(
          await subject.catalog.findItemByBarcode('6010'),
          { item: phone, packaging: phone.packagings[0] },
          'by a packaging’s barcode',
        );
        expectEqual(
          await subject.catalog.findItemByBarcode('6999'),
          null,
          'no such barcode',
        );
      });
      await inA(subject, () => subject.catalog.deleteItem(phone.id));
      await inA(subject, async () => {
        expectEqual(await subject.catalog.findItem(phone.id), null, 'deleted');
        expectEqual(
          await subject.catalog.findItemByBarcode('6010'),
          null,
          'its barcodes freed',
        );
      });
    },
  },
  {
    name: 'lists items by name then id, by status, category and brand, by words, code or barcode, a page at a time',
    run: async (subject) => {
      const top = category(1);
      const samsung = brand(1);
      await inA(subject, async () => {
        await subject.catalog.insertCategory(top);
        await subject.catalog.insertBrand(samsung);
        await subject.catalog.insertItem(
          item(1, { name: 'Savon', sku: 'SAV-1', brandId: samsung.id }),
        );
        await subject.catalog.insertItem(
          item(2, { name: 'Eau minérale', sku: 'EAU-1', barcode: '6001' }),
        );
        await subject.catalog.insertItem(
          item(3, { name: 'riz', sku: 'RIZ-1', categoryId: top.id }),
        );
        await subject.catalog.insertItem(
          item(4, { name: 'Ancien', sku: 'ANC-1', status: 'ARCHIVED' }),
        );
      });
      const names = (
        query: Partial<Parameters<CatalogRepository['listItems']>[0]> = {},
      ) =>
        inA(subject, async () =>
          (await subject.catalog.listItems({ limit: 50, ...query })).map(
            (each) => each.name,
          ),
        );
      expectEqual(
        await names(),
        ['Ancien', 'Eau minérale', 'riz', 'Savon'],
        'all, by name',
      );
      expectEqual(
        await names({ status: 'ACTIVE' }),
        ['Eau minérale', 'riz', 'Savon'],
        'active',
      );
      expectEqual(await names({ categoryId: top.id }), ['riz'], 'by category');
      expectEqual(await names({ brandId: samsung.id }), ['Savon'], 'by brand');
      expectEqual(
        await names({ search: 'MINERALE' }),
        ['Eau minérale'],
        'by words',
      );
      expectEqual(
        await names({ search: 'riz-' }),
        ['riz'],
        'by the start of a code',
      );
      expectEqual(
        await names({ search: '600' }),
        ['Eau minérale'],
        'by the start of a barcode',
      );
      expectEqual(
        await names({ limit: 2 }),
        ['Ancien', 'Eau minérale'],
        'a page',
      );
      expectEqual(
        await names({ after: { nameKey: 'eau minerale', id: item(2).id } }),
        ['riz', 'Savon'],
        'the next page',
      );
    },
  },
  {
    name: 'keeps an item’s code and every barcode unique in the business, archived items included',
    run: async (subject) => {
      await inA(subject, () =>
        subject.catalog.insertItem(
          item(1, {
            sku: 'EAU-1',
            barcode: '6001',
            status: 'ARCHIVED',
            packagings: [
              { name: 'Carton', quantity: 24, barcode: '6024', price: null },
            ],
          }),
        ),
      );
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.catalog.insertItem(item(2, { sku: 'EAU-1' })),
          ),
        CATALOG_ERRORS.SKU_TAKEN,
      );
      for (const clash of [
        { barcode: '6024' },
        {
          packagings: [
            { name: 'Pack', quantity: 6, barcode: '6001', price: null },
          ],
        },
      ]) {
        await expectDomainError(
          () => inA(subject, () => subject.catalog.insertItem(item(2, clash))),
          CATALOG_ERRORS.BARCODE_TAKEN,
        );
      }
      await inA(subject, () =>
        subject.catalog.insertItem(item(2, { barcode: '7001' })),
      );
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.catalog.updateItem(item(2, { barcode: '6001' })),
          ),
        CATALOG_ERRORS.BARCODE_TAKEN,
      );
    },
  },
  {
    name: 'saves an item at its next version, and refuses a change made from an older one',
    run: async (subject) => {
      const first = item(1, { barcode: '6001' });
      await inA(subject, () => subject.catalog.insertItem(first));
      const next = {
        ...first,
        price: '150',
        barcode: '6002',
        packagings: [
          { name: 'Carton', quantity: 24, barcode: '6024', price: '3000' },
        ],
      };
      expectEqual(
        await inA(subject, () => subject.catalog.updateItem(next)),
        { ...next, version: 2 },
        'saved',
      );
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.catalog.updateItem({ ...first, price: '1' }),
          ),
        CATALOG_ERRORS.CHANGED_MEANWHILE,
      );
      await inA(subject, async () => {
        expectEqual(
          await subject.catalog.findItemByBarcode('6001'),
          null,
          'the old barcode freed',
        );
        expectEqual(
          (await subject.catalog.findItemByBarcode('6024'))?.packaging?.name ??
            null,
          'Carton',
          'the new packaging found',
        );
      });
    },
  },
  {
    name: 'says whether any item, archived ones included, names a unit, category, brand or model',
    run: async (subject) => {
      const top = category(1);
      const samsung = brand(1);
      await inA(subject, async () => {
        await subject.catalog.insertCategory(top);
        await subject.catalog.insertBrand(samsung);
        await subject.catalog.insertModel(model(1, samsung.id));
        await subject.catalog.insertItem(
          item(1, {
            unitId: 'system:kilogram',
            categoryId: top.id,
            brandId: samsung.id,
            modelId: model(1, samsung.id).id,
            status: 'ARCHIVED',
          }),
        );
      });
      await inA(subject, async () => {
        for (const reference of [
          { unitId: 'system:kilogram' },
          { categoryId: top.id },
          { brandId: samsung.id },
          { modelId: model(1, samsung.id).id },
        ]) {
          expectEqual(
            await subject.catalog.itemsUsing(reference),
            true,
            JSON.stringify(reference),
          );
        }
        for (const reference of [
          { unitId: 'system:piece' },
          { categoryId: id(0x6999) },
          { brandId: id(0x7999) },
          { modelId: id(0x7199) },
        ]) {
          expectEqual(
            await subject.catalog.itemsUsing(reference),
            false,
            JSON.stringify(reference),
          );
        }
      });
    },
  },
  {
    name: 'stores variants and reads them back by number, every field, by id, code and barcode',
    run: async (subject) => {
      const size = attribute(1);
      const colour = attribute(2);
      const phone = item(1, { barcode: '6001' });
      const black = variant(2, phone.id, {
        name: 'Noir «128»',
        values: [
          { attributeId: size.id, valueId: value(1, size.id).id },
          { attributeId: colour.id, valueId: value(2, colour.id).id },
        ],
        barcode: '8802',
        price: '99000',
        cost: '80000',
      });
      const plain = variant(1, phone.id, { status: 'ARCHIVED' });
      await inA(subject, async () => {
        await subject.catalog.insertItem(phone);
        await subject.catalog.insertVariant(black);
        await subject.catalog.insertVariant(plain);
      });
      await inA(subject, async () => {
        expectEqual(
          await subject.catalog.findVariant(black.id),
          black,
          'by id',
        );
        expectEqual(
          await subject.catalog.listVariants(phone.id),
          [plain, black],
          'by number',
        );
        expectEqual(
          await subject.catalog.findVariantByCode('ITEM-1/2'),
          black,
          'by code',
        );
        expectEqual(
          await subject.catalog.findVariantByBarcode('8802'),
          black,
          'by barcode',
        );
        expectEqual(
          await subject.catalog.findVariantByBarcode('6001'),
          null,
          'an item’s barcode is not a variant’s',
        );
        expectEqual(
          await subject.catalog.findItemByBarcode('8802'),
          null,
          'nor a variant’s an item’s',
        );
        expectEqual(
          await subject.catalog.variantsUsing({ attributeId: size.id }),
          true,
          'its attribute',
        );
        expectEqual(
          await subject.catalog.variantsUsing({
            valueId: value(2, colour.id).id,
          }),
          true,
          'its value',
        );
        expectEqual(
          await subject.catalog.variantsUsing({
            valueId: value(9, colour.id).id,
          }),
          false,
          'another value',
        );
      });
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.catalog.insertVariant(
              variant(3, phone.id, { barcode: '6001' }),
            ),
          ),
        CATALOG_ERRORS.BARCODE_TAKEN,
      );
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.catalog.insertItem(item(2, { barcode: '8802' })),
          ),
        CATALOG_ERRORS.BARCODE_TAKEN,
      );
      expectEqual(
        await inA(subject, () =>
          subject.catalog.updateVariant({
            ...black,
            barcode: '8803',
            price: null,
          }),
        ),
        { ...black, barcode: '8803', price: null, version: 2 },
        'saved',
      );
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.catalog.updateVariant({ ...black, name: 'Late' }),
          ),
        CATALOG_ERRORS.CHANGED_MEANWHILE,
      );
      await inA(subject, async () => {
        expectEqual(
          await subject.catalog.findVariantByBarcode('8802'),
          null,
          'the old barcode freed',
        );
        await subject.catalog.deleteVariant(plain.id);
        expectEqual(
          (await subject.catalog.listVariants(phone.id)).length,
          1,
          'one deleted',
        );
        await subject.catalog.deleteItem(phone.id);
        expectEqual(
          await subject.catalog.listVariants(phone.id),
          [],
          'the rest go with their item',
        );
        expectEqual(
          await subject.catalog.findVariantByBarcode('8803'),
          null,
          'and their barcodes',
        );
      });
    },
  },
  {
    name: 'stores a kit’s parts in order and says which items and variants kits use',
    run: async (subject) => {
      const phone = item(1);
      const bag = item(2);
      const black = variant(1, phone.id);
      const kit = item(3, {
        kind: 'kit',
        tracksStock: false,
        parts: [
          { itemId: bag.id, variantId: null, quantity: '2' },
          { itemId: phone.id, variantId: black.id, quantity: '1' },
          { itemId: item(4).id, variantId: null, quantity: '0.5' },
        ],
      });
      await inA(subject, async () => {
        await subject.catalog.insertItem(phone);
        await subject.catalog.insertItem(bag);
        await subject.catalog.insertItem(item(4));
        await subject.catalog.insertVariant(black);
        await subject.catalog.insertItem(kit);
      });
      await inA(subject, async () => {
        expectEqual(
          await subject.catalog.findItem(kit.id),
          kit,
          'parts in order',
        );
        expectEqual(
          await subject.catalog.kitsUsing({ itemId: bag.id }),
          true,
          'a part',
        );
        expectEqual(
          await subject.catalog.kitsUsing({ variantId: black.id }),
          true,
          'a variant part',
        );
        expectEqual(
          await subject.catalog.kitsUsing({ itemId: kit.id }),
          false,
          'not a part',
        );
      });
      const changed = {
        ...kit,
        parts: [{ itemId: phone.id, variantId: black.id, quantity: '3' }],
      };
      expectEqual(
        await inA(subject, () => subject.catalog.updateItem(changed)),
        { ...changed, version: 2 },
        'new parts saved',
      );
      await inA(subject, async () => {
        expectEqual(
          await subject.catalog.kitsUsing({ itemId: bag.id }),
          false,
          'a part removed',
        );
        await subject.catalog.deleteItem(kit.id);
        expectEqual(
          await subject.catalog.kitsUsing({ variantId: black.id }),
          false,
          'parts go with the kit',
        );
      });
    },
  },
];

export const catalogRepositoryFailureConformance: readonly CatalogCase[] = [
  {
    name: 'one business never sees another’s variants or kit parts',
    run: async (subject) => {
      const phone = item(1);
      await inA(subject, async () => {
        await subject.catalog.insertItem(phone);
        await subject.catalog.insertVariant(
          variant(1, phone.id, { barcode: '8801' }),
        );
        await subject.catalog.insertItem(
          item(2, {
            kind: 'kit',
            tracksStock: false,
            parts: [{ itemId: phone.id, variantId: null, quantity: '1' }],
          }),
        );
      });
      await subject.unitOfWork.tenant(B, async () => {
        expectEqual(
          await subject.catalog.listVariants(phone.id),
          [],
          'variants',
        );
        expectEqual(
          await subject.catalog.findVariant(variant(1, phone.id).id),
          null,
          'by id',
        );
        expectEqual(
          await subject.catalog.findVariantByCode('ITEM-1/1'),
          null,
          'by code',
        );
        expectEqual(
          await subject.catalog.findVariantByBarcode('8801'),
          null,
          'by barcode',
        );
        expectEqual(
          await subject.catalog.kitsUsing({ itemId: phone.id }),
          false,
          'kits',
        );
        await subject.catalog.deleteVariant(variant(1, phone.id).id);
      });
      await inA(subject, async () =>
        expectEqual(
          (await subject.catalog.listVariants(phone.id)).length,
          1,
          'still there',
        ),
      );
    },
  },
  {
    name: 'one business never sees another’s items, and may use the same codes and barcodes',
    run: async (subject) => {
      const water = item(1, {
        sku: 'EAU-1',
        barcode: '6001',
        packagings: [
          { name: 'Carton', quantity: 24, barcode: '6024', price: null },
        ],
      });
      await inA(subject, () => subject.catalog.insertItem(water));
      for (const other of [B, C]) {
        await subject.unitOfWork.tenant(other, async () => {
          expectEqual(await subject.catalog.findItem(water.id), null, 'by id');
          expectEqual(
            await subject.catalog.findItemBySku('EAU-1'),
            null,
            'by code',
          );
          expectEqual(
            await subject.catalog.findItemByBarcode('6024'),
            null,
            'by barcode',
          );
          expectEqual(
            await subject.catalog.listItems({ limit: 50 }),
            [],
            'listed',
          );
          expectEqual(
            await subject.catalog.itemsUsing({ unitId: 'system:piece' }),
            false,
            'in use',
          );
          await subject.catalog.deleteItem(water.id);
        });
      }
      await subject.unitOfWork.tenant(B, () =>
        subject.catalog.insertItem(item(2, { sku: 'EAU-1', barcode: '6001' })),
      );
      await inA(subject, async () =>
        expectEqual(
          await subject.catalog.findItem(water.id),
          water,
          'still there',
        ),
      );
      await expectDomainError(
        () =>
          subject.unitOfWork.tenant(B, () =>
            subject.catalog.insertItem(item(1)),
          ),
        CATALOG_ERRORS.ID_TAKEN,
      );
    },
  },
  {
    name: 'one business never sees or changes another’s brands, models, attributes, values or links',
    run: async (subject) => {
      const top = category(1);
      const samsung = brand(1);
      const size = attribute(1);
      await inA(subject, async () => {
        await subject.catalog.insertCategory(top);
        await subject.catalog.insertBrand(samsung);
        await subject.catalog.insertModel(model(1, samsung.id));
        await subject.catalog.insertAttribute(size);
        await subject.catalog.insertValue(value(1, size.id));
        await subject.catalog.saveLink({
          categoryId: top.id,
          attributeId: size.id,
          required: true,
        });
      });
      for (const other of [B, C]) {
        await subject.unitOfWork.tenant(other, async () => {
          expectEqual(await subject.catalog.listBrands(), [], 'brands');
          expectEqual(await subject.catalog.listModels(), [], 'models');
          expectEqual(await subject.catalog.listAttributes(), [], 'attributes');
          expectEqual(await subject.catalog.listValues(), [], 'values');
          expectEqual(await subject.catalog.listLinks(), [], 'links');
          expectEqual(
            await subject.catalog.findBrand(samsung.id),
            null,
            'brand',
          );
          expectEqual(
            await subject.catalog.findModel(model(1, samsung.id).id),
            null,
            'model',
          );
          expectEqual(
            await subject.catalog.findAttribute(size.id),
            null,
            'attribute',
          );
          expectEqual(
            await subject.catalog.findValue(value(1, size.id).id),
            null,
            'value',
          );
          await subject.catalog.deleteBrand(samsung.id);
          await subject.catalog.deleteAttribute(size.id);
          await subject.catalog.deleteLink(top.id, size.id);
        });
      }
      await inA(subject, async () => {
        expectEqual(
          (await subject.catalog.listModels()).length,
          1,
          'model kept',
        );
        expectEqual(
          (await subject.catalog.listValues()).length,
          1,
          'value kept',
        );
        expectEqual((await subject.catalog.listLinks()).length, 1, 'link kept');
      });
    },
  },
  {
    name: 'refuses a brand, model, attribute or value id already in use, by this business or another',
    run: async (subject) => {
      const samsung = brand(1);
      const size = attribute(1);
      await inA(subject, async () => {
        await subject.catalog.insertBrand(samsung);
        await subject.catalog.insertModel(model(1, samsung.id));
        await subject.catalog.insertAttribute(size);
        await subject.catalog.insertValue(value(1, size.id));
      });
      for (const scope of [A, B]) {
        for (const insert of [
          () => subject.catalog.insertBrand(samsung),
          () => subject.catalog.insertModel(model(1, samsung.id)),
          () => subject.catalog.insertAttribute(size),
          () => subject.catalog.insertValue(value(1, size.id)),
        ]) {
          await expectDomainError(
            () => subject.unitOfWork.tenant(scope, insert),
            CATALOG_ERRORS.ID_TAKEN,
          );
        }
      }
    },
  },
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
    profiles: createFixedCatalogProfiles(),
    pick: createFixedPick(),
    // The same ids on every storage, so the answers are the same.
    newId: sequentialIds(0x9),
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
  const samsung = await service.createBrand({
    ...on,
    brandId: id(0x7101),
    fields: { name: 'Samsung' },
  });
  await service.createModel({
    ...on,
    modelId: id(0x7201),
    brandId: samsung.id,
    name: 'Galaxy A15',
  });
  await service.createModel({
    ...on,
    modelId: id(0x7202),
    brandId: samsung.id,
    name: 'A05',
  });
  const itel = await service.createBrand({
    ...on,
    brandId: id(0x7102),
    fields: { name: 'itel' },
  });
  await service.archiveBrand({ ...on, brandId: itel.id });
  for (const each of await service.listBrands(on)) {
    transcript.push(
      `brand: ${each.name} | ${each.models.map((one) => one.name).join(', ')}`,
    );
  }

  await service.seedAttributes({ ...on, kind: 'clothing', language: 'fr' });
  const attributes = await service.listAttributes(on);
  const [size, colour] = attributes;
  if (!size || !colour) throw new Error('the seed changed');
  await service.reorderAttributes({ ...on, order: [colour.id, size.id] });
  await service.linkAttribute({
    ...on,
    categoryId: rice.id,
    attributeId: size.id,
    required: false,
  });
  for (const each of await service.listAttributes(on)) {
    transcript.push(
      `attribute: ${each.name} (${each.display}) | ${each.values
        .map((one) =>
          one.colour === null ? one.value : `${one.value} ${one.colour}`,
        )
        .join(', ')} | links ${each.links.length}`,
    );
  }
  const water = await service.createItem({
    ...on,
    itemId: id(0x9101),
    fields: {
      name: 'Eau minérale',
      price: '300',
      categoryId: food.id,
      barcode: '6001',
      packagings: [
        { name: 'Pack de 6', quantity: 6, barcode: '6006', price: '1700' },
      ],
    },
  });
  await service.createItem({
    ...on,
    itemId: id(0x9102),
    fields: {
      name: 'Installation',
      kind: 'service',
      price: '2000',
      sku: 'svc-1',
    },
  });
  const scanned = await service.findItemByCode({ ...on, code: '6006' });
  transcript.push(
    `scanned 6006: ${scanned?.item.name} | ${scanned?.packaging?.name} of ${scanned?.packaging?.quantity} at ${scanned?.packaging?.price}`,
  );
  for (const each of await service.listItems(on)) {
    transcript.push(
      `item: ${each.name} | ${each.sku} | ${each.kind} | ${each.unitId} | ${each.price} ${each.taxCode} | stock ${each.tracksStock} | v${each.version}`,
    );
  }
  transcript.push(`water's code: ${water.sku}`);
  const pack = await service.addVariant({
    ...on,
    itemId: water.id,
    variantId: id(0x9201),
    fields: { name: 'Pétillante', barcode: '6100', price: '350' },
  });
  const basket = await service.createItem({
    ...on,
    itemId: id(0x9103),
    fields: {
      kind: 'kit',
      name: 'Panier',
      price: '2500',
      parts: [{ itemId: water.id, variantId: pack.id, quantity: '6' }],
    },
  });
  const scannedVariant = await service.findItemByCode({ ...on, code: '6100' });
  transcript.push(
    `scanned 6100: ${scannedVariant?.item.name} | ${scannedVariant?.variant?.code} ${scannedVariant?.variant?.name} at ${scannedVariant?.variant?.price}`,
  );
  transcript.push(
    `kit: ${basket.name} | ${basket.sku} | stock ${basket.tracksStock} | ${basket.parts
      .map(
        (part) =>
          `${part.quantity} × ${part.variantId === pack.id ? pack.code : part.itemId}`,
      )
      .join(', ')}`,
  );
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
  // An archived brand is left out.
  'brand: Samsung | A05, Galaxy A15',
  // A clothes shop starts with Taille and Couleur, in French; put Couleur first.
  'attribute: Couleur (SWATCHES) | Noir #000000, Blanc #FFFFFF, Gris #808080, Rouge #D32F2F, Bleu #1976D2, Vert #388E3C, Or #C9A227, Rose #E91E63 | links 0',
  'attribute: Taille (CHIPS) | XS, S, M, L, XL, XXL | links 1',
  // A scanned packaging barcode says which packaging, and its own price.
  'scanned 6006: Eau minérale | Pack de 6 of 6 at 1700',
  'item: Eau minérale | VIV-ABCDEF | goods | system:piece | 300 VAT_STD | stock true | v1',
  // A service is never stocked; its code is kept in capitals.
  'item: Installation | SVC-1 | service | system:service | 2000 VAT_STD | stock false | v1',
  // Made up from "Vivres".
  "water's code: VIV-ABCDEF",
  // A variant's barcode says which variant; its code is the item's and a number.
  'scanned 6100: Eau minérale | VIV-ABCDEF/1 Pétillante at 350',
  'kit: Panier | GEN-GABCDE | stock false | 6 × VIV-ABCDEF/1',
];
