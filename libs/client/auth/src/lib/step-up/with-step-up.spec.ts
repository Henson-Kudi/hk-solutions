import {
  FakeSecurity,
  FAKE_PASSWORD,
  FAKE_STEP_UP_CODE,
} from '@hk/client/data-client';
import { STEP_UP_REFUSALS } from '@hk/contracts/core-api';
import { StepUpCancelled, withStepUp } from './with-step-up';

// Every value is made up.
const CHALLENGE = '01940000-0000-7000-8000-0000000000c1';
const body = {
  challengeId: CHALLENGE,
  response: { id: 'BAUG', rawId: 'BAUG', type: 'public-key', response: {} },
};
const action = {
  action: 'core.passkeys.add',
  request: { params: {}, query: {}, body },
};
const keys = () => {
  let n = 0;
  return () => `key-${(n += 1)}`;
};

describe('an action that may need a step-up (ADR 0086)', () => {
  it('is sent once, and nothing is asked, when core waives it (ADR 0095)', async () => {
    const security = new FakeSecurity();
    const confirm = vi.fn();
    await withStepUp(action, (auth) => security.addPasskey(body, auth), {
      security,
      confirm,
      newKey: keys(),
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(security.calls).toEqual(['addPasskey']);
  });

  it('is proved for its own key and request, and sent again with the token', async () => {
    const security = new FakeSecurity({ stepUpRequired: true });
    const start = vi.spyOn(security, 'startStepUp');
    const sent: unknown[] = [];
    const added = await withStepUp(
      action,
      (auth) => {
        sent.push(auth);
        return security.addPasskey(body, auth);
      },
      {
        security,
        newKey: keys(),
        confirm: async (started) =>
          (
            await security.verifyStepUp(started.stepUpId, {
              factor: 'password_and_code',
              password: FAKE_PASSWORD,
              code: FAKE_STEP_UP_CODE,
            })
          ).token,
      },
    );
    expect(added.name).toBe('This device');
    expect(start).toHaveBeenCalledWith({
      action: 'core.passkeys.add',
      idempotencyKey: 'key-1',
      request: { params: {}, query: {}, body },
    });
    // The same key both times: core binds the step-up to it.
    expect(sent).toEqual([
      { idempotencyKey: 'key-1' },
      { idempotencyKey: 'key-1', stepUpToken: expect.any(String) },
    ]);
  });

  it('is not done when the person closes it', async () => {
    const security = new FakeSecurity({ stepUpRequired: true });
    await expect(
      withStepUp(action, (auth) => security.addPasskey(body, auth), {
        security,
        confirm: async () => null,
      }),
    ).rejects.toBeInstanceOf(StepUpCancelled);
    expect(security.passkeyList).toHaveLength(0);
  });

  it('passes on every other refusal as it came, without a step-up', async () => {
    const security = new FakeSecurity({ passkeysOn: false });
    const confirm = vi.fn();
    await expect(
      withStepUp(action, (auth) => security.addPasskey(body, auth), {
        security,
        confirm,
      }),
    ).rejects.toMatchObject({ problem: { code: 'IDENTITY_PASSKEYS_OFF' } });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('does not ask twice when the token itself is refused', async () => {
    const security = new FakeSecurity({ stepUpRequired: true });
    await expect(
      withStepUp(action, (auth) => security.addPasskey(body, auth), {
        security,
        confirm: async () => 'a-token-core-never-gave',
      }),
    ).rejects.toMatchObject({ problem: { code: STEP_UP_REFUSALS.INVALID } });
    expect(security.calls.filter((c) => c === 'startStepUp')).toHaveLength(1);
  });
});
