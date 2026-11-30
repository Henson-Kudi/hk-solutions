import {
  CATALOG_ERRORS,
  judgeNewVariant,
  judgeVariantDelete,
  judgeVariantsAllowed,
  nameOfValues,
  nextVariantNumber,
  parseAmount,
  parseBarcode,
  parseName,
  parseVariantPatch,
  parseVariantValues,
  planVariants,
  variantCode,
  VARIANT_RULES,
  type Item,
  type ItemRules,
  type PlannedVariant,
  type Variant,
} from '@hk/core/catalog/domain';
import {
  CATALOG_PERMISSIONS,
  failure,
  idOf,
  shown,
  valueOf,
  type CatalogKit,
  type InBusiness,
} from './kit';
import type { CatalogProfiles, CatalogRepository, CatalogUsage } from './ports';

/**
 * Variants (ADR 0039). Listing and previewing work offline; making and
 * changing need the server, which numbers variants and keeps barcodes
 * unique.
 */

export const VARIANT_USE_CASES = {
  listVariants: { name: 'core.catalog.list_variants', offline: true },
  previewVariants: { name: 'core.catalog.preview_variants', offline: true },
  createVariants: { name: 'core.catalog.create_variants', offline: false },
  addVariant: { name: 'core.catalog.add_variant', offline: false },
  updateVariant: { name: 'core.catalog.update_variant', offline: false },
  archiveVariant: { name: 'core.catalog.archive_variant', offline: false },
  restoreVariant: { name: 'core.catalog.restore_variant', offline: false },
  deleteVariant: { name: 'core.catalog.delete_variant', offline: false },
} as const;

export interface VariantService {
  /** An item's variants, by number; archived ones only when asked. */
  listVariants(
    input: InBusiness & { itemId: string; includeArchived?: boolean },
  ): Promise<Variant[]>;
  /**
   * The variants these values would make, without making them: each with
   * its name, and whether an override leaves it out or the item has it.
   */
  previewVariants(
    input: InBusiness & {
      itemId: string;
      selections: unknown;
      overrides?: unknown;
    },
  ): Promise<PlannedVariant[]>;
  /**
   * Makes every combination of the values picked that the item does not
   * have yet and no override leaves out. Asked again, makes nothing more.
   */
  createVariants(
    input: InBusiness & {
      itemId: string;
      selections: unknown;
      overrides?: unknown;
    },
  ): Promise<Variant[]>;
  /**
   * Adds one variant, by its values or by a name of its own. `variantId`
   * is made by the caller, so a command sent twice adds one variant.
   */
  addVariant(
    input: InBusiness & { itemId: string; variantId: string; fields: unknown },
  ): Promise<Variant>;
  /** Its name, barcode, price or cost. */
  updateVariant(
    input: InBusiness & {
      variantId: string;
      version: number;
      changes: unknown;
    },
  ): Promise<Variant>;
  archiveVariant(input: InBusiness & { variantId: string }): Promise<Variant>;
  restoreVariant(input: InBusiness & { variantId: string }): Promise<Variant>;
  /** Only a variant nothing ever used. */
  deleteVariant(input: InBusiness & { variantId: string }): Promise<void>;
}

