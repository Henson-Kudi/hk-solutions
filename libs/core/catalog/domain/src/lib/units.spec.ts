import type { Result } from '@hk/platform/universal';
import { CATALOG_ERRORS } from './errors';
import { nameKeyOf } from './fields';
import {
  SYSTEM_UNITS,
  applyUnitPatch,
  fractionalByDefault,
  isSystemUnitId,
  judgeUnitDelete,
  judgeUnitName,
  parseUnitFields,
  parseUnitPatch,
  systemUnitById,
  type BusinessUnit,
} from './units';

/**
 * Units of measure. Cases ported from BizTrack's unit-rules.test.ts,
 * units.test.ts and unit-of-measures.service.spec.ts, adapted where HK
 * decided otherwise (ADR 0036). Every name and id here is invented.
 */

const reasonOf = (result: Result<unknown>): string =>
  result.ok
    ? 'accepted'
    : [
        result.error.code,
        result.error.details?.['field'],
        result.error.details?.['reason'],
      ]
        .filter(Boolean)
        .join(' ');

const cuvette = (overrides: Partial<BusinessUnit> = {}): BusinessUnit => ({
  id: 'u1',
  name: 'Cuvette',
  abbreviation: 'cuv',
  kind: 'CUSTOM',
  fractional: false,
  status: 'ACTIVE',
  version: 1,
  ...overrides,
});

describe('the system units', () => {
  it('are named in English and French, with ids of their own kind', () => {
    for (const unit of SYSTEM_UNITS) {
      expect(unit.name.en).not.toBe('');
      expect(unit.name.fr).not.toBe('');
      expect(unit.abbreviation.en).not.toBe('');
      expect(isSystemUnitId(unit.id)).toBe(true);
      expect(systemUnitById(unit.id)).toBe(unit);
    }
    expect(new Set(SYSTEM_UNITS.map((unit) => unit.id)).size).toBe(
      SYSTEM_UNITS.length,
    );
    expect(systemUnitById('system:acre')).toBeNull();
    expect(isSystemUnitId('018f0000-0000-7000-8000-000000005001')).toBe(false);
  });

  it('count pieces in whole numbers, and weigh, measure and pour in decimals', () => {
    const decimalsOf = (id: string) => systemUnitById(id)?.fractional;
    expect(decimalsOf('system:piece')).toBe(false);
    expect(decimalsOf('system:box')).toBe(false);
    expect(decimalsOf('system:kilogram')).toBe(true);
    expect(decimalsOf('system:litre')).toBe(true);
    expect(decimalsOf('system:metre')).toBe(true);
  });
});

