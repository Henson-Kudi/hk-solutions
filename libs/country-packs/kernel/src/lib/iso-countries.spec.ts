import { COUNTRY_CODES } from './country';
import { ISO_COUNTRY_CODES, isIsoCountryCode } from './iso-countries';

describe('ISO_COUNTRY_CODES', () => {
  it('holds the 249 countries of ISO 3166-1, each once, in order', () => {
    expect(ISO_COUNTRY_CODES).toHaveLength(249);
    expect(new Set(ISO_COUNTRY_CODES).size).toBe(249);
    expect([...ISO_COUNTRY_CODES].sort()).toEqual(ISO_COUNTRY_CODES);
  });

  it('holds only codes the platform can name: no typo slips in', () => {
    const names = new Intl.DisplayNames(['en'], {
      type: 'region',
      fallback: 'none',
    });
    const unnamed = ISO_COUNTRY_CODES.filter(
      (code) => names.of(code) === undefined,
    );
    expect(unnamed).toEqual([]);
  });

  it('includes every country that has a pack', () => {
    for (const code of COUNTRY_CODES) {
      expect(isIsoCountryCode(code)).toBe(true);
    }
  });

  it('refuses what is not an assigned code', () => {
    for (const value of ['XX', 'cm', 'FRA', '', 42, null, 'EU', 'UK']) {
      expect(isIsoCountryCode(value)).toBe(false);
    }
  });
});
