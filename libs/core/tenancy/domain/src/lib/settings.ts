import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { TENANCY_ERRORS } from './errors';

/**
 * Settings: how a business has chosen to work, with a branch free to choose
 * differently.
 *
 * A setting is a small group of fields under one key, such as
 * "sales.preorders". Each field is resolved through three layers, the last
 * one that has a value winning:
 *
 *   the default          what the product (or the country's pack) starts with
 *   the business's value what the business chose
 *   the branch's override what one branch chose instead
 *
 * Layers are per field: a branch that overrides one field keeps the
 * business's choice for every other.
 *
 * Tenancy knows nothing about any particular setting. The product that
 * owns one declares it as a SettingDefinition, and tenancy stores and
 * resolves it.
 */
export const SETTING_RULES = {
  keyMaxLength: 80,
  /** The longest a stored layer may be, as JSON text. */
  valueMaxLength: 8000,
} as const;

/** Plain data a setting's field may hold. Decimals and money are strings. */
export type SettingValue =
  | string
  | number
  | boolean
  | null
  | readonly SettingValue[]
  | { readonly [key: string]: SettingValue };

/** One stored layer: only the fields that layer sets. */
export type SettingLayer = Readonly<Record<string, SettingValue>>;

/**
 * A setting, as the product that owns it declares it.
 *
 * `Values` is the whole setting with every field present: what code that
 * reads the setting gets.
 */
export interface SettingDefinition<Values extends object> {
  /** "sales.preorders": the owner, a dot, the name. Lower case. */
  readonly key: string;
  /** Every field with its default. A country's pack may supply some. */
  readonly defaults: Values;
  /**
   * Checks fields someone wants to set, and returns them in canonical
   * form. It is given only the fields being set, must refuse a field it
   * does not know, and must not fill in fields that were not given.
   */
  parse(input: Readonly<Record<string, unknown>>): Result<Partial<Values>>;
  /**
   * Optional: checks the setting as a whole once the layers are put
   * together, for rules that span fields.
   */
  validate?(values: Values): Result<Values>;
  /** Fields a branch may not override: they are the business's alone. */
  readonly businessOnly?: readonly (keyof Values & string)[];
  /**
   * The permission needed to change the setting: "business:update", or one
   * of the product's own. The owner needs none.
   */
  readonly permission: string;
}

/** Where a field's value came from. */
export type SettingSource = 'default' | 'business' | 'branch';

export interface ResolvedSetting<Values extends object> {
  values: Values;
  /** For each field, the layer its value came from. */
  sources: Record<keyof Values & string, SettingSource>;
}

const fail = (
  code: string,
  message: string,
  details?: Record<string, string | number | boolean | null>,
): DomainError => new DomainError(code, message, { details });

const KEY = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/** Whether text has the shape of a setting's key: "sales.preorders". */
export const isSettingKey = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= SETTING_RULES.keyMaxLength &&
  KEY.test(value);

const has = (layer: SettingLayer | null | undefined, field: string): boolean =>
  layer !== null &&
  layer !== undefined &&
  Object.prototype.hasOwnProperty.call(layer, field);

/**
 * Puts the layers together, field by field. Only fields the definition has
 * are read: a field left in storage by an older version of the definition
 * is ignored, not passed on.
 */
export const resolveSetting = <Values extends object>(
  definition: Pick<SettingDefinition<Values>, 'defaults' | 'businessOnly'>,
  business: SettingLayer | null,
  branch: SettingLayer | null,
): ResolvedSetting<Values> => {
  const values: Record<string, unknown> = {};
  const sources: Record<string, SettingSource> = {};
  const businessOnly: readonly string[] = definition.businessOnly ?? [];
  for (const field of Object.keys(definition.defaults)) {
    // A business-only field is never read from a branch, even if one was
    // somehow stored there.
    if (has(branch, field) && !businessOnly.includes(field)) {
      values[field] = (branch as SettingLayer)[field];
      sources[field] = 'branch';
    } else if (has(business, field)) {
      values[field] = (business as SettingLayer)[field];
      sources[field] = 'business';
    } else {
      values[field] = (definition.defaults as Record<string, unknown>)[field];
      sources[field] = 'default';
    }
  }
  return {
    values: values as Values,
    sources: sources as Record<keyof Values & string, SettingSource>,
  };
};

