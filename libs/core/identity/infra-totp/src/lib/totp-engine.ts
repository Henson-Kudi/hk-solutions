import type { TotpEngine } from '@hk/core/identity/application';
import { AUTHENTICATOR_RULES } from '@hk/core/identity/domain';
import { Secret, TOTP } from 'otpauth';

/**
 * RFC 6238 by the otpauth library (ADR 0087): SHA-1, six digits, thirty
 * seconds, as every authenticator app does it. Only the arithmetic: which
 * step was used last, and so whether a code is used again, is the use
 * case's to judge.
 */
export const createTotpEngine = (): TotpEngine => {
  const common = {
    algorithm: 'SHA1',
    digits: AUTHENTICATOR_RULES.digits,
    period: AUTHENTICATOR_RULES.periodSeconds,
  } as const;

  return {
    newSecret: () =>
      new Secret({ size: AUTHENTICATOR_RULES.secretBytes }).base32,

    uri: ({ secret, issuer, label }) =>
      new TOTP({
        ...common,
        issuer,
        label,
        secret: Secret.fromBase32(secret),
      }).toString(),

    matchStep: ({ secret, code, at }) => {
      const timestamp = at.getTime();
      const delta = TOTP.validate({
        ...common,
        token: code,
        secret: Secret.fromBase32(secret),
        timestamp,
        window: AUTHENTICATOR_RULES.driftSteps,
      });
      return delta === null
        ? null
        : TOTP.counter({ period: common.period, timestamp }) + delta;
    },
  };
};
