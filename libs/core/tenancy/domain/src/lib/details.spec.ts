import { ADDRESS_ERRORS } from '@hk/country-packs/kernel';
import type { Result } from '@hk/platform/universal';
import {
  DETAILS_RULES,
  DETAILS_SETTING_KEY,
  addressPrefill,
  businessDetailsSetting,
  parseOpeningHours,
  parseWebsite,
} from './details';
import { TENANCY_ERRORS } from './errors';
import { applySettingPatch, resolveSetting } from './settings';
import { createTestBusinessPack } from './test-pack';

// The made-up country of the tenancy tests: street, city (required), zone.
const pack = createTestBusinessPack();
// Phone numbers are read as Cameroon's here only because libphonenumber-js
// knows real numbering plans; nothing else in these tests is Cameroon's.
const definition = businessDetailsSetting({
  addressFormat: pack.address,
  phoneRegion: 'CM',
});

const valueOf = <T>(result: Result<T>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};
const errorOf = <T>(
  result: Result<T>,
): { code: string; details: unknown } | null =>
  result.ok
    ? null
    : { code: result.error.code, details: result.error.toJSON().details };

describe('the details setting', () => {
  it('is a setting key, with nothing set by default', () => {
    expect(definition.key).toBe(DETAILS_SETTING_KEY);
    expect(Object.values(definition.defaults)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it('keeps email and website for the whole business', () => {
    expect(definition.businessOnly).toEqual(['email', 'website']);
  });

  it('reads every field into its canonical form', () => {
    expect(
      valueOf(
        definition.parse({
          address: { line1: '  12 Example Street ', city: 'Testville' },
          phone: '677 23 45 12',
          email: 'Shop@Example.COM',
          website: 'Example.com/Shop',
          hours: { tue: [{ opens: '14:00', closes: '18:00' }], mon: [] },
        }),
      ),
    ).toEqual({
      address: { line1: '12 Example Street', city: 'Testville' },
      phone: '+237677234512',
      email: 'Shop@example.com',
      website: 'https://example.com/Shop',
      hours: { mon: [], tue: [{ opens: '14:00', closes: '18:00' }] },
    });
  });

  it('checks the address against the country format, naming the part', () => {
    expect(
      errorOf(definition.parse({ address: { line1: 'Somewhere' } })),
    ).toEqual({
      code: ADDRESS_ERRORS.PART_REQUIRED,
      details: { part: 'city' },
    });
    expect(
      errorOf(definition.parse({ address: { city: 'A', postalCode: '1' } })),
    ).toEqual({
      code: ADDRESS_ERRORS.PART_UNKNOWN,
      details: { part: 'postalCode' },
    });
  });

  it('refuses an empty address: null is how it is cleared', () => {
    expect(errorOf(definition.parse({ address: { city: '  ' } }))).toEqual({
      code: TENANCY_ERRORS.DETAILS_INVALID,
      details: { field: 'address', reason: 'empty' },
    });
  });

  it.each([
    ['phone', '999 99 99 99'],
    ['phone', 12345],
    ['email', 'not-an-address'],
    ['website', 'not a site'],
  ])('refuses a %s that is not valid, without quoting it', (field, value) => {
    const failure = errorOf(definition.parse({ [field]: value }));
    expect(failure).toEqual({
      code: TENANCY_ERRORS.DETAILS_INVALID,
      details: { field, reason: 'invalid' },
    });
    expect(JSON.stringify(failure)).not.toContain(String(value));
  });

  it('lets a branch override its address, phone and hours, not its email', () => {
    const business = valueOf(
      applySettingPatch(definition, 'business', null, {
        set: {
          phone: '+237677234512',
          email: 'shop@example.com',
          hours: { mon: [{ opens: '08:00', closes: '17:00' }] },
        },
        clear: [],
      }),
    );
    const branch = valueOf(
      applySettingPatch(definition, 'branch', null, {
        set: { phone: '+237677234513' },
        clear: [],
      }),
    );
    const resolved = resolveSetting(definition, business, branch);
    expect(resolved.values.phone).toBe('+237677234513');
    expect(resolved.sources).toEqual({
      address: 'default',
      phone: 'branch',
      email: 'business',
      website: 'default',
      // The business's default hours, which the branch inherits.
      hours: 'business',
    });
    expect(
      errorOf(
        applySettingPatch(definition, 'branch', null, {
          set: { email: 'branch@example.com' },
          clear: [],
        }),
      )?.code,
    ).toBe(TENANCY_ERRORS.SETTING_NOT_OVERRIDABLE);
  });
});

describe('opening hours', () => {
  it('puts days in week order and periods in time order', () => {
    expect(
      valueOf(
        parseOpeningHours({
          sat: [{ opens: '09:00', closes: '13:00' }],
          mon: [
            { opens: '14:00', closes: '24:00' },
            { opens: '08:00', closes: '12:30' },
          ],
        }),
      ),
    ).toEqual({
      mon: [
        { opens: '08:00', closes: '12:30' },
        { opens: '14:00', closes: '24:00' },
      ],
      sat: [{ opens: '09:00', closes: '13:00' }],
    });
  });

  it('lets one period end as the next begins', () => {
    expect(
      parseOpeningHours({
        fri: [
          { opens: '08:00', closes: '12:00' },
          { opens: '12:00', closes: '16:00' },
        ],
      }).ok,
    ).toBe(true);
  });

  it.each([
    ['not an object', [], 'invalid'],
    ['a day that is not a weekday', { monday: [] }, 'unknown_day'],
    ['a day that is not a list', { mon: { opens: '08:00' } }, 'invalid'],
    [
      'a time that is not HH:MM',
      { mon: [{ opens: '8:00', closes: '17:00' }] },
      'invalid',
    ],
    [
      "opening at midnight's end",
      { mon: [{ opens: '24:00', closes: '24:00' }] },
      'invalid',
    ],
    [
      'an hour past 23',
      { mon: [{ opens: '08:00', closes: '25:00' }] },
      'invalid',
    ],
    [
      'a field a period does not have',
      { mon: [{ opens: '08:00', closes: '17:00', note: 'x' }] },
      'invalid',
    ],
    [
      'closing before opening',
      { mon: [{ opens: '17:00', closes: '08:00' }] },
      'closes_before_opens',
    ],
    [
      'past midnight',
      { fri: [{ opens: '20:00', closes: '02:00' }] },
      'closes_before_opens',
    ],
    [
      'overlapping periods',
      {
        mon: [
          { opens: '08:00', closes: '13:00' },
          { opens: '12:00', closes: '17:00' },
        ],
      },
      'overlapping',
    ],
    [
      'too many periods in a day',
      {
        mon: Array.from(
          { length: DETAILS_RULES.periodsPerDay + 1 },
          (_, i) => ({
            opens: `0${i}:00`,
            closes: `0${i}:30`,
          }),
        ),
      },
      'too_many',
    ],
  ])('refuses %s', (_what, input, reason) => {
    expect(errorOf(parseOpeningHours(input))).toEqual({
      code: TENANCY_ERRORS.DETAILS_INVALID,
      details: { field: 'hours', reason },
    });
  });
});

describe('a website', () => {
  it.each([
    ['example.com', 'https://example.com'],
    [
      'HTTP://Shop.Example.com:8080/Path?q=1',
      'http://shop.example.com:8080/Path?q=1',
    ],
    ['  https://example.co.ae  ', 'https://example.co.ae'],
  ])('reads "%s" as %s', (input, expected) => {
    expect(valueOf(parseWebsite(input))).toBe(expected);
  });

  it.each([
    'ftp://example.com',
    'javascript:alert(1)',
    'https://localhost',
    'https://exa mple.com',
    '',
    `https://example.com/${'a'.repeat(DETAILS_RULES.websiteMaxLength)}`,
  ])('refuses "%s"', (input) => {
    expect(parseWebsite(input).ok).toBe(false);
  });
});

describe('the address a screen starts from', () => {
  it('takes the parts the format names from the legal details', () => {
    expect(
      addressPrefill(pack.address, { tax_id: '123456', regime: 'small' }),
    ).toEqual({ region: 'small' });
  });

  it('is null when the legal details have nothing for it', () => {
    expect(addressPrefill(pack.address, { tax_id: '123456' })).toBeNull();
    expect(
      addressPrefill({ lines: pack.address.lines }, { regime: 'small' }),
    ).toBeNull();
  });
});
