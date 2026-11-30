import type { Result } from '@hk/platform/universal';
import type { Attribute, AttributeValue } from './attributes';
import { CATALOG_ERRORS } from './errors';
import {
  parseNewItem,
  planItemChange,
  type Item,
  type ItemRules,
} from './items';
import {
  combinationOf,
  judgeNewVariant,
  judgeVariantDelete,
  judgeVariantsAllowed,
  nameOfValues,
  nextVariantNumber,
  parseVariantPatch,
  parseVariantValues,
  planVariants,
  priceOfVariant,
  variantCode,
  type Variant,
} from './variants';

/**
 * Variants and kits. Cases ported from BizTrack's product-variants.service.spec.ts,
 * product-variant-management.service.spec.ts, catalog-rules.test.ts and
 * catalog-decisions.test.ts, adapted to ADR 0039. Every name, code and id
 * here is invented.
 */

const RULES: ItemRules = {
  currency: 'XAF',
  taxCodes: ['VAT_STD'],
  defaultTaxCode: 'VAT_STD',
};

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
const invalid = (field: string, reason: string) =>
  `${CATALOG_ERRORS.FIELD_INVALID} ${field} ${reason}`;

const attribute = (id: string, name: string, position: number): Attribute => ({
  id,
  name,
  display: 'CHIPS',
  position,
  status: 'ACTIVE',
  version: 1,
});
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

// Storage is second in order but picked first: the order is the attributes'.
const ATTRIBUTES = [
  attribute('colour', 'Couleur', 0),
  attribute('storage', 'Stockage', 1),
];
const VALUES = [
  value('black', 'colour', 'Noir', 0),
  value('blue', 'colour', 'Bleu', 1),
  value('g128', 'storage', '128 Go', 0),
  value('g256', 'storage', '256 Go', 1),
  { ...value('red', 'colour', 'Rouge', 2), status: 'ARCHIVED' as const },
];

const variant = (
  n: number,
  name: string,
  valueIds: string[] = [],
): Variant => ({
  id: `v${n}`,
  itemId: 'phone',
  code: variantCode('TEL-A15', n),
  name,
  values: valueIds.map((valueId) => ({
    attributeId: VALUES.find((each) => each.id === valueId)?.attributeId ?? '',
    valueId,
  })),
  barcode: null,
  price: null,
  cost: null,
  status: 'ACTIVE',
  version: 1,
});

const plan = (
  selections: unknown,
  overrides?: unknown,
  existing: Variant[] = [],
) =>
  planVariants(
    { selections, ...(overrides === undefined ? {} : { overrides }) },
    { attributes: ATTRIBUTES, values: VALUES, existing, rules: RULES },
  );

const goods = (overrides: Partial<Item> = {}): Item => ({
  id: 'phone',
  kind: 'goods',
  sku: 'TEL-A15',
  serial: null,
  name: 'Galaxy A15',
  description: null,
  categoryId: null,
  brandId: null,
  modelId: null,
  unitId: 'system:piece',
  barcode: null,
  price: '95000',
  cost: null,
  taxCode: 'VAT_STD',
  tracksStock: true,
  packagings: [],
  parts: [],
  status: 'ACTIVE',
  version: 1,
  ...overrides,
});

