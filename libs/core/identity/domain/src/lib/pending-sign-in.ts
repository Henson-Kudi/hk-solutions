import { isAuthenticatorCode } from './authenticator';
import type { SecondStepMethod, SignInMethod } from './session';

/**
 * The second step of a sign-in (ADR 0087, ADR 0088).
 *
 * A person with an authenticator who gets their password or sign-in code
 * right does not get a session yet. They get a pending sign-in: a token that
 * lives five minutes and works once, which they hand back with a code from
 * the app or a backup code. Only then does the session start.
 *
 * Only a hash of the token is stored, as for session tokens: the token is
 * too long to guess, so a plain hash cannot be reversed.
 */
export const PENDING_SIGN_IN_RULES = {
  /** How long the second step waits. */
  ttlSeconds: 5 * 60,
  /** Wrong codes before the pending sign-in is dead and sign-in starts again. */
  maxChecks: 5,
} as const;

/** The first steps that can need a second: a passkey is already two factors. */
export type PendingSignInMethod = Extract<SignInMethod, 'password' | 'otp'>;

export interface PendingSignIn {
  id: string;
  tokenHash: string;
  userId: string;
  /** How the first step was proved; the session keeps it. */
  method: PendingSignInMethod;
  deviceName: string | null;
  /** Wrong codes so far. */
  checks: number;
  createdAt: string;
  expiresAt: string;
}

/** When a pending sign-in made at `now` stops working. */
export const pendingSignInExpiry = (now: Date): string =>
  new Date(
    now.getTime() + PENDING_SIGN_IN_RULES.ttlSeconds * 1000,
  ).toISOString();

export type PendingSignInVerdict = 'live' | 'expired' | 'exhausted';

/** Whether a pending sign-in may still be finished at `now`. */
export const judgePendingSignIn = (
  pending: PendingSignIn,
  now: Date,
): PendingSignInVerdict => {
  if (pending.expiresAt <= now.toISOString()) return 'expired';
  if (pending.checks >= PENDING_SIGN_IN_RULES.maxChecks) return 'exhausted';
  return 'live';
};

/** Which second step a code is: six digits from the app, else a backup code. */
export const secondStepMethodOf = (code: string): SecondStepMethod =>
  isAuthenticatorCode(code) ? 'authenticator' : 'backup_code';