/** A change to one layer: the fields to set, and the fields to clear. */
export interface SettingPatch {
  /** Fields to set, as given. Not yet checked. */
  set: Record<string, unknown>;
  /** Fields to remove from the layer, so the layer below shows through. */
  clear: string[];
}

/**
 * Reads what someone sent to change a setting. A field given as null is
 * cleared; any other value is set. Anything that is not an object with at
 * least one field is refused.
 */
export const parseSettingPatch = (input: unknown): Result<SettingPatch> => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return err(
      fail(
        TENANCY_ERRORS.SETTING_INVALID,
        'A change to a setting is a list of fields and their values.',
      ),
    );
  }
  const patch: SettingPatch = { set: {}, clear: [] };
  for (const [field, value] of Object.entries(input)) {
    if (value === undefined) continue;
    if (value === null) patch.clear.push(field);
    else patch.set[field] = value;
  }
  if (Object.keys(patch.set).length === 0 && patch.clear.length === 0) {
    return err(
      fail(TENANCY_ERRORS.SETTING_INVALID, 'Nothing was given to change.'),
    );
  }
  return ok(patch);
};

/**
 * Applies a change to a stored layer and returns the new layer. Every
 * field named must be one the definition has; fields being set are checked
 * by the definition; a branch may not touch a business-only field.
 */
export const applySettingPatch = <Values extends object>(
  definition: SettingDefinition<Values>,
  layer: 'business' | 'branch',
  stored: SettingLayer | null,
  patch: SettingPatch,
): Result<SettingLayer> => {
  const known = Object.keys(definition.defaults);
  const named = [...Object.keys(patch.set), ...patch.clear];
  if (named.some((field) => !known.includes(field))) {
    return err(
      fail(
        TENANCY_ERRORS.SETTING_INVALID,
        'That is not a field of this setting.',
        // Not the field's name: it came from outside.
        { key: definition.key },
      ),
    );
  }
  if (layer === 'branch') {
    const businessOnly: readonly string[] = definition.businessOnly ?? [];
    const blocked = named.find((field) => businessOnly.includes(field));
    if (blocked !== undefined) {
      return err(
        fail(
          TENANCY_ERRORS.SETTING_NOT_OVERRIDABLE,
          'A branch cannot choose this for itself: it is set for the whole business.',
          { key: definition.key, field: blocked },
        ),
      );
    }
  }
  const checked = definition.parse(patch.set);
  if (!checked.ok) return checked;

  const next: Record<string, SettingValue> = {};
  for (const field of known) {
    if (patch.clear.includes(field)) continue;
    if (has(checked.value as SettingLayer, field)) {
      next[field] = (checked.value as SettingLayer)[field] as SettingValue;
    } else if (has(stored, field)) {
      next[field] = (stored as SettingLayer)[field] as SettingValue;
    }
  }
  if (JSON.stringify(next).length > SETTING_RULES.valueMaxLength) {
    return err(
      fail(TENANCY_ERRORS.SETTING_INVALID, 'The setting is too large.', {
        key: definition.key,
      }),
    );
  }
  return ok(next);
};

/** The fields whose stored value differs between two layers. */
export const changedSettingFields = (
  before: SettingLayer | null,
  after: SettingLayer,
): string[] => {
  const fields = new Set([...Object.keys(before ?? {}), ...Object.keys(after)]);
  return [...fields]
    .filter(
      (field) =>
        JSON.stringify((before ?? {})[field]) !== JSON.stringify(after[field]),
    )
    .sort();
};
