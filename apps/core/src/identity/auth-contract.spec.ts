import {
  WAIT_REFUSALS,
  codeChannel,
  signInWithPasswordRequest,
} from '@hk/contracts/core-api';
import { CHANNELS } from '@hk/core/comms/domain';
import { IDENTITY_ERRORS, PASSWORD_RULES } from '@hk/core/identity/domain';

/**
 * The contract of /auth (@hk/contracts/core-api) cannot import core, so
 * what it copies from core is checked against core here.
 */
describe('the contract of signing up and signing in, against core', () => {
  it('knows the channels core sends codes on', () => {
    expect([...codeChannel.options].sort()).toEqual([...CHANNELS].sort());
  });

  it('names refusals core has', () => {
    const codes: string[] = Object.values(IDENTITY_ERRORS);
    for (const code of WAIT_REFUSALS) {
      expect(codes).toContain(code);
    }
  });

  it('lets a too-long password reach core, which says why it is refused', () => {
    const tooLong = 'A1b'.repeat(PASSWORD_RULES.maxLength);
    expect(tooLong.length).toBeGreaterThan(PASSWORD_RULES.maxLength);

    expect(
      signInWithPasswordRequest.safeParse({
        identifier: '+237600000001',
        password: tooLong,
      }).success,
    ).toBe(true);
  });
});