describe('a new unit', () => {
  // BizTrack: unit-rules.test.ts, "normalises name, abbreviation and type".
  it('is trimmed, keeps its case, and takes its kind in any case', () => {
    expect(
      parseUnitFields({
        name: ' Cuvette ',
        abbreviation: ' cuv ',
        kind: 'custom',
      }),
    ).toEqual({
      ok: true,
      value: {
        name: 'Cuvette',
        abbreviation: 'cuv',
        kind: 'CUSTOM',
        fractional: false,
      },
    });
  });

  // BizTrack: unit-rules.test.ts, "accepts an empty abbreviation".
  it('may have no abbreviation', () => {
    for (const abbreviation of [undefined, null, '', '   ']) {
      expect(
        parseUnitFields({ name: 'Tas', abbreviation, kind: 'CUSTOM' }),
      ).toMatchObject({
        ok: true,
        value: { abbreviation: null },
      });
    }
  });

  it('takes decimals when it weighs, measures or pours, unless told otherwise', () => {
    expect(fractionalByDefault('WEIGHT')).toBe(true);
    expect(fractionalByDefault('VOLUME')).toBe(true);
    expect(fractionalByDefault('LENGTH')).toBe(true);
    expect(fractionalByDefault('QUANTITY')).toBe(false);
    expect(fractionalByDefault('CUSTOM')).toBe(false);
    expect(
      parseUnitFields({ name: 'Tas', kind: 'WEIGHT', fractional: false }),
    ).toMatchObject({
      ok: true,
      value: { fractional: false },
    });
    expect(
      parseUnitFields({ name: 'Bol', kind: 'CUSTOM', fractional: true }),
    ).toMatchObject({
      ok: true,
      value: { fractional: true },
    });
  });

  // BizTrack: unit-rules.test.ts and units.test.ts, the field errors.
  it.each([
    ['no name', { kind: 'CUSTOM' }, 'name required'],
    ['a blank name', { name: '   ', kind: 'CUSTOM' }, 'name required'],
    [
      'a name of punctuation only',
      { name: '***', kind: 'CUSTOM' },
      'name required',
    ],
    [
      'a name of 51 characters',
      { name: 'x'.repeat(51), kind: 'CUSTOM' },
      'name too_long',
    ],
    [
      'an abbreviation of 11 characters',
      { name: 'Tas', abbreviation: 'x'.repeat(11), kind: 'CUSTOM' },
      'abbreviation too_long',
    ],
    ['the kind AREA', { name: 'Tas', kind: 'AREA' }, 'kind invalid'],
    ['no kind', { name: 'Tas' }, 'kind invalid'],
    [
      'decimals said in words',
      { name: 'Tas', kind: 'CUSTOM', fractional: 'yes' },
      'fractional invalid',
    ],
  ])('is refused with %s', (_what, input, reason) => {
    expect(reasonOf(parseUnitFields(input))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} ${reason}`,
    );
  });

  it('accepts a name of 50 characters and an abbreviation of 10', () => {
    expect(
      parseUnitFields({
        name: 'x'.repeat(50),
        abbreviation: 'y'.repeat(10),
        kind: 'CUSTOM',
      }).ok,
    ).toBe(true);
  });
});

describe('a unit’s name', () => {
  const others = [
    cuvette(),
    cuvette({ id: 'u2', name: 'Botte', status: 'ARCHIVED' }),
  ];

  // BizTrack: unit-rules.test.ts, "rejects a duplicate name ignoring case, deleted included".
  it.each([
    ['the same name in another case', 'CUVETTE'],
    ['the same name with accents', 'Cuvétte'],
    ['an archived unit’s name', 'botte'],
    ['a system unit’s English name', 'piece'],
    ['a system unit’s French name', 'Kilogramme'],
  ])('is refused when it is %s', (_what, name) => {
    expect(reasonOf(judgeUnitName(name, others, null))).toBe(
      CATALOG_ERRORS.UNIT_NAME_TAKEN,
    );
  });

  // BizTrack: unit-of-measures.service.spec.ts, "renaming to your own name is fine".
  it('may stay its own, in another case', () => {
    expect(judgeUnitName('CUVETTE', others, 'u1')).toEqual({
      ok: true,
      value: true,
    });
  });

  it('is free when no unit has it', () => {
    expect(judgeUnitName('Seau', others, null).ok).toBe(true);
  });

  it('is compared without accents, case or punctuation', () => {
    expect(nameKeyOf(' Pièce-Détachée ')).toBe('piece detachee');
  });
});

describe('a change to a unit', () => {
  it('reads only the fields it names', () => {
    expect(parseUnitPatch({ abbreviation: ' c ' })).toEqual({
      ok: true,
      value: { abbreviation: 'c' },
    });
    expect(
      parseUnitPatch({ name: 'Bassine', kind: 'volume', fractional: true }),
    ).toEqual({
      ok: true,
      value: { name: 'Bassine', kind: 'VOLUME', fractional: true },
    });
    expect(reasonOf(parseUnitPatch(null))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} changes invalid`,
    );
    expect(reasonOf(parseUnitPatch({ name: '' }))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} name required`,
    );
    expect(reasonOf(parseUnitPatch({ kind: 'AREA' }))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} kind invalid`,
    );
    expect(reasonOf(parseUnitPatch({ fractional: 1 }))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} fractional invalid`,
    );
    expect(reasonOf(parseUnitPatch({ abbreviation: 'x'.repeat(11) }))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} abbreviation too_long`,
    );
  });

  it('may rename a unit items use', () => {
    expect(
      applyUnitPatch(cuvette(), { name: 'Bassine', abbreviation: null }, true),
    ).toEqual({
      ok: true,
      value: cuvette({ name: 'Bassine', abbreviation: null }),
    });
  });

  it.each([
    ['what it measures', { kind: 'VOLUME' as const }],
    ['whether it takes decimals', { fractional: true }],
  ])('keeps %s while items use it', (_what, patch) => {
    expect(reasonOf(applyUnitPatch(cuvette(), patch, true))).toBe(
      `${CATALOG_ERRORS.UNIT_IN_USE} measure_fixed`,
    );
    expect(applyUnitPatch(cuvette(), patch, false).ok).toBe(true);
  });

  it('is refused on an archived unit', () => {
    expect(
      reasonOf(
        applyUnitPatch(cuvette({ status: 'ARCHIVED' }), { name: 'X' }, false),
      ),
    ).toBe(CATALOG_ERRORS.UNIT_ARCHIVED);
  });
});

describe('deleting a unit', () => {
  // BizTrack: unit-rules.test.ts, "refuses to delete a unit in use".
  it('is refused while items use it, and allowed otherwise', () => {
    expect(reasonOf(judgeUnitDelete(true))).toBe(
      `${CATALOG_ERRORS.UNIT_IN_USE} delete`,
    );
    expect(judgeUnitDelete(false)).toEqual({ ok: true, value: true });
  });
});
