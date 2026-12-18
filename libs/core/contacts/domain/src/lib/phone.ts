import { parseLocalPhoneNumber } from '@hk/core/comms/domain';
import { DomainError, err, type Result } from '@hk/platform/universal';
import { CONTACT_ERRORS } from './errors';

/**
 * A contact's phone number, as a person types it: with its country code
 * ("+237 677 23 45 12"), or the local way ("677 23 45 12"), which is read
 * as a number of the contact's own country (ADR 0116). Stored in E.164.
 */
export const parseContactPhone = (
  input: unknown,
  /** ISO 3166-1 alpha-2: the contact's country. */
  region: string,
): Result<string> => {
  const invalid = err(
    new DomainError(CONTACT_ERRORS.FIELD_INVALID, 'A field is not valid.', {
      details: { field: 'phones', reason: 'number_invalid' },
    }),
  );
  const parsed = parseLocalPhoneNumber(input, region);
  return parsed.ok ? parsed : invalid;
};
