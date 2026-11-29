import type { Result } from '@hk/platform/universal';
import {
  judgeAttributeDelete,
  judgeAttributeName,
  judgeValue,
  judgeValueAttribute,
  judgeValueDelete,
  nextPosition,
  parseAttributeFields,
  parseAttributePatch,
  parseValueFields,
  parseValuePatch,
  planOrder,
  type Attribute,
  type AttributeValue,
} from './attributes';
import {
  judgeBrandDelete,
  judgeBrandName,
  judgeModelBrand,
  judgeModelDelete,
  judgeModelName,
  parseBrandFields,
  parseBrandPatch,
  parseModelName,
  type Brand,
  type Model,
} from './brands';
import { CATALOG_ERRORS } from './errors';
import { BUSINESS_KINDS, planAttributeSeed } from './seeds';

/**
 * Brands, models, attributes and their values, and what a business starts
 * with. Cases ported from BizTrack's catalog-rules.test.ts,
 * catalog-decisions.test.ts, brands.service.spec.ts and
 * attribute-groups.service.spec.ts, adapted to ADR 0037. Every name and id
 * here is invented.
 */

const reasonOf = (result: Result<unknown>): string =>
  result.ok
    ? 'accepted'
    : [
        result.error.code,
        result.error.details?.['field'],
        result.error.details?.['reason'],
        result.error.details?.['cause'],
      ]
        .filter(Boolean)
        .join(' ');

const brand = (
  id: string,
  name: string,
  status: Brand['status'] = 'ACTIVE',
): Brand => ({
  id,
  name,
  description: null,
  status,
  version: 1,
});
const model = (id: string, brandId: string, name: string): Model => ({
  id,
  brandId,
  name,
  status: 'ACTIVE',
  version: 1,
});
const attribute = (
  id: string,
  name: string,
  position: number,
  status: Attribute['status'] = 'ACTIVE',
): Attribute => ({ id, name, display: 'CHIPS', position, status, version: 1 });
const value = (
  id: string,
  attributeId: string,
  text: string,
  position: number,
): AttributeValue => ({
  id,
  attributeId,
  value: text,
  colour: null,
  position,
  status: 'ACTIVE',
  version: 1,
});

describe('a brand', () => {
  it('is named, trimmed, with an optional description', () => {
    expect(
      parseBrandFields({ name: '  Tecno   Mobile ', description: ' ' }),
    ).toEqual({
      ok: true,
      value: { name: 'Tecno Mobile', description: null },
    });
    expect(reasonOf(parseBrandFields({}))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} name required`,
    );
    expect(reasonOf(parseBrandFields({ name: 'x'.repeat(121) }))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} name too_long`,
    );
    expect(
      reasonOf(parseBrandFields({ name: 'T', description: 'x'.repeat(501) })),
    ).toBe(`${CATALOG_ERRORS.FIELD_INVALID} description too_long`);
    expect(parseBrandPatch({ description: 'Phones' })).toEqual({
      ok: true,
      value: { description: 'Phones' },
    });
    expect(reasonOf(parseBrandPatch(null))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} changes invalid`,
    );
  });

  // BizTrack let two brands share a name; HK does not (decided by Henson).
  it('has a name no other brand of the business has, archived ones included', () => {
    const brands = [brand('b1', 'Samsung'), brand('b2', 'Itel', 'ARCHIVED')];
    expect(reasonOf(judgeBrandName('SAMSUNG', brands, null))).toBe(
      CATALOG_ERRORS.BRAND_NAME_TAKEN,
    );
    expect(reasonOf(judgeBrandName('itel', brands, null))).toBe(
      CATALOG_ERRORS.BRAND_NAME_TAKEN,
    );
    expect(judgeBrandName('Samsung', brands, 'b1').ok).toBe(true);
    expect(judgeBrandName('Tecno', brands, null).ok).toBe(true);
  });

  // BizTrack: catalog-rules.test.ts, "brand used by a live product → BRAND_IN_USE".
  it('is deleted only while no item uses it or its models', () => {
    expect(reasonOf(judgeBrandDelete(true))).toBe(CATALOG_ERRORS.BRAND_IN_USE);
    expect(judgeBrandDelete(false).ok).toBe(true);
  });
});

describe('a model', () => {
  it('is named like a brand', () => {
    expect(parseModelName(' Galaxy  A15 ')).toEqual({
      ok: true,
      value: 'Galaxy A15',
    });
    expect(reasonOf(parseModelName(''))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} name required`,
    );
  });

  // BizTrack: the database's unique (brand, name); here a friendly refusal.
  it('has a name unique within its brand only', () => {
    const models = [model('m1', 'b1', 'Pro'), model('m2', 'b2', 'Lite')];
    expect(reasonOf(judgeModelName('pro', 'b1', models, null))).toBe(
      CATALOG_ERRORS.MODEL_NAME_TAKEN,
    );
    expect(judgeModelName('Pro', 'b2', models, null).ok).toBe(true);
    expect(judgeModelName('PRO', 'b1', models, 'm1').ok).toBe(true);
  });

  it('is added to, or restored under, an active brand only', () => {
    expect(judgeModelBrand(brand('b1', 'Samsung')).ok).toBe(true);
    expect(reasonOf(judgeModelBrand(brand('b1', 'Samsung', 'ARCHIVED')))).toBe(
      CATALOG_ERRORS.BRAND_ARCHIVED,
    );
  });

  // BizTrack: catalog-rules.test.ts, "model used by a live product → MODEL_IN_USE".
  it('is deleted only while no item uses it', () => {
    expect(reasonOf(judgeModelDelete(true))).toBe(CATALOG_ERRORS.MODEL_IN_USE);
    expect(judgeModelDelete(false).ok).toBe(true);
  });
});

