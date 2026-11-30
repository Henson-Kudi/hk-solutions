import type { Result } from '@hk/platform/universal';
import {
  CODE_ALPHABET,
  barcodeKindOf,
  generateSku,
  parseBarcode,
  parseSku,
  skuPrefixOf,
} from './codes';
import { CATALOG_ERRORS } from './errors';
import {
  barcodesOf,
  judgeItemDelete,
  marginOf,
  parseAmount,
  parseNewItem,
  planItemChange,
  type Item,
  type ItemRules,
} from './items';

/**
 * Items, their codes and barcodes. Cases ported from BizTrack's
 * product-codes.test.ts, product-pricing.test.ts, catalog-rules.test.ts,
 * catalog-decisions.test.ts and the till's product-sku.test.ts, adapted to
 * ADR 0038. Every name, code and amount here is invented.
 */

const RULES: ItemRules = {
  currency: 'XAF',
  taxCodes: ['VAT_STD', 'VAT_EXEMPT'],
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

const rice = (overrides: Partial<Item> = {}): Item => ({
  id: 'i1',
  kind: 'goods',
  sku: 'RIZ-ABC234',
  serial: null,
  name: 'Riz parfumé 5 kg',
  description: null,
  categoryId: null,
  brandId: null,
  modelId: null,
  unitId: 'system:piece',
  barcode: null,
  price: '5000',
  cost: null,
  taxCode: 'VAT_STD',
  tracksStock: true,
  packagings: [],
  parts: [],
  status: 'ACTIVE',
  version: 1,
  ...overrides,
});

describe('an item’s code', () => {
  // BizTrack: product-pricing.test.ts and product-sku.test.ts.
  it('is trimmed and kept in capitals', () => {
    expect(parseSku(' abc-12_x ')).toEqual({ ok: true, value: 'ABC-12_X' });
    expect(parseSku('')).toEqual({ ok: true, value: null });
    expect(parseSku(null)).toEqual({ ok: true, value: null });
  });

  it.each([
    ['a space', 'AB C'],
    ['an accent', 'CAFÉ'],
    ['a slash', 'A/B'],
    ['41 characters', 'X'.repeat(41)],
    ['a number', 12 as unknown as string],
  ])('is refused with %s', (_what, value) => {
    expect(parseSku(value).ok).toBe(false);
  });

  // BizTrack: product-codes.test.ts, "soft-drinks → SOF; tv → TVX; no category → GEN".
  it('when made up, begins with three letters of the category, or GEN', () => {
    expect(skuPrefixOf('Téléphones')).toBe('TEL');
    expect(skuPrefixOf('TV')).toBe('TVX');
    expect(skuPrefixOf('Soft-drinks')).toBe('SOF');
    expect(skuPrefixOf('***')).toBe('GEN');
    expect(skuPrefixOf(null)).toBe('GEN');
  });

  it('when made up, has six characters no one confuses: no 0, O, 1 or I', () => {
    expect(CODE_ALPHABET).not.toMatch(/[0O1I]/);
    let next = 0;
    const sku = generateSku('TEL', (n) => (next++ * 7) % n);
    expect(sku).toMatch(/^TEL-[A-HJ-NP-Z2-9]{6}$/);
    expect(parseSku(sku)).toEqual({ ok: true, value: sku });
  });
});

describe('a barcode', () => {
  // BizTrack: product-codes.test.ts, "  SHELF 12  " → "SHELF 12"; blank → null.
  it('is any text, trimmed, with no check digit required', () => {
    expect(parseBarcode('barcode', '  SHELF 12  ')).toEqual({
      ok: true,
      value: 'SHELF 12',
    });
    expect(parseBarcode('barcode', '   ')).toEqual({ ok: true, value: null });
    expect(parseBarcode('barcode', '4006381333932')).toEqual({
      ok: true,
      value: '4006381333932',
    });
    expect(reasonOf(parseBarcode('barcode', 'x'.repeat(101)))).toBe(
      invalid('barcode', 'too_long'),
    );
  });

  // BizTrack: product-codes.test.ts, the kinds for label printing.
  it.each([
    ['4006381333931', 'EAN13'],
    ['2001234567893', 'INTERNAL'],
    ['96385074', 'EAN8'],
    ['036000291452', 'UPCA'],
    ['https://example.test/p/1', 'QR'],
    ['SHELF 12', 'QR'],
    ['SHELF-12', 'CODE128'],
  ])('%s is printed as %s', (barcode, kind) => {
    expect(barcodeKindOf(barcode)).toBe(kind);
  });
});

describe('an amount', () => {
  // BizTrack: catalog-rules.test.ts, "price 0 → accepted; −1 → PRICE_INVALID".
  it('is a decimal, not negative, zero allowed, written with the currency’s decimals', () => {
    expect(parseAmount('price', '0', 'XAF')).toEqual({ ok: true, value: '0' });
    expect(parseAmount('price', ' 5000 ', 'XAF')).toEqual({
      ok: true,
      value: '5000',
    });
    expect(parseAmount('price', '12.5', 'AED')).toEqual({
      ok: true,
      value: '12.50',
    });
    expect(reasonOf(parseAmount('price', '-1', 'XAF'))).toBe(
      invalid('price', 'negative'),
    );
    expect(reasonOf(parseAmount('price', 'abc', 'XAF'))).toBe(
      invalid('price', 'invalid'),
    );
    expect(
      reasonOf(parseAmount('price', 5000 as unknown as string, 'XAF')),
    ).toBe(invalid('price', 'invalid'));
  });

  // BizTrack: create-product.dto.spec.ts, "3 decimals or above 9,999,999,999 → rejected".
  it('has no more decimals than the currency, and is not beyond ten digits', () => {
    expect(reasonOf(parseAmount('price', '5000.5', 'XAF'))).toBe(
      invalid('price', 'too_precise'),
    );
    expect(reasonOf(parseAmount('price', '1.005', 'AED'))).toBe(
      invalid('price', 'too_precise'),
    );
    expect(parseAmount('price', '9999999999', 'XAF').ok).toBe(true);
    expect(reasonOf(parseAmount('price', '10000000000', 'XAF'))).toBe(
      invalid('price', 'too_large'),
    );
  });
});

describe('a new item', () => {
  it('is goods, stocked, in pieces, with the pack’s usual tax code, unless told otherwise', () => {
    expect(parseNewItem({ name: ' Riz ', price: '5000' }, RULES)).toEqual({
      ok: true,
      value: {
        kind: 'goods',
        sku: null,
        serial: null,
        fields: {
          name: 'Riz',
          description: null,
          categoryId: null,
          brandId: null,
          modelId: null,
          unitId: 'system:piece',
          barcode: null,
          price: '5000',
          cost: null,
          taxCode: 'VAT_STD',
          tracksStock: true,
          packagings: [],
          parts: [],
        },
      },
    });
  });

  // BizTrack: catalog-rules.test.ts, "SERVICE with trackInventory=true → false".
  it('as a service, is never stocked, counts in services, and has no packaging or serial', () => {
    const service = parseNewItem(
      {
        kind: 'service',
        name: 'Installation',
        price: '2000',
        tracksStock: true,
      },
      RULES,
    );
    expect(service).toMatchObject({
      ok: true,
      value: {
        kind: 'service',
        fields: { tracksStock: false, unitId: 'system:service' },
      },
    });
    expect(
      reasonOf(
        parseNewItem(
          {
            kind: 'service',
            name: 'X',
            price: '1',
            packagings: [{ name: 'Lot', quantity: 2 }],
          },
          RULES,
        ),
      ),
    ).toBe(invalid('packagings', 'service'));
    expect(
      reasonOf(
        parseNewItem(
          { kind: 'service', name: 'X', price: '1', serial: 'IMEI' },
          RULES,
        ),
      ),
    ).toBe(invalid('serial', 'needs_stocked_goods'));
  });

  // BizTrack: catalog-rules.test.ts, "serialized SERVICE / without a type / RFID".
  it('has a serial number only as stocked goods, of a known kind', () => {
    expect(
      parseNewItem({ name: 'Phone', price: '90000', serial: 'IMEI' }, RULES),
    ).toMatchObject({ ok: true, value: { serial: 'IMEI' } });
    expect(
      reasonOf(
        parseNewItem({ name: 'Phone', price: '1', serial: 'RFID' }, RULES),
      ),
    ).toBe(invalid('serial', 'invalid'));
    expect(
      reasonOf(
        parseNewItem(
          { name: 'Phone', price: '1', serial: 'IMEI', tracksStock: false },
          RULES,
        ),
      ),
    ).toBe(invalid('serial', 'needs_stocked_goods'));
  });

  it('takes only a tax code the pack lists', () => {
    expect(
      parseNewItem({ name: 'Riz', price: '1', taxCode: 'VAT_EXEMPT' }, RULES),
    ).toMatchObject({ ok: true, value: { fields: { taxCode: 'VAT_EXEMPT' } } });
    expect(
      reasonOf(
        parseNewItem({ name: 'Riz', price: '1', taxCode: '19.25' }, RULES),
      ),
    ).toBe(invalid('taxCode', 'invalid'));
  });

  it('names a model only with its brand', () => {
    expect(
      reasonOf(parseNewItem({ name: 'A15', price: '1', modelId: 'm1' }, RULES)),
    ).toBe(invalid('brandId', 'required'));
  });

  it.each([
    ['no name', { price: '1' }, invalid('name', 'required')],
    ['no price', { name: 'Riz' }, invalid('price', 'invalid')],
    [
      'a negative cost',
      { name: 'Riz', price: '1', cost: '-1' },
      invalid('cost', 'negative'),
    ],
    [
      'an unknown kind',
      { kind: 'bundle', name: 'Riz', price: '1' },
      invalid('kind', 'invalid'),
    ],
    [
      'a bad code',
      { name: 'Riz', price: '1', sku: 'A B' },
      invalid('sku', 'invalid'),
    ],
    [
      'stock kept as text',
      { name: 'Riz', price: '1', tracksStock: 'yes' },
      invalid('tracksStock', 'invalid'),
    ],
    [
      'a description of 2001 characters',
      { name: 'Riz', price: '1', description: 'x'.repeat(2001) },
      invalid('description', 'too_long'),
    ],
  ])('is refused with %s', (_what, input, reason) => {
    expect(reasonOf(parseNewItem(input, RULES))).toBe(reason);
  });
});

describe('packagings', () => {
  const withPackagings = (packagings: unknown) =>
    parseNewItem({ name: 'Eau minérale', price: '300', packagings }, RULES);

  it('hold a whole number of base units, 2 or more, with their own barcode and price if any', () => {
    expect(
      withPackagings([
        { name: 'Pack de 6', quantity: 6, barcode: ' 6001 ', price: '1700' },
        { name: 'Carton', quantity: 24 },
      ]),
    ).toMatchObject({
      ok: true,
      value: {
        fields: {
          packagings: [
            { name: 'Pack de 6', quantity: 6, barcode: '6001', price: '1700' },
            { name: 'Carton', quantity: 24, barcode: null, price: null },
          ],
        },
      },
    });
  });

  it.each([
    [
      'a quantity of 1',
      [{ name: 'Seul', quantity: 1 }],
      invalid('packagings.quantity', 'invalid'),
    ],
    [
      'half a unit',
      [{ name: 'Demi', quantity: 2.5 }],
      invalid('packagings.quantity', 'invalid'),
    ],
    [
      'a quantity as text',
      [{ name: 'Carton', quantity: '24' }],
      invalid('packagings.quantity', 'invalid'),
    ],
    ['no name', [{ quantity: 24 }], invalid('packagings.name', 'required')],
    [
      'two of the same name',
      [
        { name: 'Carton', quantity: 24 },
        { name: 'carton', quantity: 12 },
      ],
      invalid('packagings.name', 'repeated'),
    ],
    [
      'eleven of them',
      Array.from({ length: 11 }, (_, n) => ({
        name: `P${n}`,
        quantity: n + 2,
      })),
      invalid('packagings', 'too_many'),
    ],
    [
      'a price with decimals in francs',
      [{ name: 'Carton', quantity: 24, price: '1.5' }],
      invalid('packagings.price', 'too_precise'),
    ],
  ])('are refused with %s', (_what, packagings, reason) => {
    expect(reasonOf(withPackagings(packagings))).toBe(reason);
  });

  it('never share a barcode with the item or with each other', () => {
    expect(
      reasonOf(
        parseNewItem(
          {
            name: 'Eau',
            price: '300',
            barcode: '6001',
            packagings: [{ name: 'Carton', quantity: 24, barcode: '6001' }],
          },
          RULES,
        ),
      ),
    ).toBe(invalid('barcode', 'repeated'));
    expect(
      barcodesOf({
        barcode: '1',
        packagings: [
          { name: 'A', quantity: 2, barcode: '2', price: null },
          { name: 'B', quantity: 3, barcode: null, price: null },
        ],
      }),
    ).toEqual(['1', '2']);
  });
});

describe('a change to an item', () => {
  // BizTrack: catalog-decisions.test.ts, "type and serial frozen after create".
  it.each([
    ['what it is', { kind: 'service' }, 'kind'],
    ['its serial kind', { serial: 'IMEI' }, 'serial'],
    ['its code', { sku: 'XYZ' }, 'sku'],
  ])('never changes %s', (_what, changes, field) => {
    const result = planItemChange(rice(), changes, RULES, false);
    expect(
      result.ok
        ? 'accepted'
        : `${result.error.code} ${result.error.details?.['field']}`,
    ).toBe(`${CATALOG_ERRORS.ITEM_FIXED} ${field}`);
  });

  // BizTrack: product-pricing.test.ts, "same SKU in another case, or blank → kept".
  it('keeps its code when sent the same code in other letters, or none', () => {
    for (const sku of ['riz-abc234', '', null]) {
      expect(
        planItemChange(rice(), { sku, price: '5500' }, RULES, false),
      ).toEqual({
        ok: true,
        value: { item: rice({ price: '5500' }), changed: ['price'] },
      });
    }
  });

  it('names only the fields that really changed', () => {
    expect(
      planItemChange(
        rice(),
        { price: '5000', cost: '4000', name: 'Riz parfumé 5 kg' },
        RULES,
        false,
      ),
    ).toEqual({
      ok: true,
      value: { item: rice({ cost: '4000' }), changed: ['cost'] },
    });
  });

  it('keeps its unit and stock keeping while in use, and may change them before', () => {
    for (const changes of [
      { unitId: 'system:kilogram' },
      { tracksStock: false },
    ]) {
      expect(reasonOf(planItemChange(rice(), changes, RULES, true))).toBe(
        `${CATALOG_ERRORS.ITEM_IN_USE} measure_fixed`,
      );
      expect(planItemChange(rice(), changes, RULES, false).ok).toBe(true);
    }
  });

  it('keeps stock for an item with serial numbers', () => {
    expect(
      reasonOf(
        planItemChange(
          rice({ serial: 'IMEI' }),
          { tracksStock: false },
          RULES,
          false,
        ),
      ),
    ).toBe(invalid('tracksStock', 'needs_stock_for_serial'));
  });

  it('is refused on an archived item, or when it is not an object', () => {
    expect(
      reasonOf(
        planItemChange(
          rice({ status: 'ARCHIVED' }),
          { price: '1' },
          RULES,
          false,
        ),
      ),
    ).toBe(CATALOG_ERRORS.ITEM_ARCHIVED);
    expect(reasonOf(planItemChange(rice(), 'cheaper', RULES, false))).toBe(
      invalid('changes', 'invalid'),
    );
  });

  it('is deleted only when nothing ever used it', () => {
    expect(reasonOf(judgeItemDelete(true))).toBe(
      `${CATALOG_ERRORS.ITEM_IN_USE} delete`,
    );
    expect(judgeItemDelete(false).ok).toBe(true);
  });
});

describe('the margin', () => {
  // BizTrack: product-pricing.test.ts, "margin(3000, 2000) = 33.3; cost 0 → null; price 0 → null; (2000, 3000) → −50".
  it('is what is left of the price once the cost is paid, in percent', () => {
    expect(marginOf('3000', '2000')).toBe('33.3');
    expect(marginOf('2000', '3000')).toBe('-50.0');
    expect(marginOf('3000', null)).toBeNull();
    expect(marginOf('3000', '0')).toBeNull();
    expect(marginOf('0', '2000')).toBeNull();
  });
});
