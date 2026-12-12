import { roleRequiresStrongFactor } from './access';
import {
  STRONG_FACTOR_RULES,
  isSetupOnly,
  maySetUpWithoutStepUp,
  wouldRemoveLastStrongFactor,
} from './strong-factor';

describe('who must have a passkey or the authenticator (ADR 0094)', () => {
  it('is every owner, and anyone whose role is marked', () => {
    expect(
      roleRequiresStrongFactor({ key: 'owner', requiresStrongFactor: false }),
    ).toBe(true);
    expect(
      roleRequiresStrongFactor({ key: 'cashier', requiresStrongFactor: false }),
    ).toBe(false);
    expect(
      roleRequiresStrongFactor({ key: null, requiresStrongFactor: true }),
    ).toBe(true);
  });

  it('makes a session setup-only while someone who must have one has neither', () => {
    const none = { hasPasskey: false, hasAuthenticator: false };
    expect(isSetupOnly({ required: true, ...none })).toBe(true);
    expect(isSetupOnly({ required: false, ...none })).toBe(false);
    expect(
      isSetupOnly({
        required: true,
        hasPasskey: true,
        hasAuthenticator: false,
      }),
    ).toBe(false);
    expect(
      isSetupOnly({
        required: true,
        hasPasskey: false,
        hasAuthenticator: true,
      }),
    ).toBe(false);
  });
});

describe('removing the last one', () => {
  const required = { required: true, hasPasskey: true };

  it('is refused for someone who must have one', () => {
    expect(
      wouldRemoveLastStrongFactor(
        { ...required, passkeys: 1, hasAuthenticator: false },
        'passkey',
      ),
    ).toBe(true);
    expect(
      wouldRemoveLastStrongFactor(
        { ...required, hasPasskey: false, passkeys: 0, hasAuthenticator: true },
        'authenticator',
      ),
    ).toBe(true);
  });

  it('is allowed while another remains, or for someone who need not have one', () => {
    expect(
      wouldRemoveLastStrongFactor(
        { ...required, passkeys: 2, hasAuthenticator: false },
        'passkey',
      ),
    ).toBe(false);
    expect(
      wouldRemoveLastStrongFactor(
        { ...required, passkeys: 1, hasAuthenticator: true },
        'passkey',
      ),
    ).toBe(false);
    expect(
      wouldRemoveLastStrongFactor(
        { ...required, passkeys: 1, hasAuthenticator: true },
        'authenticator',
      ),
    ).toBe(false);
    expect(
      wouldRemoveLastStrongFactor(
        {
          required: false,
          hasPasskey: true,
          passkeys: 1,
          hasAuthenticator: false,
        },
        'passkey',
      ),
    ).toBe(false);
  });
});

describe('setting up the first one without a step-up', () => {
  const signedInAt = '2026-12-12T10:00:00.000Z';

  it('is allowed for ten minutes after signing in, and not after', () => {
    expect(STRONG_FACTOR_RULES.setupWithoutStepUpSeconds).toBe(600);
    expect(maySetUpWithoutStepUp(signedInAt, '2026-12-12T10:10:00.000Z')).toBe(
      true,
    );
    expect(maySetUpWithoutStepUp(signedInAt, '2026-12-12T10:10:00.001Z')).toBe(
      false,
    );
    // A clock that says the sign-in is in the future proves nothing.
    expect(maySetUpWithoutStepUp(signedInAt, '2026-12-12T09:59:59.000Z')).toBe(
      false,
    );
  });
});
