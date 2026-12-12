/**
 * A passkey or the authenticator app, required (ADR 0087, ADR 0094).
 *
 * An owner of a business, and anyone whose role in a business is marked as
 * requiring it, must have a passkey or the authenticator app on (either, or
 * both). Until they do, their session can only set one up or sign out: it
 * is "setup-only". The rule is asked on every request, so a role marked
 * today applies on the next request, not at the next sign-in.
 */
export const STRONG_FACTOR_RULES = {
  /**
   * For this long after signing in, a setup-only session may add its first
   * passkey or turn on the authenticator without a step-up: the sign-in
   * has just proved the password or a code.
   */
  setupWithoutStepUpSeconds: 10 * 60,
} as const;

/** What is known about a person, to judge the rule. */
export interface StrongFactorFacts {
  /** They own a business, or hold a role that requires a strong factor. */
  required: boolean;
  hasPasskey: boolean;
  hasAuthenticator: boolean;
}

/** May they only set up a passkey or the authenticator, and sign out? */
export const isSetupOnly = (facts: StrongFactorFacts): boolean =>
  facts.required && !facts.hasPasskey && !facts.hasAuthenticator;

/**
 * Would removing this one leave someone who must have a strong factor
 * with none? `removing` is the passkey being removed, or the authenticator.
 */
export const wouldRemoveLastStrongFactor = (
  facts: StrongFactorFacts & { passkeys: number },
  removing: 'passkey' | 'authenticator',
): boolean => {
  if (!facts.required) return false;
  const passkeysLeft = facts.passkeys - (removing === 'passkey' ? 1 : 0);
  const authenticatorLeft =
    facts.hasAuthenticator && removing !== 'authenticator';
  return passkeysLeft <= 0 && !authenticatorLeft;
};

/**
 * May a setup-only session add its first factor without a step-up? Only
 * within ten minutes of signing in.
 */
export const maySetUpWithoutStepUp = (
  signedInAt: string,
  now: string,
): boolean => {
  const elapsed = Date.parse(now) - Date.parse(signedInAt);
  return (
    elapsed >= 0 &&
    elapsed <= STRONG_FACTOR_RULES.setupWithoutStepUpSeconds * 1000
  );
};
