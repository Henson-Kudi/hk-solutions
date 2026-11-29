import { parsePhoneNumber } from '@hk/core/comms/domain';
import type { CountryCode } from '@hk/country-packs/kernel';
import { DomainError, err, type Result } from '@hk/platform/universal';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { CONTACT_ERRORS } from './errors';

/**
 * A contact's phone number, as a person types it: with its country code
 * ("+237 677 23 45 12"), or the local way ("677 23 45 12"), which is read
 * as a number of the business's own country. Stored in E.164.
 */
export const parseContactPhone = (
  input: unknown,
  region: CountryCode,
): Result<string> => {
  const invalid = err(
    new DomainError(CONTACT_ERRORS.FIELD_INVALID, 'A field is not valid.', {
      details: { field: 'phones', reason: 'number_invalid' },
    }),
  );
  if (typeof input !== 'string') return invalid;
  const compact = input.replace(/[\s().-]+/g, '');
  if (compact.startsWith('+')) {
    const international = parsePhoneNumber(compact);
    return international.ok ? international : invalid;
  }
  // Digits only reach the library: nothing else is a local number.
  if (!/^\d{4,15}$/.test(compact)) return invalid;
  const parsed = parsePhoneNumberFromString(compact, region);
  if (!parsed || !parsed.isValid()) return invalid;
  return parsePhoneNumber(parsed.number);
};
