import {
  AsYouType,
  getCountries,
  getCountryCallingCode,
  parsePhoneNumberFromString,
  validatePhoneNumberLength,
  type CountryCode,
} from 'libphonenumber-js';
import { latinDigits } from './digits';

export type { CountryCode };

/**
 * Phone numbers the way core checks them (libs/core/comms, address.ts):
 * libphonenumber-js with its small data set, numbers kept as E.164
 * ("+237671234567"). What the field accepts, core accepts.
 */

export interface PhoneCountry {
  readonly code: CountryCode;
  /** In the person's language: "Cameroun", "الكاميرون". */
  readonly name: string;
  /** Without the plus: "237". */
  readonly callingCode: string;
}

/** Every country the library knows, named and sorted in the locale's way. */
export function phoneCountries(locale: string): PhoneCountry[] {
  const names = new Intl.DisplayNames([locale], { type: 'region' });
  const collator = new Intl.Collator(locale, { sensitivity: 'base' });
  return getCountries()
    .map((code) => ({
      code,
      name: names.of(code) ?? code,
      callingCode: getCountryCallingCode(code),
    }))
    .sort((a, b) => collator.compare(a.name, b.name));
}

/** What is wrong with a number, or null when core would take it. */
export type PhoneProblem =
  /** It has no country: the person typed digits and chose none. */
  | 'no_country'
  | 'too_short'
  | 'too_long'
  /** Not a number its country could have issued. */
  | 'invalid';

const E164 = /^\+[1-9]\d{7,14}$/;

export function phoneProblem(value: string): PhoneProblem | null {
  const compact = value.replace(/[\s().-]+/g, '');
  if (!compact.startsWith('+')) return 'no_country';
  if (!/^\+\d+$/.test(compact)) return 'invalid';
  switch (validatePhoneNumberLength(compact)) {
    case undefined:
      break;
    case 'TOO_SHORT':
      return 'too_short';
    case 'TOO_LONG':
      return 'too_long';
    default:
      return 'invalid';
  }
  const parsed = parsePhoneNumberFromString(compact);
  return E164.test(compact) && parsed?.isValid() && parsed.number === compact
    ? null
    : 'invalid';
}

/** What the field shows and what it gives the form, after a keystroke. */
export interface TypedPhone {
  readonly country: CountryCode | undefined;
  /** E.164 as far as typed ("+23767"), or the bare digits with no country. */
  readonly value: string;
  /** The national number as the country writes it: "6 71 23 45 67". */
  readonly display: string;
}

/**
 * Reads what the person typed or pasted. A number that starts with "+"
 * names its own country, and the field moves to it: a paste of
 * "+971 50 123 4567" chooses the UAE. A national number keeps the chosen
 * country, and a trunk 0 ("07700 900123" in the UK) is dropped.
 */
export function readPhone(
  text: string,
  country: CountryCode | undefined,
): TypedPhone {
  const clean = latinDigits(text)
    .replace(/[^\d+]/g, '')
    .replace(/(?!^)\+/g, '');
  if (clean === '') return { country, value: '', display: '' };
  if (clean.startsWith('+')) {
    const international = new AsYouType();
    const formatted = international.input(clean);
    const named = international.getCountry();
    if (named === undefined)
      return {
        country,
        value: international.getNumberValue() ?? clean,
        display: formatted,
      };
    const value = international.getNumberValue() ?? clean;
    return {
      country: named,
      value,
      display: national(
        value,
        new AsYouType(named).input(international.getNationalNumber()),
      ),
    };
  }
  if (country === undefined) return { country, value: clean, display: clean };
  const typing = new AsYouType(country);
  const typed = typing.input(clean);
  const value = typing.getNumberValue() ?? '';
  return { country, value, display: national(value, typed) };
}

/**
 * A whole number as its country writes it, trunk 0 included ("050 123
 * 4567" in the UAE); a part of one as typed so far.
 */
function national(value: string, typed: string): string {
  const parsed = parsePhoneNumberFromString(value);
  return parsed?.isValid() ? parsed.formatNational() : typed;
}

/** The field's start from a stored number: its country and how it shows. */
export function showPhone(
  value: string,
  fallback: CountryCode | undefined,
): TypedPhone {
  if (value === '') return { country: fallback, value, display: '' };
  const read = readPhone(value, fallback);
  return { ...read, value };
}
