import {
  DomainError,
  err,
  localizedText,
  ok,
  type LocalizedText,
  type Result,
} from '@hk/platform/universal';
import { CATALOG_ERRORS } from './errors';
import {
  fieldInvalid,
  nameKeyOf,
  parseName,
  type CatalogStatus,
} from './fields';

/**
 * Units of measure (ADR 0036): what an item's quantity is counted in.
 *
 * Every business has the system units, the same everywhere and named in
 * every language the app speaks, and may add its own. A unit says whether
 * quantities in it may have decimals: 1.5 kg, but not 1.5 pieces.
 *
 * A unit is only a unit. How many pieces a carton holds is the item's
 * business: a carton of one product holds 24, of another 48 (its
 * packagings, next to the item).
 */

export const UNIT_KINDS = [
  'QUANTITY',
  'WEIGHT',
  'VOLUME',
  'LENGTH',
  'CUSTOM',
] as const;
export type UnitKind = (typeof UNIT_KINDS)[number];

export const UNIT_RULES = {
  nameMaxLength: 50,
  abbreviationMaxLength: 10,
} as const;

/** A unit every business has. Its id is "system:" and its key. */
export interface SystemUnit {
  id: string;
  name: LocalizedText;
  abbreviation: LocalizedText;
  kind: UnitKind;
  fractional: boolean;
}

/** A unit a business added: named in the business's own language. */
export interface BusinessUnit {
  id: string;
  name: string;
  abbreviation: string | null;
  kind: UnitKind;
  fractional: boolean;
  status: CatalogStatus;
  version: number;
}

const system = (
  key: string,
  name: [string, string],
  abbreviation: [string, string],
  kind: UnitKind,
  fractional: boolean,
): SystemUnit => ({
  id: `system:${key}`,
  name: localizedText(...name),
  abbreviation: localizedText(...abbreviation),
  kind,
  fractional,
});

export const SYSTEM_UNITS: readonly SystemUnit[] = [
  system('piece', ['Piece', 'Pièce'], ['pc', 'pce'], 'QUANTITY', false),
  system('box', ['Box', 'Boîte'], ['box', 'bte'], 'QUANTITY', false),
  system('packet', ['Packet', 'Paquet'], ['pkt', 'pqt'], 'QUANTITY', false),
  system('bottle', ['Bottle', 'Bouteille'], ['btl', 'btl'], 'QUANTITY', false),
  system('sachet', ['Sachet', 'Sachet'], ['sct', 'sct'], 'QUANTITY', false),
  system(
    'service',
    ['Service', 'Prestation'],
    ['svc', 'prest'],
    'QUANTITY',
    false,
  ),
  system('kilogram', ['Kilogram', 'Kilogramme'], ['kg', 'kg'], 'WEIGHT', true),
  system('gram', ['Gram', 'Gramme'], ['g', 'g'], 'WEIGHT', true),
  system('litre', ['Litre', 'Litre'], ['L', 'L'], 'VOLUME', true),
  system(
    'millilitre',
    ['Millilitre', 'Millilitre'],
    ['mL', 'mL'],
    'VOLUME',
    true,
  ),
  system('metre', ['Metre', 'Mètre'], ['m', 'm'], 'LENGTH', true),
];

export const isSystemUnitId = (id: string): boolean => id.startsWith('system:');

export const systemUnitById = (id: string): SystemUnit | null =>
  SYSTEM_UNITS.find((unit) => unit.id === id) ?? null;

/** Whether a name is a system unit's, in any language. */
const isSystemName = (key: string): boolean =>
  SYSTEM_UNITS.some(
    (unit) =>
      nameKeyOf(unit.name.en) === key ||
      nameKeyOf(unit.name.fr) === key ||
      (unit.name.ar !== undefined && nameKeyOf(unit.name.ar) === key),
  );

/** Whether quantities of this kind usually take decimals: weights, volumes, lengths. */
export const fractionalByDefault = (kind: UnitKind): boolean =>
  kind === 'WEIGHT' || kind === 'VOLUME' || kind === 'LENGTH';

export interface UnitFields {
  name: string;
  abbreviation: string | null;
  kind: UnitKind;
  fractional: boolean;
}

const parseKind = (value: unknown): Result<UnitKind> =>
  typeof value === 'string' &&
  UNIT_KINDS.includes(value.toUpperCase() as UnitKind)
    ? ok(value.toUpperCase() as UnitKind)
    : err(fieldInvalid('kind', 'invalid'));

