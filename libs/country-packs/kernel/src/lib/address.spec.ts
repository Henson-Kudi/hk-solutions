import { createFixturePack } from '../testing/fixture-pack';
import {
  ADDRESS_ERRORS,
  GENERIC_ADDRESS_FORMAT,
  addressLines,
  findAddressFormatIssues,
  parseAddress,
  type AddressFormat,
} from './address';
import { addressFormatFor, createPackRegistry } from './registry';

// The fixture's format: [street] [district, city*] [region: north|south] [P.O. Box].
const format: AddressFormat = createFixturePack().address;

const refused = (input: unknown) => {
  const result = parseAddress(format, input);
  if (result.ok) throw new Error('expected a refusal');
  return {
    code: result.error.code,
    part: result.error.details?.['part'],
    message: result.error.message,
  };
};

describe('parseAddress', () => {
  it('keeps the parts that are filled, trimmed', () => {
    expect(
      parseAddress(format, {
        line1: '  12 Example Street ',
        area: 'Old Town',
        city: 'Sampleville',
        region: 'north',
        poBox: '',
      }),
    ).toEqual({
      ok: true,
      value: {
        line1: '12 Example Street',
        area: 'Old Town',
        city: 'Sampleville',
        region: 'north',
      },
    });
  });

  it('reads nothing filled as no address', () => {
    expect(parseAddress(format, null)).toEqual({ ok: true, value: null });
    expect(parseAddress(format, undefined)).toEqual({ ok: true, value: null });
    expect(parseAddress(format, {})).toEqual({ ok: true, value: null });
    expect(parseAddress(format, { line1: '  ', city: null })).toEqual({
      ok: true,
      value: null,
    });
  });

  it('requires the parts the country requires, once anything is filled', () => {
    expect(refused({ line1: '12 Example Street' })).toMatchObject({
      code: ADDRESS_ERRORS.PART_REQUIRED,
      part: 'city',
    });
  });

  it('refuses a part the country does not show', () => {
    expect(refused({ city: 'Sampleville', postalCode: '12345' })).toMatchObject(
      { code: ADDRESS_ERRORS.PART_UNKNOWN, part: 'postalCode' },
    );
    expect(refused({ city: 'Sampleville', planet: 'Earth' })).toMatchObject({
      code: ADDRESS_ERRORS.PART_UNKNOWN,
      part: 'planet',
    });
  });

  it('refuses a value outside a fixed list', () => {
    expect(refused({ city: 'Sampleville', region: 'east' })).toMatchObject({
      code: ADDRESS_ERRORS.OPTION_UNKNOWN,
      part: 'region',
    });
  });

  it('refuses a part that is too long: 200 for a street line, 100 for the rest', () => {
    expect(
      parseAddress(format, { line1: 'a'.repeat(200), city: 'b'.repeat(100) })
        .ok,
    ).toBe(true);
    expect(
      refused({ line1: 'a'.repeat(201), city: 'Sampleville' }),
    ).toMatchObject({ code: ADDRESS_ERRORS.PART_TOO_LONG, part: 'line1' });
    expect(refused({ city: 'b'.repeat(101) })).toMatchObject({
      code: ADDRESS_ERRORS.PART_TOO_LONG,
      part: 'city',
    });
  });

  it('refuses what is not a set of text parts', () => {
    for (const input of ['12 Example Street', 42, ['Sampleville']]) {
      expect(refused(input).code).toBe(ADDRESS_ERRORS.INVALID);
    }
    expect(refused({ city: 42 })).toMatchObject({
      code: ADDRESS_ERRORS.INVALID,
      part: 'city',
    });
  });

  it('never quotes the address in an error: it is personal data', () => {
    const secret = 'Private Lane 7';
    const error = refused({ line1: secret, region: 'east', city: 'X' });
    expect(JSON.stringify(error)).not.toContain(secret);
    expect(JSON.stringify(error)).not.toContain('east');
  });
});

describe('addressLines', () => {
  const address = {
    line1: '12 Example Street',
    area: 'Old Town',
    city: 'Sampleville',
    region: 'north',
    poBox: '1234',
  };

  it('prints each line of the format, parts side by side, lists by their label, prefixes first', () => {
    expect(addressLines(format, address, 'en')).toEqual([
      '12 Example Street',
      'Old Town, Sampleville',
      'North',
      'P.O. Box 1234',
    ]);
    expect(addressLines(format, address, 'fr')).toEqual([
      '12 Example Street',
      'Old Town, Sampleville',
      'Nord',
      'B.P. 1234',
    ]);
  });

  it('leaves out what is empty', () => {
    expect(addressLines(format, { city: 'Sampleville' }, 'en')).toEqual([
      'Sampleville',
    ]);
  });
});

describe('the generic format, for a country without a pack', () => {
  it('is well formed', () => {
    expect(findAddressFormatIssues(GENERIC_ADDRESS_FORMAT)).toEqual([]);
  });

  it('shows every part, a postal code included, and requires none', () => {
    expect(
      parseAddress(GENERIC_ADDRESS_FORMAT, {
        line1: '1 Sample Road',
        postalCode: '75001',
        city: 'Sample City',
      }),
    ).toEqual({
      ok: true,
      value: {
        line1: '1 Sample Road',
        postalCode: '75001',
        city: 'Sample City',
      },
    });
    expect(
      addressLines(
        GENERIC_ADDRESS_FORMAT,
        { postalCode: '75001', city: 'Sample City', poBox: '9' },
        'en',
      ),
    ).toEqual(['75001, Sample City', 'P.O. Box 9']);
  });

  it('is what a country without a pack gets; a pack country gets its own', () => {
    const fixture = createFixturePack();
    const packs = createPackRegistry([fixture]);
    expect(addressFormatFor(packs, fixture.code)).toBe(fixture.address);
    expect(addressFormatFor(packs, 'FR')).toBe(GENERIC_ADDRESS_FORMAT);
  });
});

describe('findAddressFormatIssues', () => {
  it('needs a street line or a P.O. box', () => {
    expect(
      findAddressFormatIssues({
        lines: [
          [
            {
              part: 'city',
              label: { en: 'City', fr: 'Ville' },
              required: true,
            },
          ],
        ],
      }),
    ).toContain('shows neither a street line nor a P.O. box');
  });

  it('refuses an empty line and an empty list', () => {
    const issues = findAddressFormatIssues({
      lines: [
        [],
        [
          {
            part: 'line1',
            label: { en: 'Street', fr: 'Rue' },
            required: false,
          },
          {
            part: 'region',
            label: { en: 'Region', fr: 'Région' },
            required: false,
            options: [],
          },
        ],
      ],
    });
    expect(issues).toEqual(
      expect.arrayContaining([
        'has an empty line',
        '"region" has an empty list',
      ]),
    );
  });
});