describe('an attribute', () => {
  it('is shown as chips unless told otherwise, in any case', () => {
    expect(parseAttributeFields({ name: ' Couleur ' })).toEqual({
      ok: true,
      value: { name: 'Couleur', display: 'CHIPS' },
    });
    expect(
      parseAttributeFields({ name: 'Couleur', display: 'swatches' }),
    ).toMatchObject({
      ok: true,
      value: { display: 'SWATCHES' },
    });
    expect(
      reasonOf(parseAttributeFields({ name: 'Couleur', display: 'WHEEL' })),
    ).toBe(`${CATALOG_ERRORS.FIELD_INVALID} display invalid`);
    expect(reasonOf(parseAttributeFields({ name: 'x'.repeat(101) }))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} name too_long`,
    );
    expect(parseAttributePatch({ display: 'dropdown' })).toEqual({
      ok: true,
      value: { display: 'DROPDOWN' },
    });
    expect(reasonOf(parseAttributePatch({ display: undefined }))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} display invalid`,
    );
    expect(reasonOf(parseAttributePatch({ name: ' ' }))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} name required`,
    );
    expect(reasonOf(parseAttributePatch('x'))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} changes invalid`,
    );
  });

  // BizTrack: attribute-groups.service.spec.ts, "group name equal ignoring case → NAME_EXISTS".
  it('has a name no other attribute of the business has, archived ones included', () => {
    const attributes = [
      attribute('a1', 'Couleur', 0),
      attribute('a2', 'Taille', 1, 'ARCHIVED'),
    ];
    expect(reasonOf(judgeAttributeName('COULEUR', attributes, null))).toBe(
      CATALOG_ERRORS.ATTRIBUTE_NAME_TAKEN,
    );
    expect(reasonOf(judgeAttributeName('taille', attributes, null))).toBe(
      CATALOG_ERRORS.ATTRIBUTE_NAME_TAKEN,
    );
    expect(judgeAttributeName('Couleur', attributes, 'a1').ok).toBe(true);
  });

  // BizTrack: catalog-rules.test.ts, "group used by a variant and linked → cause VARIANTS; only linked → CATEGORIES".
  it('is deleted only while no variant uses it and no category is linked to it, variants named first', () => {
    expect(
      reasonOf(judgeAttributeDelete({ variants: true, categories: true })),
    ).toBe(`${CATALOG_ERRORS.ATTRIBUTE_IN_USE} variants`);
    expect(
      reasonOf(judgeAttributeDelete({ variants: false, categories: true })),
    ).toBe(`${CATALOG_ERRORS.ATTRIBUTE_IN_USE} categories`);
    expect(
      judgeAttributeDelete({ variants: false, categories: false }).ok,
    ).toBe(true);
  });

  it('takes new values only while active', () => {
    expect(judgeValueAttribute(attribute('a1', 'Couleur', 0)).ok).toBe(true);
    expect(
      reasonOf(judgeValueAttribute(attribute('a1', 'Couleur', 0, 'ARCHIVED'))),
    ).toBe(CATALOG_ERRORS.ATTRIBUTE_ARCHIVED);
  });
});

