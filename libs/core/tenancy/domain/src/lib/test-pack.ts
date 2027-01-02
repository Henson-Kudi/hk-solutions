import { COUNTRY_CODES, type CountryCode } from '@hk/country-packs/kernel';
import {
  DomainError,
  err,
  localizedText,
  ok,
  type Result,
} from '@hk/platform/universal';
import type { BusinessPack } from './business';

/**
 * A made-up country, FOR TESTS ONLY.
 *
 * Tenancy's tests must not depend on what a real country asks for: when
 * Cameroon adds a field, these tests should not change. So they run against
 * a pack invented here. Real packs are checked by the country-pack
 * conformance suite.
 *
 *   legal forms      "ltd", "sole"
 *   currencies       XTS (the default), XXX   (ISO 4217's own test codes)
 *   fiscal year      starts in July
 *   registration     tax_id   required, six digits, an ID number
 *                    reg_no   optional, free text
 *                    regime   required, one of "small" or "standard"
 *   address          street; city, required; zone, one of "small" or
 *                    "standard", started from the regime (a real pack
 *                    starts a place from a place, as the UAE's emirate)
 */
const sixDigits = (value: string): Result<string> => {
  const digits = value.replace(/[\s-]/g, '');
  return /^[0-9]{6}$/.test(digits)
    ? ok(digits)
    : err(
        // Like a real pack's validator, the error does not quote the value.
        new DomainError('TEST_TAX_ID_INVALID', 'A tax id is six digits.'),
      );
};

export const TEST_PACK_COUNTRIES: readonly CountryCode[] = COUNTRY_CODES;

export const createTestBusinessPack = (
  code: CountryCode = COUNTRY_CODES[0],
): BusinessPack => ({
  code,
  currencies: { functional: ['XTS', 'XXX'], minorUnits: { XTS: 2, XXX: 0 } },
  // Two zones, so that the default and a choice can be told apart.
  timeZones: ['Africa/Douala', 'Asia/Dubai'],
  fiscal: { defaultYearStartMonth: 7, legalNumbering: [] },
  business: {
    legalForms: [
      {
        key: 'ltd',
        name: localizedText('Limited company', 'Société'),
        ownership: 'company',
      },
      {
        key: 'sole',
        name: localizedText('Sole trader', 'Entrepreneur'),
        ownership: 'sole',
      },
    ],
    registrationFields: [
      {
        key: 'tax_id',
        label: localizedText('Tax id', 'Identifiant fiscal'),
        required: true,
        kind: 'text',
        sensitive: true,
        validate: sixDigits,
      },
      {
        key: 'reg_no',
        label: localizedText('Register number', 'Numéro de registre'),
        required: false,
        kind: 'text',
      },
      {
        key: 'regime',
        label: localizedText('Tax regime', 'Régime'),
        required: true,
        kind: 'select',
        options: [
          { key: 'small', label: localizedText('Small', 'Petit') },
          { key: 'standard', label: localizedText('Standard', 'Normal') },
        ],
      },
    ],
    taxIdField: 'tax_id',
    taxIdValidator: sixDigits,
  },
  address: {
    lines: [
      [
        {
          part: 'line1',
          label: localizedText('Street', 'Rue'),
          required: false,
        },
      ],
      [{ part: 'city', label: localizedText('City', 'Ville'), required: true }],
      [
        {
          part: 'region',
          label: localizedText('Zone', 'Zone'),
          required: false,
          options: [
            { key: 'small', label: localizedText('Small', 'Petite') },
            { key: 'standard', label: localizedText('Standard', 'Normale') },
          ],
        },
      ],
    ],
    prefill: { region: 'regime' },
  },
  // One of each standing, so that what is offered can be told apart (ADR 0144).
  products: { sales: 'AVAILABLE', inventory: 'BETA', payroll: 'UNAVAILABLE' },
});
