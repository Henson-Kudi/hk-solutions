import {
  CATALOG_ERRORS,
  judgeAttributeDelete,
  judgeAttributeName,
  judgeBrandDelete,
  judgeBrandName,
  judgeEditable,
  judgeModelBrand,
  judgeModelDelete,
  judgeModelName,
  judgeValue,
  judgeValueAttribute,
  judgeValueDelete,
  nextPosition,
  parseAttributeFields,
  parseAttributePatch,
  parseBrandFields,
  parseBrandPatch,
  parseModelName,
  parseValueFields,
  parseValuePatch,
  planAttributeSeed,
  planOrder,
  type Attribute,
  type AttributeLink,
  type AttributeValue,
  type Brand,
  type CatalogStatus,
  type Model,
} from '@hk/core/catalog/domain';
import {
  CATALOG_PERMISSIONS,
  byNameKey,
  changedMeanwhile,
  failure,
  idOf,
  shown,
  valueOf,
  type CatalogKit,
  type InBusiness,
} from './kit';
import type { CatalogRepository, CatalogUsage } from './ports';

/**
 * Brands, models, attributes and their values (ADR 0037). Lists work
 * offline; every change needs the server and `catalog:configure`.
 */

export const BRAND_ATTRIBUTE_USE_CASES = {
  listBrands: { name: 'core.catalog.list_brands', offline: true },
  createBrand: { name: 'core.catalog.create_brand', offline: false },
  updateBrand: { name: 'core.catalog.update_brand', offline: false },
  archiveBrand: { name: 'core.catalog.archive_brand', offline: false },
  restoreBrand: { name: 'core.catalog.restore_brand', offline: false },
  deleteBrand: { name: 'core.catalog.delete_brand', offline: false },
  createModel: { name: 'core.catalog.create_model', offline: false },
  renameModel: { name: 'core.catalog.rename_model', offline: false },
  archiveModel: { name: 'core.catalog.archive_model', offline: false },
  restoreModel: { name: 'core.catalog.restore_model', offline: false },
  deleteModel: { name: 'core.catalog.delete_model', offline: false },
  listAttributes: { name: 'core.catalog.list_attributes', offline: true },
  createAttribute: { name: 'core.catalog.create_attribute', offline: false },
  updateAttribute: { name: 'core.catalog.update_attribute', offline: false },
  reorderAttributes: {
    name: 'core.catalog.reorder_attributes',
    offline: false,
  },
  archiveAttribute: { name: 'core.catalog.archive_attribute', offline: false },
  restoreAttribute: { name: 'core.catalog.restore_attribute', offline: false },
  deleteAttribute: { name: 'core.catalog.delete_attribute', offline: false },
  createValue: { name: 'core.catalog.create_value', offline: false },
  updateValue: { name: 'core.catalog.update_value', offline: false },
  reorderValues: { name: 'core.catalog.reorder_values', offline: false },
  archiveValue: { name: 'core.catalog.archive_value', offline: false },
  restoreValue: { name: 'core.catalog.restore_value', offline: false },
  deleteValue: { name: 'core.catalog.delete_value', offline: false },
  linkAttribute: { name: 'core.catalog.link_attribute', offline: false },
  unlinkAttribute: { name: 'core.catalog.unlink_attribute', offline: false },
  seedAttributes: { name: 'core.catalog.seed_attributes', offline: false },
} as const;

/** A brand with its models, as a person sees them. */
export interface BrandView extends Brand {
  models: Model[];
}

/** An attribute with its values and the categories it is linked to. */
export interface AttributeView extends Attribute {
  values: AttributeValue[];
  links: AttributeLink[];
}

type WithId<Key extends string> = InBusiness & Record<Key, string>;
type Versioned<Key extends string> = WithId<Key> & { version: number };

export interface BrandAttributeService {
  /** Brands by name, each with its models by name. Archived ones only when asked. */
  listBrands(
    input: InBusiness & { includeArchived?: boolean },
  ): Promise<BrandView[]>;
  /** `brandId` is made by the caller, so a command sent twice creates one brand. */
  createBrand(input: WithId<'brandId'> & { fields: unknown }): Promise<Brand>;
  updateBrand(
    input: Versioned<'brandId'> & { changes: unknown },
  ): Promise<Brand>;
  /** Its models are hidden with it, and come back with it. */
  archiveBrand(input: WithId<'brandId'>): Promise<Brand>;
  restoreBrand(input: WithId<'brandId'>): Promise<Brand>;
  /** With its models, only when items use neither. */
  deleteBrand(input: WithId<'brandId'>): Promise<void>;
  createModel(
    input: WithId<'modelId'> & { brandId: string; name: unknown },
  ): Promise<Model>;
  renameModel(input: Versioned<'modelId'> & { name: unknown }): Promise<Model>;
  archiveModel(input: WithId<'modelId'>): Promise<Model>;
  restoreModel(input: WithId<'modelId'>): Promise<Model>;
  deleteModel(input: WithId<'modelId'>): Promise<void>;

