import { CORE_STEP_UP_ACTIONS } from '@hk/contracts/core-api';
import type { PersonPrincipal } from '@hk/platform/internal-auth';
import { FixedClock } from '@hk/platform/universal';
import { waivesStepUp } from './step-up-waiver';

const person = (over: Partial<PersonPrincipal> = {}): PersonPrincipal => ({
  kind: 'person',
  userId: '018f0000-0000-7000-8000-0000000000a1',
  sessionId: '018f0000-0000-7000-8000-0000000000a2',
  signedInAt: '2026-12-12T09:00:00.000Z',
  setupOnly: true,
  issuer: 'gateway',
  tokenId: 'token-1',
  ...over,
});
const at = (now: string) => waivesStepUp(new FixedClock(now));

describe('when core runs an action without a step-up (ADR 0095)', () => {
  it('is for the two first factors only, of every action there is', () => {
    const waive = at('2026-12-12T09:05:00.000Z');
    expect(
      CORE_STEP_UP_ACTIONS.map(({ action }) => action).filter((action) =>
        waive(person(), action),
      ),
    ).toEqual(['core.passkeys.add', 'core.authenticator.turn_on']);
  });

  it('is for ten minutes after signing in, and no longer', () => {
    const add = 'core.passkeys.add';
    expect(at('2026-12-12T09:10:00.000Z')(person(), add)).toBe(true);
    expect(at('2026-12-12T09:10:00.001Z')(person(), add)).toBe(false);
  });

  it('is never for a session that is not setup-only', () => {
    expect(
      at('2026-12-12T09:01:00.000Z')(
        person({ setupOnly: false }),
        'core.passkeys.add',
      ),
    ).toBe(false);
  });
});
