import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { CATALOG_ERRORS } from './errors';
import {
  fieldInvalid,
  judgeNameFree,
  parseName,
  parseOptionalText,
  type CatalogStatus,
} from './fields';

/**
 * Brands and their models (ADR 0037): Samsung, and its Galaxy A15.
 *
 * A brand's name is unique in the business, and a model's within its
 * brand, compared without case or accents, archived ones included
 * (decided by Henson; BizTrack let two brands share a name).
 */

export const BRAND_RULES = {
  nameMaxLength: 120,
  descriptionMaxLength: 500,
} as const;

export interface Brand {
  id: string;
  name: string;
  description: string | null;
  status: CatalogStatus;
  version: number;
}

export interface Model {
  id: string;
  brandId: string;
  name: string;
  status: CatalogStatus;
  version: number;
}

export interface BrandFields {
  name: string;
  description: string | null;
}

export const parseBrandFields = (input: unknown): Result<BrandFields> => {
  const raw = (input ?? {}) as Record<string, unknown>;
  const name = parseName('name', raw['name'], BRAND_RULES.nameMaxLength);
  if (!name.ok) return name;
  const description = parseOptionalText(
    'description',
    raw['description'],
    BRAND_RULES.descriptionMaxLength,
  );
  if (!description.ok) return description;
  return ok({ name: name.value, description: description.value });
};

export const parseBrandPatch = (
  input: unknown,
): Result<Partial<BrandFields>> => {
  if (typeof input !== 'object' || input === null) {
    return err(fieldInvalid('changes', 'invalid'));
  }
  const raw = input as Record<string, unknown>;
  const patch: Partial<BrandFields> = {};
  if ('name' in raw) {
    const name = parseName('name', raw['name'], BRAND_RULES.nameMaxLength);
    if (!name.ok) return name;
    patch.name = name.value;
  }
  if ('description' in raw) {
    const description = parseOptionalText(
      'description',
      raw['description'],
      BRAND_RULES.descriptionMaxLength,
    );
    if (!description.ok) return description;
    patch.description = description.value;
  }
  return ok(patch);
};

export const parseModelName = (value: unknown): Result<string> =>
  parseName('name', value, BRAND_RULES.nameMaxLength);

export const judgeBrandName = (
  name: string,
  brands: readonly Brand[],
  selfId: string | null,
): Result<true> =>
  judgeNameFree(name, brands, selfId, {
    code: CATALOG_ERRORS.BRAND_NAME_TAKEN,
    message: 'Another brand has this name.',
  });

/** A model's name is unique within its brand only: two brands may each have a "Pro". */
export const judgeModelName = (
  name: string,
  brandId: string,
  models: readonly Model[],
  selfId: string | null,
): Result<true> =>
  judgeNameFree(
    name,
    models.filter((model) => model.brandId === brandId),
    selfId,
    {
      code: CATALOG_ERRORS.MODEL_NAME_TAKEN,
      message: 'This brand already has a model with this name.',
    },
  );

/** A model is added to, or restored under, an active brand only. */
export const judgeModelBrand = (brand: Brand): Result<true> =>
  brand.status === 'ACTIVE'
    ? ok(true)
    : err(
        new DomainError(
          CATALOG_ERRORS.BRAND_ARCHIVED,
          'The brand is archived. Restore it first.',
          { kind: 'conflict' },
        ),
      );

/**
 * A brand is deleted, with its models, only when items use neither the
 * brand nor any of its models; otherwise it is archived.
 */
export const judgeBrandDelete = (inUse: boolean): Result<true> =>
  inUse
    ? err(
        new DomainError(
          CATALOG_ERRORS.BRAND_IN_USE,
          'Items use this brand or one of its models: archive it instead.',
          { kind: 'conflict' },
        ),
      )
    : ok(true);

export const judgeModelDelete = (inUse: boolean): Result<true> =>
  inUse
    ? err(
        new DomainError(
          CATALOG_ERRORS.MODEL_IN_USE,
          'Items use this model: archive it instead.',
          { kind: 'conflict' },
        ),
      )
    : ok(true);