  /** Attributes in their order, each with its values in order and its links. */
  listAttributes(
    input: InBusiness & { includeArchived?: boolean },
  ): Promise<AttributeView[]>;
  /** Added at the end. */
  createAttribute(
    input: WithId<'attributeId'> & { fields: unknown },
  ): Promise<Attribute>;
  updateAttribute(
    input: Versioned<'attributeId'> & { changes: unknown },
  ): Promise<Attribute>;
  /** Every attribute's id, in the order wanted. */
  reorderAttributes(
    input: InBusiness & { order: unknown },
  ): Promise<Attribute[]>;
  archiveAttribute(input: WithId<'attributeId'>): Promise<Attribute>;
  restoreAttribute(input: WithId<'attributeId'>): Promise<Attribute>;
  /** With its values, only when no variant uses it and no category is linked to it. */
  deleteAttribute(input: WithId<'attributeId'>): Promise<void>;
  /** Added at the end of the attribute's values. */
  createValue(
    input: WithId<'valueId'> & { attributeId: string; fields: unknown },
  ): Promise<AttributeValue>;
  updateValue(
    input: Versioned<'valueId'> & { changes: unknown },
  ): Promise<AttributeValue>;
  /** Every value's id of the attribute, in the order wanted. */
  reorderValues(
    input: WithId<'attributeId'> & { order: unknown },
  ): Promise<AttributeValue[]>;
  archiveValue(input: WithId<'valueId'>): Promise<AttributeValue>;
  restoreValue(input: WithId<'valueId'>): Promise<AttributeValue>;
  deleteValue(input: WithId<'valueId'>): Promise<void>;
  /** Offers the attribute first for items of the category; or changes whether it is required. */
  linkAttribute(
    input: InBusiness & {
      categoryId: string;
      attributeId: string;
      required?: boolean;
    },
  ): Promise<AttributeLink>;
  unlinkAttribute(
    input: InBusiness & { categoryId: string; attributeId: string },
  ): Promise<void>;
  /**
   * Gives a business with no attributes those that fit what it sells, in
   * its language (onboarding, row 4.3). Nothing when it has some already.
   */
  seedAttributes(
    input: InBusiness & { kind: unknown; language: unknown },
  ): Promise<{ created: number }>;
}