export const createVariantUseCases = (
  options: {
    catalog: CatalogRepository;
    usage: CatalogUsage;
    profiles?: CatalogProfiles;
    newId?: () => string;
  },
  kit: CatalogKit,
): VariantService => {
  const { catalog, usage } = options;
  const { within, record } = kit;

  const rulesOf = async (): Promise<ItemRules> => {
    if (!options.profiles) {
      throw failure(
        'CATALOG_NOT_CONFIGURED',
        'Variants need the business’s currency.',
        'invariant',
      );
    }
    return options.profiles.current();
  };

  /** The item, active, and one that may have variants. */
  const goodsOf = async (itemId: unknown): Promise<Item> => {
    const item = await catalog.findItem(idOf('itemId', itemId));
    if (!item) {
      throw failure(
        CATALOG_ERRORS.ITEM_NOT_FOUND,
        'The item was not found.',
        'not-found',
      );
    }
    if (item.status === 'ARCHIVED') {
      throw failure(
        CATALOG_ERRORS.ITEM_ARCHIVED,
        'An archived item is not edited. Restore it first.',
        'conflict',
      );
    }
    valueOf(judgeVariantsAllowed(item));
    return item;
  };

  const variantOf = async (variantId: unknown): Promise<Variant> => {
    const variant = await catalog.findVariant(idOf('variantId', variantId));
    if (!variant) {
      throw failure(
        CATALOG_ERRORS.VARIANT_NOT_FOUND,
        'The variant was not found.',
        'not-found',
      );
    }
    return variant;
  };

  const attributesAndValues = async () => ({
    attributes: await catalog.listAttributes(),
    values: await catalog.listValues(),
  });

  const plan = async (input: {
    itemId: string;
    selections: unknown;
    overrides?: unknown;
  }) => {
    const item = await goodsOf(input.itemId);
    const existing = await catalog.listVariants(item.id);
    const planned = valueOf(
      planVariants(
        {
          selections: input.selections,
          ...(input.overrides === undefined
            ? {}
            : { overrides: input.overrides }),
        },
        { ...(await attributesAndValues()), existing, rules: await rulesOf() },
      ),
    );
    return { item, existing, planned };
  };

  const setStatus = (
    input: InBusiness & { variantId: string },
    to: Variant['status'],
  ) =>
    within(input, CATALOG_PERMISSIONS.archive, async () => {
      const variant = await variantOf(input.variantId);
      if (variant.status === to) return variant;
      const saved = await catalog.updateVariant({ ...variant, status: to });
      await record(
        input,
        'update',
        { type: 'core.variant', id: variant.id },
        {
          changed: ['status'],
          status: to,
        },
      );
      return saved;
    });

  return {
    listVariants: (input) =>
      within(input, CATALOG_PERMISSIONS.view, async () =>
        (await catalog.listVariants(idOf('itemId', input.itemId))).filter(
          (variant) => shown(input.includeArchived, variant.status),
        ),
      ),

    previewVariants: (input) =>
      within(
        input,
        CATALOG_PERMISSIONS.view,
        async () => (await plan(input)).planned,
      ),

    createVariants: (input) =>
      within(input, CATALOG_PERMISSIONS.create, async () => {
        const { newId } = options;
        if (!newId) {
          throw failure(
            'CATALOG_NOT_CONFIGURED',
            'Variants need an id generator.',
            'invariant',
          );
        }
        const { item, existing, planned } = await plan(input);
        const toMake = planned.filter((each) => !each.excluded && !each.exists);
        if (existing.length + toMake.length > VARIANT_RULES.maxVariants) {
          throw failure(
            CATALOG_ERRORS.FIELD_INVALID,
            'A field is not valid.',
            'validation',
            {
              field: 'variants',
              reason: 'too_many',
            },
          );
        }
        const made: Variant[] = [];
        let n = nextVariantNumber(existing);
        for (const each of toMake) {
          // Two combinations, or a combination and a variant named freely,
          // must not share a name either.
          valueOf(
            judgeNewVariant(
              { name: each.name, values: each.values },
              {
                ...(await attributesAndValues()),
                existing: [...existing, ...made],
              },
            ),
          );
          const variant: Variant = {
            id: newId(),
            itemId: item.id,
            code: variantCode(item.sku, n),
            name: each.name,
            values: each.values,
            barcode: null,
            price: each.price,
            cost: each.cost,
            status: 'ACTIVE',
            version: 1,
          };
          await catalog.insertVariant(variant);
          made.push(variant);
          n += 1;
        }
        if (made.length > 0) {
          await record(
            input,
            'create',
            { type: 'core.variant_set', id: item.id },
            {
              codes: made.map((variant) => variant.code),
            },
          );
        }
        return made;
      }),

    addVariant: (input) =>
      within(input, CATALOG_PERMISSIONS.create, async () => {
        const variantId = idOf('variantId', input.variantId);
        const item = await goodsOf(input.itemId);
        const raw = (input.fields ?? {}) as Record<string, unknown>;
        const rules = await rulesOf();
        const catalogNow = await attributesAndValues();
        const values = valueOf(
          parseVariantValues(raw['values'], catalogNow.attributes),
        );
        if (
          values.length === 0 &&
          (raw['name'] === undefined || raw['name'] === null)
        ) {
          throw failure(
            CATALOG_ERRORS.FIELD_INVALID,
            'A field is not valid.',
            'validation',
            {
              field: 'name',
              reason: 'name_or_values_required',
            },
          );
        }
        const name = valueOf(
          parseName(
            'name',
            raw['name'] ?? nameOfValues(values, catalogNow),
            VARIANT_RULES.nameMaxLength,
          ),
        );
        const barcode = valueOf(parseBarcode('barcode', raw['barcode']));
        const amount = (field: 'price' | 'cost') =>
          raw[field] === undefined || raw[field] === null || raw[field] === ''
            ? null
            : valueOf(parseAmount(field, raw[field], rules.currency));
        const existing = await catalog.listVariants(item.id);
        const found = await catalog.findVariant(variantId);
        if (found) {
          // The same command again: the variant it added.
          const same =
            found.itemId === item.id &&
            found.name === name &&
            JSON.stringify(found.values) === JSON.stringify(values);
          if (same) return found;
          throw failure(
            CATALOG_ERRORS.ID_TAKEN,
            'Another variant has this id.',
            'conflict',
          );
        }
        valueOf(judgeNewVariant({ name, values }, { ...catalogNow, existing }));
        const variant: Variant = {
          id: variantId,
          itemId: item.id,
          code: variantCode(item.sku, nextVariantNumber(existing)),
          name,
          values,
          barcode,
          price: amount('price'),
          cost: amount('cost'),
          status: 'ACTIVE',
          version: 1,
        };
        await catalog.insertVariant(variant);
        await record(
          input,
          'create',
          { type: 'core.variant', id: variant.id },
          {
            code: variant.code,
          },
        );
        return variant;
      }),

    updateVariant: (input) =>
      within(input, CATALOG_PERMISSIONS.update, async () => {
        const patch = valueOf(
          parseVariantPatch(input.changes, await rulesOf()),
        );
        const current = await variantOf(input.variantId);
        if (current.status === 'ARCHIVED') {
          throw failure(
            CATALOG_ERRORS.VARIANT_ARCHIVED,
            'An archived variant is not edited. Restore it first.',
            'conflict',
          );
        }
        if (current.version !== input.version) {
          throw failure(
            CATALOG_ERRORS.CHANGED_MEANWHILE,
            'Someone else changed it first. Read it again and retry.',
            'conflict',
          );
        }
        const next: Variant = { ...current, ...patch };
        const changed = (Object.keys(patch) as (keyof typeof patch)[]).filter(
          (field) => patch[field] !== current[field],
        );
        if (changed.length === 0) return current;
        if (patch.name !== undefined) {
          valueOf(
            judgeNewVariant(
              { name: next.name, values: [] },
              {
                ...(await attributesAndValues()),
                existing: await catalog.listVariants(current.itemId),
              },
              current.id,
            ),
          );
        }
        const saved = await catalog.updateVariant(next);
        await record(
          input,
          'update',
          { type: 'core.variant', id: current.id },
          { changed },
        );
        return saved;
      }),

    archiveVariant: (input) => setStatus(input, 'ARCHIVED'),
    restoreVariant: (input) => setStatus(input, 'ACTIVE'),

    deleteVariant: (input) =>
      within(input, CATALOG_PERMISSIONS.archive, async () => {
        const variant = await variantOf(input.variantId);
        valueOf(judgeVariantDelete(await usage.variantInUse(variant.id)));
        await catalog.deleteVariant(variant.id);
        await record(
          input,
          'delete',
          { type: 'core.variant', id: variant.id },
          {
            code: variant.code,
          },
        );
      }),
  };
};