describe('making variants from values', () => {
  // BizTrack: product-variants.service.spec.ts, "two groups with 2 options → 4 variants named in group order".
  it('gives every combination, named by its values in the order of their attributes', () => {
    const result = plan([
      { attributeId: 'storage', valueIds: ['g256', 'g128'] },
      { attributeId: 'colour', valueIds: ['blue', 'black'] },
    ]);
    if (!result.ok) throw result.error;
    expect(result.value.map((each) => each.name)).toEqual([
      'Noir 128 Go',
      'Noir 256 Go',
      'Bleu 128 Go',
      'Bleu 256 Go',
    ]);
    expect(result.value[0]?.values).toEqual([
      { attributeId: 'colour', valueId: 'black' },
      { attributeId: 'storage', valueId: 'g128' },
    ]);
  });

  // BizTrack: "no group with selected options → no combinations".
  it('gives none when no value is picked, and ignores an attribute with none picked', () => {
    expect(plan([])).toEqual({ ok: true, value: [] });
    expect(plan([{ attributeId: 'colour', valueIds: [] }])).toEqual({
      ok: true,
      value: [],
    });
    const one = plan([
      { attributeId: 'colour', valueIds: ['black'] },
      { attributeId: 'storage', valueIds: [] },
    ]);
    expect(one.ok && one.value.map((each) => each.name)).toEqual(['Noir']);
  });

  // BizTrack: "override excludes a combination; matched regardless of option-id order".
  it('leaves out, renames or prices a combination as an override says, in any order of its values', () => {
    const result = plan(
      [
        { attributeId: 'colour', valueIds: ['black', 'blue'] },
        { attributeId: 'storage', valueIds: ['g128'] },
      ],
      [
        { valueIds: ['g128', 'black'], name: 'Noir minuit', price: '99000' },
        { valueIds: ['blue', 'g128'], exclude: true },
      ],
    );
    if (!result.ok) throw result.error;
    expect(
      result.value.map((each) => [each.name, each.price, each.excluded]),
    ).toEqual([
      ['Noir minuit', '99000', false],
      ['Bleu 128 Go', null, true],
    ]);
  });

  it('marks the combinations the item has already, in any order', () => {
    const result = plan(
      [
        { attributeId: 'colour', valueIds: ['black', 'blue'] },
        { attributeId: 'storage', valueIds: ['g128'] },
      ],
      undefined,
      [variant(1, 'Noir 128', ['g128', 'black'])],
    );
    expect(result.ok && result.value.map((each) => each.exists)).toEqual([
      true,
      false,
    ]);
  });

  // BizTrack: "a selected option id that doesn't exist, or belongs to another group → OPTION_NOT_FOUND".
  it.each([
    [
      'an attribute not there',
      [{ attributeId: 'size', valueIds: ['s'] }],
      CATALOG_ERRORS.ATTRIBUTE_NOT_FOUND,
    ],
    [
      'a value not there',
      [{ attributeId: 'colour', valueIds: ['green'] }],
      CATALOG_ERRORS.VALUE_NOT_FOUND,
    ],
    [
      'a value of another attribute',
      [{ attributeId: 'colour', valueIds: ['g128'] }],
      CATALOG_ERRORS.VALUE_NOT_FOUND,
    ],
    [
      'an archived value',
      [{ attributeId: 'colour', valueIds: ['red'] }],
      CATALOG_ERRORS.VALUE_NOT_FOUND,
    ],
    [
      'the same attribute twice',
      [
        { attributeId: 'colour', valueIds: ['black'] },
        { attributeId: 'colour', valueIds: ['blue'] },
      ],
      invalid('selections', 'repeated'),
    ],
    [
      'something that is not a list',
      'colour',
      invalid('selections', 'invalid'),
    ],
  ])('is refused for %s', (_what, selections, reason) => {
    expect(reasonOf(plan(selections))).toBe(reason);
  });

  it('is refused for more than 200 combinations, and for a price with decimals in francs', () => {
    const many = Array.from({ length: 15 }, (_, n) =>
      value(`c${n}`, 'colour', `C${n}`, n),
    );
    const lots = Array.from({ length: 14 }, (_, n) =>
      value(`s${n}`, 'storage', `S${n}`, n),
    );
    expect(
      reasonOf(
        planVariants(
          {
            selections: [
              { attributeId: 'colour', valueIds: many.map((each) => each.id) },
              { attributeId: 'storage', valueIds: lots.map((each) => each.id) },
            ],
          },
          {
            attributes: ATTRIBUTES,
            values: [...many, ...lots],
            existing: [],
            rules: RULES,
          },
        ),
      ),
    ).toBe(invalid('selections', 'too_many'));
    expect(
      reasonOf(
        plan(
          [{ attributeId: 'colour', valueIds: ['black'] }],
          [{ valueIds: ['black'], price: '9.5' }],
        ),
      ),
    ).toBe(invalid('overrides.price', 'too_precise'));
  });
});