export const createBrandAttributeUseCases = (
  options: {
    catalog: CatalogRepository;
    usage: CatalogUsage;
    /** Makes ids for seeded attributes and values: a UUID v7 generator in production. */
    newId?: () => string;
  },
  kit: CatalogKit,
): BrandAttributeService => {
  const { catalog, usage } = options;
  const { within, record } = kit;
  const configure = CATALOG_PERMISSIONS.configure;

  const notFound = (code: string, what: string) =>
    failure(code, `The ${what} was not found.`, 'not-found');

  const must = <T>(found: T | null, code: string, what: string): T => {
    if (found === null) throw notFound(code, what);
    return found;
  };
  const brandOf = async (brandId: unknown): Promise<Brand> =>
    must(
      await catalog.findBrand(idOf('brandId', brandId)),
      CATALOG_ERRORS.BRAND_NOT_FOUND,
      'brand',
    );
  const modelOf = async (modelId: unknown): Promise<Model> =>
    must(
      await catalog.findModel(idOf('modelId', modelId)),
      CATALOG_ERRORS.MODEL_NOT_FOUND,
      'model',
    );
  const attributeOf = async (attributeId: unknown): Promise<Attribute> =>
    must(
      await catalog.findAttribute(idOf('attributeId', attributeId)),
      CATALOG_ERRORS.ATTRIBUTE_NOT_FOUND,
      'attribute',
    );
  const valueRecordOf = async (valueId: unknown): Promise<AttributeValue> =>
    must(
      await catalog.findValue(idOf('valueId', valueId)),
      CATALOG_ERRORS.VALUE_NOT_FOUND,
      'value',
    );

  const archived = {
    brand: {
      code: CATALOG_ERRORS.BRAND_ARCHIVED,
      message: 'An archived brand is not edited.',
    },
    model: {
      code: CATALOG_ERRORS.MODEL_ARCHIVED,
      message: 'An archived model is not edited.',
    },
    attribute: {
      code: CATALOG_ERRORS.ATTRIBUTE_ARCHIVED,
      message: 'An archived attribute is not edited.',
    },
    value: {
      code: CATALOG_ERRORS.VALUE_ARCHIVED,
      message: 'An archived value is not edited.',
    },
  };

  /** A record as it was edited from `version`: active, and not changed since. */
  const editable = (
    current: { status: CatalogStatus; version: number },
    version: number,
    rule: { code: string; message: string },
  ): void => {
    valueOf(judgeEditable(current.status, rule));
    if (current.version !== version) throw changedMeanwhile();
  };

  const idTaken = (what: string) =>
    failure(
      CATALOG_ERRORS.ID_TAKEN,
      `Another ${what} has this id.`,
      'conflict',
    );

  const statusChange = (to: CatalogStatus) => ({
    changed: ['status'],
    status: to,
  });

  /** Which of a patch's fields differ from the record. */
  const changedFields = <T extends object>(
    patch: Partial<T>,
    current: T,
  ): string[] =>
    (Object.keys(patch) as (keyof T)[])
      .filter((field) => patch[field] !== current[field])
      .map(String);

  const setBrandStatus = (input: WithId<'brandId'>, to: CatalogStatus) =>
    within(input, configure, async () => {
      const brand = await brandOf(input.brandId);
      if (brand.status === to) return brand;
      const saved = await catalog.updateBrand({ ...brand, status: to });
      await record(
        input,
        'update',
        { type: 'core.brand', id: brand.id },
        statusChange(to),
      );
      return saved;
    });

  const setModelStatus = (input: WithId<'modelId'>, to: CatalogStatus) =>
    within(input, configure, async () => {
      const model = await modelOf(input.modelId);
      if (model.status === to) return model;
      if (to === 'ACTIVE')
        valueOf(judgeModelBrand(await brandOf(model.brandId)));
      const saved = await catalog.updateModel({ ...model, status: to });
      await record(
        input,
        'update',
        { type: 'core.model', id: model.id },
        statusChange(to),
      );
      return saved;
    });

  const setAttributeStatus = (
    input: WithId<'attributeId'>,
    to: CatalogStatus,
  ) =>
    within(input, configure, async () => {
      const attribute = await attributeOf(input.attributeId);
      if (attribute.status === to) return attribute;
      const saved = await catalog.updateAttribute({ ...attribute, status: to });
      await record(
        input,
        'update',
        { type: 'core.attribute', id: attribute.id },
        statusChange(to),
      );
      return saved;
    });

  const setValueStatus = (input: WithId<'valueId'>, to: CatalogStatus) =>
    within(input, configure, async () => {
      const value = await valueRecordOf(input.valueId);
      if (value.status === to) return value;
      if (to === 'ACTIVE') {
        valueOf(judgeValueAttribute(await attributeOf(value.attributeId)));
      }
      const saved = await catalog.updateValue({ ...value, status: to });
      await record(
        input,
        'update',
        { type: 'core.attribute_value', id: value.id },
        statusChange(to),
      );
      return saved;
    });

  /** Saves new positions, only for the records whose place changed. */
  const reorder = async <T extends { id: string; position: number }>(
    records: readonly T[],
    order: unknown,
    save: (next: T) => Promise<T>,
  ): Promise<T[]> => {
    const places = valueOf(planOrder(order, records));
    const result: T[] = [];
    for (const each of records) {
      const position = places.get(each.id) as number;
      result.push(
        each.position === position ? each : await save({ ...each, position }),
      );
    }
    return result.sort((a, b) => a.position - b.position);
  };

  return {
    listBrands: (input) =>
      within(input, CATALOG_PERMISSIONS.view, async () => {
        const models = (await catalog.listModels()).filter((model) =>
          shown(input.includeArchived, model.status),
        );
        return (await catalog.listBrands())
          .filter((brand) => shown(input.includeArchived, brand.status))
          .sort(byNameKey)
          .map((brand) => ({
            ...brand,
            models: models
              .filter((model) => model.brandId === brand.id)
              .sort(byNameKey),
          }));
      }),

    createBrand: (input) =>
      within(input, configure, async () => {
        const brandId = idOf('brandId', input.brandId);
        const fields = valueOf(parseBrandFields(input.fields));
        const existing = await catalog.findBrand(brandId);
        if (existing) {
          if (
            existing.name === fields.name &&
            existing.description === fields.description
          ) {
            return existing;
          }
          throw idTaken('brand');
        }
        valueOf(judgeBrandName(fields.name, await catalog.listBrands(), null));
        const brand: Brand = {
          id: brandId,
          ...fields,
          status: 'ACTIVE',
          version: 1,
        };
        await catalog.insertBrand(brand);
        await record(input, 'create', { type: 'core.brand', id: brand.id }, {});
        return brand;
      }),

    updateBrand: (input) =>
      within(input, configure, async () => {
        const patch = valueOf(parseBrandPatch(input.changes));
        const current = await brandOf(input.brandId);
        editable(current, input.version, archived.brand);
        if (patch.name !== undefined) {
          valueOf(
            judgeBrandName(patch.name, await catalog.listBrands(), current.id),
          );
        }
        const changed = changedFields(patch, current);
        if (changed.length === 0) return current;
        const saved = await catalog.updateBrand({ ...current, ...patch });
        await record(
          input,
          'update',
          { type: 'core.brand', id: current.id },
          { changed },
        );
        return saved;
      }),

    archiveBrand: (input) => setBrandStatus(input, 'ARCHIVED'),
    restoreBrand: (input) => setBrandStatus(input, 'ACTIVE'),

    deleteBrand: (input) =>
      within(input, configure, async () => {
        const brand = await brandOf(input.brandId);
        valueOf(judgeBrandDelete(await usage.brandInUse(brand.id)));
        await catalog.deleteBrand(brand.id);
        await record(input, 'delete', { type: 'core.brand', id: brand.id }, {});
      }),

    createModel: (input) =>
      within(input, configure, async () => {
        const modelId = idOf('modelId', input.modelId);
        const name = valueOf(parseModelName(input.name));
        const brand = await brandOf(input.brandId);
        const existing = await catalog.findModel(modelId);
        if (existing) {
          if (existing.name === name && existing.brandId === brand.id)
            return existing;
          throw idTaken('model');
        }
        valueOf(judgeModelBrand(brand));
        valueOf(
          judgeModelName(name, brand.id, await catalog.listModels(), null),
        );
        const model: Model = {
          id: modelId,
          brandId: brand.id,
          name,
          status: 'ACTIVE',
          version: 1,
        };
        await catalog.insertModel(model);
        await record(
          input,
          'create',
          { type: 'core.model', id: model.id },
          { brandId: brand.id },
        );
        return model;
      }),

    renameModel: (input) =>
      within(input, configure, async () => {
        const name = valueOf(parseModelName(input.name));
        const current = await modelOf(input.modelId);
        editable(current, input.version, archived.model);
        if (name === current.name) return current;
        valueOf(
          judgeModelName(
            name,
            current.brandId,
            await catalog.listModels(),
            current.id,
          ),
        );
        const saved = await catalog.updateModel({ ...current, name });
        await record(
          input,
          'update',
          { type: 'core.model', id: current.id },
          { changed: ['name'] },
        );
        return saved;
      }),

    archiveModel: (input) => setModelStatus(input, 'ARCHIVED'),
    restoreModel: (input) => setModelStatus(input, 'ACTIVE'),

    deleteModel: (input) =>
      within(input, configure, async () => {
        const model = await modelOf(input.modelId);
        valueOf(judgeModelDelete(await usage.modelInUse(model.id)));
        await catalog.deleteModel(model.id);
        await record(input, 'delete', { type: 'core.model', id: model.id }, {});
      }),

    listAttributes: (input) =>
      within(input, CATALOG_PERMISSIONS.view, async () => {
        const values = (await catalog.listValues()).filter((value) =>
          shown(input.includeArchived, value.status),
        );
        const links = await catalog.listLinks();
        return (await catalog.listAttributes())
          .filter((attribute) => shown(input.includeArchived, attribute.status))
          .map((attribute) => ({
            ...attribute,
            values: values.filter(
              (value) => value.attributeId === attribute.id,
            ),
            links: links.filter((link) => link.attributeId === attribute.id),
          }));
      }),

    createAttribute: (input) =>
      within(input, configure, async () => {
        const attributeId = idOf('attributeId', input.attributeId);
        const fields = valueOf(parseAttributeFields(input.fields));
        const existing = await catalog.findAttribute(attributeId);
        if (existing) {
          if (
            existing.name === fields.name &&
            existing.display === fields.display
          ) {
            return existing;
          }
          throw idTaken('attribute');
        }
        const all = await catalog.listAttributes();
        valueOf(judgeAttributeName(fields.name, all, null));
        const attribute: Attribute = {
          id: attributeId,
          ...fields,
          position: nextPosition(all),
          status: 'ACTIVE',
          version: 1,
        };
        await catalog.insertAttribute(attribute);
        await record(
          input,
          'create',
          { type: 'core.attribute', id: attribute.id },
          {
            display: attribute.display,
          },
        );
        return attribute;
      }),

    updateAttribute: (input) =>
      within(input, configure, async () => {
        const patch = valueOf(parseAttributePatch(input.changes));
        const current = await attributeOf(input.attributeId);
        editable(current, input.version, archived.attribute);
        if (patch.name !== undefined) {
          valueOf(
            judgeAttributeName(
              patch.name,
              await catalog.listAttributes(),
              current.id,
            ),
          );
        }
        const changed = changedFields(patch, current);
        if (changed.length === 0) return current;
        const saved = await catalog.updateAttribute({ ...current, ...patch });
        await record(
          input,
          'update',
          { type: 'core.attribute', id: current.id },
          { changed },
        );
        return saved;
      }),

    reorderAttributes: (input) =>
      within(input, configure, async () => {
        const result = await reorder(
          await catalog.listAttributes(),
          input.order,
          (next) => catalog.updateAttribute(next),
        );
        await record(
          input,
          'update',
          { type: 'core.attribute_order', id: 'all' },
          {
            order: result.map((each) => each.id),
          },
        );
        return result;
      }),

    archiveAttribute: (input) => setAttributeStatus(input, 'ARCHIVED'),
    restoreAttribute: (input) => setAttributeStatus(input, 'ACTIVE'),

    deleteAttribute: (input) =>
      within(input, configure, async () => {
        const attribute = await attributeOf(input.attributeId);
        valueOf(
          judgeAttributeDelete({
            variants: await usage.attributeInUse(attribute.id),
            categories: (await catalog.listLinks()).some(
              (link) => link.attributeId === attribute.id,
            ),
          }),
        );
        await catalog.deleteAttribute(attribute.id);
        await record(
          input,
          'delete',
          { type: 'core.attribute', id: attribute.id },
          {},
        );
      }),

    createValue: (input) =>
      within(input, configure, async () => {
        const valueId = idOf('valueId', input.valueId);
        const fields = valueOf(parseValueFields(input.fields));
        const attribute = await attributeOf(input.attributeId);
        const existing = await catalog.findValue(valueId);
        if (existing) {
          if (
            existing.value === fields.value &&
            existing.colour === fields.colour &&
            existing.attributeId === attribute.id
          ) {
            return existing;
          }
          throw idTaken('value');
        }
        valueOf(judgeValueAttribute(attribute));
        const siblings = (await catalog.listValues()).filter(
          (each) => each.attributeId === attribute.id,
        );
        valueOf(judgeValue(fields.value, attribute.id, siblings, null));
        const value: AttributeValue = {
          id: valueId,
          attributeId: attribute.id,
          ...fields,
          position: nextPosition(siblings),
          status: 'ACTIVE',
          version: 1,
        };
        await catalog.insertValue(value);
        await record(
          input,
          'create',
          { type: 'core.attribute_value', id: value.id },
          {
            attributeId: attribute.id,
          },
        );
        return value;
      }),

    updateValue: (input) =>
      within(input, configure, async () => {
        const patch = valueOf(parseValuePatch(input.changes));
        const current = await valueRecordOf(input.valueId);
        editable(current, input.version, archived.value);
        if (patch.value !== undefined) {
          valueOf(
            judgeValue(
              patch.value,
              current.attributeId,
              await catalog.listValues(),
              current.id,
            ),
          );
        }
        const changed = changedFields(patch, current);
        if (changed.length === 0) return current;
        const saved = await catalog.updateValue({ ...current, ...patch });
        await record(
          input,
          'update',
          { type: 'core.attribute_value', id: current.id },
          {
            changed,
          },
        );
        return saved;
      }),

    reorderValues: (input) =>
      within(input, configure, async () => {
        const attribute = await attributeOf(input.attributeId);
        const values = (await catalog.listValues()).filter(
          (each) => each.attributeId === attribute.id,
        );
        const result = await reorder(values, input.order, (next) =>
          catalog.updateValue(next),
        );
        await record(
          input,
          'update',
          { type: 'core.attribute', id: attribute.id },
          {
            changed: ['valueOrder'],
            order: result.map((each) => each.id),
          },
        );
        return result;
      }),

    archiveValue: (input) => setValueStatus(input, 'ARCHIVED'),
    restoreValue: (input) => setValueStatus(input, 'ACTIVE'),

    deleteValue: (input) =>
      within(input, configure, async () => {
        const value = await valueRecordOf(input.valueId);
        valueOf(judgeValueDelete(await usage.valueInUse(value.id)));
        await catalog.deleteValue(value.id);
        await record(
          input,
          'delete',
          { type: 'core.attribute_value', id: value.id },
          {},
        );
      }),

    linkAttribute: (input) =>
      within(input, configure, async () => {
        const categoryId = idOf('categoryId', input.categoryId);
        const attribute = await attributeOf(input.attributeId);
        const category = await catalog.findCategory(categoryId);
        if (!category)
          throw notFound(CATALOG_ERRORS.CATEGORY_NOT_FOUND, 'category');
        valueOf(
          judgeEditable(category.status, {
            code: CATALOG_ERRORS.CATEGORY_ARCHIVED,
            message: 'An archived category is not edited.',
          }),
        );
        valueOf(judgeValueAttribute(attribute));
        if (
          input.required !== undefined &&
          typeof input.required !== 'boolean'
        ) {
          throw failure(
            CATALOG_ERRORS.FIELD_INVALID,
            'A field is not valid.',
            'validation',
            {
              field: 'required',
              reason: 'invalid',
            },
          );
        }
        const link: AttributeLink = {
          categoryId,
          attributeId: attribute.id,
          required: input.required ?? true,
        };
        const before = (await catalog.listLinks()).find(
          (each) =>
            each.categoryId === categoryId && each.attributeId === attribute.id,
        );
        if (before?.required === link.required) return before;
        await catalog.saveLink(link);
        await record(
          input,
          before ? 'update' : 'create',
          {
            type: 'core.attribute_link',
            id: `${categoryId}:${attribute.id}`,
          },
          { required: link.required },
        );
        return link;
      }),

    unlinkAttribute: (input) =>
      within(input, configure, async () => {
        const categoryId = idOf('categoryId', input.categoryId);
        const attributeId = idOf('attributeId', input.attributeId);
        const before = (await catalog.listLinks()).some(
          (each) =>
            each.categoryId === categoryId && each.attributeId === attributeId,
        );
        if (!before) return;
        await catalog.deleteLink(categoryId, attributeId);
        await record(
          input,
          'delete',
          {
            type: 'core.attribute_link',
            id: `${categoryId}:${attributeId}`,
          },
          {},
        );
      }),

    seedAttributes: (input) =>
      within(input, configure, async () => {
        const { newId } = options;
        if (!newId) {
          throw failure(
            'CATALOG_NOT_CONFIGURED',
            'Seeding needs an id generator.',
            'invariant',
          );
        }
        const plan = valueOf(
          planAttributeSeed(
            input.kind,
            input.language,
            (await catalog.listAttributes()).length > 0,
          ),
        );
        let created = 0;
        for (const [position, planned] of plan.entries()) {
          const attribute: Attribute = {
            id: newId(),
            name: planned.name,
            display: planned.display,
            position,
            status: 'ACTIVE',
            version: 1,
          };
          await catalog.insertAttribute(attribute);
          created += 1;
          for (const [index, value] of planned.values.entries()) {
            await catalog.insertValue({
              id: newId(),
              attributeId: attribute.id,
              value: value.value,
              colour: value.colour,
              position: index,
              status: 'ACTIVE',
              version: 1,
            });
          }
        }
        if (created > 0) {
          await record(
            input,
            'create',
            { type: 'core.attribute_seed', id: String(input.kind) },
            {
              kind: String(input.kind),
              language: String(input.language),
              attributes: created,
            },
          );
        }
        return { created };
      }),
  };
};