const parseAbbreviation = (value: unknown): Result<string | null> => {
  if (value === undefined || value === null) return ok(null);
  if (typeof value !== 'string')
    return err(fieldInvalid('abbreviation', 'invalid'));
  const text = value.trim();
  if (text === '') return ok(null);
  if (text.length > UNIT_RULES.abbreviationMaxLength) {
    return err(fieldInvalid('abbreviation', 'too_long'));
  }
  return ok(text);
};

/**
 * A new unit's fields. `fractional` follows the kind when left out: a
 * weight takes decimals, a count does not.
 */
export const parseUnitFields = (input: unknown): Result<UnitFields> => {
  const raw = (input ?? {}) as Record<string, unknown>;
  const name = parseName('name', raw['name'], UNIT_RULES.nameMaxLength);
  if (!name.ok) return name;
  const abbreviation = parseAbbreviation(raw['abbreviation']);
  if (!abbreviation.ok) return abbreviation;
  const kind = parseKind(raw['kind']);
  if (!kind.ok) return kind;
  const fractional = raw['fractional'];
  if (fractional !== undefined && typeof fractional !== 'boolean') {
    return err(fieldInvalid('fractional', 'invalid'));
  }
  return ok({
    name: name.value,
    abbreviation: abbreviation.value,
    kind: kind.value,
    fractional: fractional ?? fractionalByDefault(kind.value),
  });
};

/** The fields a change names; the others stay. */
export const parseUnitPatch = (input: unknown): Result<Partial<UnitFields>> => {
  if (typeof input !== 'object' || input === null) {
    return err(fieldInvalid('changes', 'invalid'));
  }
  const raw = input as Record<string, unknown>;
  const patch: Partial<UnitFields> = {};
  if ('name' in raw) {
    const name = parseName('name', raw['name'], UNIT_RULES.nameMaxLength);
    if (!name.ok) return name;
    patch.name = name.value;
  }
  if ('abbreviation' in raw) {
    const abbreviation = parseAbbreviation(raw['abbreviation']);
    if (!abbreviation.ok) return abbreviation;
    patch.abbreviation = abbreviation.value;
  }
  if ('kind' in raw) {
    const kind = parseKind(raw['kind']);
    if (!kind.ok) return kind;
    patch.kind = kind.value;
  }
  if ('fractional' in raw) {
    if (typeof raw['fractional'] !== 'boolean') {
      return err(fieldInvalid('fractional', 'invalid'));
    }
    patch.fractional = raw['fractional'];
  }
  return ok(patch);
};

const nameTaken = (): DomainError =>
  new DomainError(
    CATALOG_ERRORS.UNIT_NAME_TAKEN,
    'A unit with this name already exists.',
    { kind: 'conflict' },
  );

/**
 * Whether a unit may take this name: no system unit has it, in any
 * language, and no other unit of the business, archived ones included.
 */
export const judgeUnitName = (
  name: string,
  others: readonly { id: string; name: string }[],
  selfId: string | null,
): Result<true> => {
  const key = nameKeyOf(name);
  if (isSystemName(key)) return err(nameTaken());
  if (
    others.some((unit) => unit.id !== selfId && nameKeyOf(unit.name) === key)
  ) {
    return err(nameTaken());
  }
  return ok(true);
};

/**
 * A change to a unit. While items use it, what it measures and whether it
 * takes decimals stay: stock already counted in it would change meaning.
 */
export const applyUnitPatch = (
  unit: BusinessUnit,
  patch: Partial<UnitFields>,
  inUse: boolean,
): Result<BusinessUnit> => {
  if (unit.status === 'ARCHIVED') {
    return err(
      new DomainError(
        CATALOG_ERRORS.UNIT_ARCHIVED,
        'An archived unit is not edited. Restore it first.',
        { kind: 'conflict' },
      ),
    );
  }
  const next: BusinessUnit = { ...unit, ...patch };
  if (
    inUse &&
    (next.kind !== unit.kind || next.fractional !== unit.fractional)
  ) {
    return err(
      new DomainError(
        CATALOG_ERRORS.UNIT_IN_USE,
        'Items use this unit: what it measures stays.',
        { kind: 'conflict', details: { reason: 'measure_fixed' } },
      ),
    );
  }
  return ok(next);
};

/** A unit is deleted only while nothing uses it; otherwise it is archived. */
export const judgeUnitDelete = (inUse: boolean): Result<true> =>
  inUse
    ? err(
        new DomainError(
          CATALOG_ERRORS.UNIT_IN_USE,
          'Items use this unit: archive it instead.',
          { kind: 'conflict', details: { reason: 'delete' } },
        ),
      )
    : ok(true);
