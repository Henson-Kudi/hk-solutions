import { PASSKEYS_OFF } from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import type { Passkeys } from '@hk/core/identity/application';
import { AppError } from '@hk/platform/errors';

/**
 * The deployment's passkeys, or the refusal every passkey route gives when
 * they are off (ADR 0085): 404, as for a route that is not there, with a
 * code a client can recognise.
 */
export const passkeysOf = (core: Core): Passkeys => {
  if (core.passkeys) return core.passkeys;
  throw new AppError(PASSKEYS_OFF, 404, 'Passkeys are not available here.');
};