describe('adding one variant', () => {
  const existing = [
    variant(1, 'Noir 128 Go', ['black', 'g128']),
    variant(2, 'Édition limitée'),
  ];
  const judge = (
    name: string,
    valueIds: string[],
    selfId: string | null = null,
  ) =>
    judgeNewVariant(
      {
        name,
        values: valueIds.map((valueId) => ({
          attributeId:
            VALUES.find((each) => each.id === valueId)?.attributeId ?? 'x',
          valueId,
        })),
      },
      { attributes: ATTRIBUTES, values: VALUES, existing },
      selfId,
    );

  // BizTrack: product-variant-management.service.spec.ts, "{m, red} when one has {red, m} → DUPLICATE_COMBINATION".
  it('is refused with the values of another variant, in any order', () => {
    expect(reasonOf(judge('Autre', ['g128', 'black']))).toBe(
      `${CATALOG_ERRORS.VARIANT_TAKEN} values`,
    );
  });

  it('is refused with the name of another variant, ignoring case and accents', () => {
    expect(reasonOf(judge('edition LIMITEE', []))).toBe(
      `${CATALOG_ERRORS.VARIANT_TAKEN} name`,
    );
  });

  // BizTrack: "the same variant being edited → no clash; free-form → no clash".
  it('named freely, never clashes on values; and the variant itself never clashes', () => {
    expect(judge('Pack découverte', []).ok).toBe(true);
    expect(judge('Noir 128 Go', ['black', 'g128'], 'v1').ok).toBe(true);
    expect(judge('Bleu 256 Go', ['blue', 'g256']).ok).toBe(true);
  });

  it('takes one value per attribute, active, of an active attribute', () => {
    expect(reasonOf(judge('X', ['black', 'blue']))).toBe(
      invalid('values', 'repeated'),
    );
    expect(reasonOf(judge('X', ['red']))).toBe(CATALOG_ERRORS.VALUE_NOT_FOUND);
    expect(reasonOf(judge('X', ['nothing']))).toBe(
      CATALOG_ERRORS.VALUE_NOT_FOUND,
    );
  });

  it('reads its values into the order of the attributes, and is named by them', () => {
    const values = parseVariantValues(
      [
        { attributeId: 'storage', valueId: 'g256' },
        { attributeId: 'colour', valueId: 'blue' },
      ],
      ATTRIBUTES,
    );
    expect(values.ok && values.value.map((each) => each.attributeId)).toEqual([
      'colour',
      'storage',
    ]);
    expect(
      nameOfValues(values.ok ? values.value : [], {
        attributes: ATTRIBUTES,
        values: VALUES,
      }),
    ).toBe('Bleu 256 Go');
    expect(
      reasonOf(parseVariantValues([{ attributeId: 'colour' }], ATTRIBUTES)),
    ).toBe(invalid('values', 'invalid'));
    expect(parseVariantValues(undefined, ATTRIBUTES)).toEqual({
      ok: true,
      value: [],
    });
  });
});

describe('a variant', () => {
  it('has its item’s code and a number, one more than the highest', () => {
    expect(variantCode('TEL-A15', 3)).toBe('TEL-A15/3');
    expect(nextVariantNumber([])).toBe(1);
    expect(
      nextVariantNumber([variant(1, 'a'), variant(4, 'b'), variant(2, 'c')]),
    ).toBe(5);
  });

  it('is told apart by its values, whatever their order', () => {
    expect(combinationOf(variant(1, 'a', ['g128', 'black']).values)).toBe(
      combinationOf(variant(2, 'b', ['black', 'g128']).values),
    );
  });

  it('sells at its own price, else its item’s', () => {
    expect(priceOfVariant({ price: null }, goods())).toBe('95000');
    expect(priceOfVariant({ price: '99000' }, goods())).toBe('99000');
  });

  it('changes its name, barcode, price or cost; never its values or code', () => {
    expect(
      parseVariantPatch(
        { name: ' Noir ', barcode: ' 8801 ', price: '99000', cost: '' },
        RULES,
      ),
    ).toEqual({
      ok: true,
      value: { name: 'Noir', barcode: '8801', price: '99000', cost: null },
    });
    for (const field of ['values', 'code', 'itemId']) {
      const result = parseVariantPatch({ [field]: 'x' }, RULES);
      expect(
        result.ok
          ? 'accepted'
          : `${result.error.code} ${result.error.details?.['field']}`,
      ).toBe(`${CATALOG_ERRORS.ITEM_FIXED} ${field}`);
    }
    expect(reasonOf(parseVariantPatch({ price: '-1' }, RULES))).toBe(
      invalid('price', 'negative'),
    );
    expect(reasonOf(parseVariantPatch(null, RULES))).toBe(
      invalid('changes', 'invalid'),
    );
  });

  // BizTrack: catalog-rules.test.ts, "SERVICE or COMPOSITE with variants → VARIANTS_NOT_SUPPORTED".
  it('belongs to goods only, never to a service or a kit', () => {
    expect(judgeVariantsAllowed(goods()).ok).toBe(true);
    for (const kind of ['service', 'kit'] as const) {
      expect(reasonOf(judgeVariantsAllowed(goods({ kind })))).toBe(
        CATALOG_ERRORS.VARIANTS_NOT_ALLOWED,
      );
    }
  });

  it('is deleted only when nothing ever used it', () => {
    expect(reasonOf(judgeVariantDelete(true))).toBe(
      CATALOG_ERRORS.VARIANT_IN_USE,
    );
    expect(judgeVariantDelete(false).ok).toBe(true);
  });
});

