/**
 * The authenticator app (ADR 0087): codes from an app on the person's phone,
 * by RFC 6238 (TOTP), and the backup codes that stand in for it.
 *
 * Setting one up is "prepare, then commit". Preparing shows the secret and
 * the backup codes once, and changes nothing that matters. Committing turns
 * them on, after a step-up (ADR 0086), and shows no secret: a step-up route's
 * answer is kept by the idempotency layer, and a secret must never be.
 */

export const AUTHENTICATOR_RULES = {
  /** RFC 6238 as every app uses it: SHA-1, six digits, thirty seconds. */
  digits: 6,
  periodSeconds: 30,
  /** Steps accepted either side of now, for a phone's clock that is off. */
  driftSteps: 1,
  /** 160 random bits, as RFC 4226 recommends. */
  secretBytes: 20,
  /** How long a prepared authenticator waits to be checked and turned on. */
  pendingTtlSeconds: 10 * 60,
  /** Wrong codes while checking a prepared one, before it is dropped. */
  maxChecks: 5,
} as const;

/** Letters and digits no one mistakes for another: no 0, 1, I, L or O. */
export const BACKUP_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export const BACKUP_CODE_RULES = {
  count: 10,
  length: 10,
  /** At or below this many unused, the person is told to make new ones. */
  fewLeft: 3,
} as const;

/** The secret, encrypted, with the id of the key it was encrypted with. */
export interface SealedSecret {
  readonly ciphertext: string;
  readonly keyId: string;
}

export type AuthenticatorStatus = 'pending' | 'active';

/** A person's authenticator. At most one per person. */
export interface Authenticator {
  readonly userId: string;
  readonly status: AuthenticatorStatus;
  readonly secret: SealedSecret;
  /** For a pending one: when a right code proved the app has the secret. */
  readonly checkedAt: string | null;
  /** For a pending one: wrong codes so far. */
  readonly checks: number;
  /**
   * The last time step a code was accepted for. A code for this step or an
   * earlier one is refused: each code works once.
   */
  readonly lastStep: number | null;
  readonly createdAt: string;
  /** When it was turned on. Null while pending. */
  readonly confirmedAt: string | null;
  /** For a pending one: when it is dropped. Null once on. */
  readonly expiresAt: string | null;
}

export const pendingAuthenticatorExpiry = (now: Date): string =>
  new Date(
    now.getTime() + AUTHENTICATOR_RULES.pendingTtlSeconds * 1000,
  ).toISOString();

/** Whether a prepared authenticator can still be checked or turned on. */
export const isPendingAuthenticatorUsable = (
  authenticator: Authenticator | null,
  now: string,
): authenticator is Authenticator =>
  authenticator !== null &&
  authenticator.status === 'pending' &&
  authenticator.expiresAt !== null &&
  authenticator.expiresAt > now &&
  authenticator.checks < AUTHENTICATOR_RULES.maxChecks;

/** Whether a value has the shape of an app's code: six digits. */
export const isAuthenticatorCode = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9]{6}$/.test(value);

/**
 * A backup code as typed, made canonical: upper case, without spaces or
 * dashes. Null when it cannot be one.
 */
export const normalizeBackupCode = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.length > 40) return null;
  const code = value.replace(/[\s-]/g, '').toUpperCase();
  if (code.length !== BACKUP_CODE_RULES.length) return null;
  for (const char of code) {
    if (!BACKUP_CODE_ALPHABET.includes(char)) return null;
  }
  return code;
};

/** A backup code as shown: "ABCDE-FGHJK". */
export const formatBackupCode = (code: string): string =>
  `${code.slice(0, 5)}-${code.slice(5)}`;