describe('a value of an attribute', () => {
  it('may carry a colour, written #RRGGBB in capitals', () => {
    expect(parseValueFields({ value: ' Rouge ', colour: ' #d32f2f ' })).toEqual(
      {
        ok: true,
        value: { value: 'Rouge', colour: '#D32F2F' },
      },
    );
    expect(parseValueFields({ value: 'M', colour: '' })).toEqual({
      ok: true,
      value: { value: 'M', colour: null },
    });
    for (const colour of ['red', '#FFF', '#GGGGGG', 12]) {
      expect(reasonOf(parseValueFields({ value: 'Rouge', colour }))).toBe(
        `${CATALOG_ERRORS.FIELD_INVALID} colour invalid`,
      );
    }
    expect(reasonOf(parseValueFields({ value: '' }))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} value required`,
    );
    expect(parseValuePatch({ colour: null })).toEqual({
      ok: true,
      value: { colour: null },
    });
    expect(reasonOf(parseValuePatch({ value: 'x'.repeat(101) }))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} value too_long`,
    );
    expect(reasonOf(parseValuePatch(5))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} changes invalid`,
    );
  });

  // BizTrack: attribute-groups.service.spec.ts, "option equal in the same group ignoring case → OPTION_EXISTS".
  it('is unique within its attribute only', () => {
    const values = [value('v1', 'a1', 'Rouge', 0), value('v2', 'a2', 'M', 0)];
    expect(reasonOf(judgeValue('ROUGE', 'a1', values, null))).toBe(
      CATALOG_ERRORS.VALUE_TAKEN,
    );
    expect(judgeValue('Rouge', 'a2', values, null).ok).toBe(true);
    expect(judgeValue('rouge', 'a1', values, 'v1').ok).toBe(true);
  });

  // BizTrack: catalog-rules.test.ts, "option used by a live variant → OPTION_IN_USE".
  it('is deleted only while no variant uses it', () => {
    expect(reasonOf(judgeValueDelete(true))).toBe(CATALOG_ERRORS.VALUE_IN_USE);
    expect(judgeValueDelete(false).ok).toBe(true);
  });
});

describe('the order of attributes and values', () => {
  it('puts a new one at the end', () => {
    expect(nextPosition([])).toBe(0);
    expect(
      nextPosition([{ position: 0 }, { position: 4 }, { position: 2 }]),
    ).toBe(5);
  });

  it('takes every id exactly once, and nothing else', () => {
    const current = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(planOrder(['c', 'a', 'b'], current)).toEqual({
      ok: true,
      value: new Map([
        ['c', 0],
        ['a', 1],
        ['b', 2],
      ]),
    });
    for (const order of [
      ['a', 'b'],
      ['a', 'b', 'c', 'd'],
      ['a', 'a', 'b'],
      ['a', 'b', 'x'],
      'abc',
    ]) {
      expect(reasonOf(planOrder(order, current))).toBe(
        `${CATALOG_ERRORS.FIELD_INVALID} order invalid`,
      );
    }
  });
});

describe('what a business starts with', () => {
  const names = (kind: string, language = 'en') => {
    const plan = planAttributeSeed(kind, language, false);
    if (!plan.ok) throw plan.error;
    return plan.value.map(
      (each) =>
        `${each.name}: ${each.values.map((one) => one.value).join(' ')}`,
    );
  };

  it('fits what it sells, in its language', () => {
    expect(names('electronics')).toEqual([
      'Colour: Black White Grey Red Blue Green Gold Pink',
      'Storage: 64 GB 128 GB 256 GB 512 GB',
      'RAM: 2 GB 3 GB 4 GB 6 GB 8 GB 12 GB 16 GB',
    ]);
    expect(names('electronics', 'fr')).toEqual([
      'Couleur: Noir Blanc Gris Rouge Bleu Vert Or Rose',
      'Stockage: 64 Go 128 Go 256 Go 512 Go',
      'RAM: 2 Go 3 Go 4 Go 6 Go 8 Go 12 Go 16 Go',
    ]);
    expect(names('clothing')).toEqual([
      'Size: XS S M L XL XXL',
      'Colour: Black White Grey Red Blue Green Gold Pink',
    ]);
    expect(names('shoes', 'fr')[0]).toBe(
      'Pointure: 36 37 38 39 40 41 42 43 44 45 46',
    );
    expect(names('pharmacy', 'fr')).toEqual([
      'Dosage: ',
      'Forme: Comprimé Sirop Gélule Injection Crème',
    ]);
    expect(names('hardware')).toEqual(['Size: ', 'Material: ']);
    expect(names('other')).toEqual([]);
  });

  it('gives colours their swatches, and other values none', () => {
    const plan = planAttributeSeed('clothing', 'en', false);
    if (!plan.ok) throw plan.error;
    const [size, colour] = plan.value;
    expect(colour?.display).toBe('SWATCHES');
    expect(
      colour?.values.every((each) => /^#[0-9A-F]{6}$/.test(each.colour ?? '')),
    ).toBe(true);
    expect(size?.values.every((each) => each.colour === null)).toBe(true);
  });

  // BizTrack: attribute-groups.service.spec.ts, "seeding again → nothing".
  it('is nothing when the business already has attributes', () => {
    for (const kind of BUSINESS_KINDS) {
      expect(planAttributeSeed(kind, 'en', true)).toEqual({
        ok: true,
        value: [],
      });
    }
  });

  it('is refused for a kind or a language not known', () => {
    expect(reasonOf(planAttributeSeed('bakery', 'en', false))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} kind invalid`,
    );
    expect(reasonOf(planAttributeSeed('clothing', 'de', false))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} language invalid`,
    );
  });
});