describe('a kit', () => {
  const kit = (parts: unknown, extra: Record<string, unknown> = {}) =>
    parseNewItem(
      { kind: 'kit', name: 'Kit scolaire', price: '7500', parts, ...extra },
      RULES,
    );

  it('is made of parts in quantities, is never stocked, and has no packaging or serial', () => {
    expect(
      kit([
        { itemId: 'bag', quantity: '1' },
        { itemId: 'book', quantity: ' 3 ' },
        { itemId: 'rice', quantity: '0.500' },
      ]),
    ).toMatchObject({
      ok: true,
      value: {
        kind: 'kit',
        fields: {
          tracksStock: false,
          parts: [
            { itemId: 'bag', variantId: null, quantity: '1' },
            { itemId: 'book', variantId: null, quantity: '3' },
            { itemId: 'rice', variantId: null, quantity: '0.5' },
          ],
        },
      },
    });
    expect(
      reasonOf(
        kit([{ itemId: 'bag', quantity: '1' }], {
          packagings: [{ name: 'Lot', quantity: 2 }],
        }),
      ),
    ).toBe(invalid('packagings', 'kit'));
    expect(
      reasonOf(kit([{ itemId: 'bag', quantity: '1' }], { serial: 'IMEI' })),
    ).toBe(invalid('serial', 'needs_stocked_goods'));
  });

  // BizTrack: catalog-rules.test.ts, "no components → BUNDLE_COMPONENTS_REQUIRED".
  it.each([
    ['no parts', undefined, invalid('parts', 'required')],
    ['an empty list of parts', [], invalid('parts', 'required')],
    [
      'a part with no item',
      [{ quantity: '1' }],
      invalid('parts.itemId', 'required'),
    ],
    [
      'a quantity of nothing',
      [{ itemId: 'bag', quantity: '0' }],
      invalid('parts.quantity', 'invalid'),
    ],
    [
      'a negative quantity',
      [{ itemId: 'bag', quantity: '-1' }],
      invalid('parts.quantity', 'invalid'),
    ],
    [
      'four decimals',
      [{ itemId: 'bag', quantity: '0.0001' }],
      invalid('parts.quantity', 'invalid'),
    ],
    [
      'a quantity as a number',
      [{ itemId: 'bag', quantity: 2 }],
      invalid('parts.quantity', 'invalid'),
    ],
    [
      'the same part twice',
      [
        { itemId: 'bag', quantity: '1' },
        { itemId: 'bag', quantity: '2' },
      ],
      invalid('parts', 'repeated'),
    ],
    [
      '51 parts',
      Array.from({ length: 51 }, (_, n) => ({
        itemId: `i${n}`,
        quantity: '1',
      })),
      invalid('parts', 'too_many'),
    ],
  ])('is refused with %s', (_what, parts, reason) => {
    expect(reasonOf(kit(parts))).toBe(reason);
  });

  it('may have the same item twice through different variants', () => {
    expect(
      kit([
        { itemId: 'phone', variantId: 'v1', quantity: '1' },
        { itemId: 'phone', variantId: 'v2', quantity: '1' },
      ]).ok,
    ).toBe(true);
  });

  it('is the only kind with parts', () => {
    expect(
      reasonOf(
        parseNewItem(
          { name: 'Riz', price: '1', parts: [{ itemId: 'x', quantity: '1' }] },
          RULES,
        ),
      ),
    ).toBe(invalid('parts', 'not_a_kit'));
  });

  // Decided by Henson: a kit's recipe changes until it is sold.
  it('changes its parts until sold, and keeps them after', () => {
    const recipe = goods({
      kind: 'kit',
      tracksStock: false,
      parts: [{ itemId: 'bag', variantId: null, quantity: '1' }],
    });
    const changes = { parts: [{ itemId: 'bag', quantity: '2' }] };
    expect(planItemChange(recipe, changes, RULES, false)).toMatchObject({
      ok: true,
      value: { changed: ['parts'] },
    });
    expect(reasonOf(planItemChange(recipe, changes, RULES, true))).toBe(
      `${CATALOG_ERRORS.ITEM_IN_USE} parts_fixed`,
    );
    // Its price may still change.
    expect(planItemChange(recipe, { price: '8000' }, RULES, true).ok).toBe(
      true,
    );
  });
});
