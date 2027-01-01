import {
  ApiProblem,
  FAKE_AUTHENTICATOR_CODE,
  FAKE_PASSWORD,
  FAKE_STEP_UP_CODE,
  FakeSecurity,
  type SecurityPort,
} from '@hk/client/data-client';
import {
  ClientProvider,
  DESIGN_SYSTEM_MESSAGES,
} from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import { COMMON_MESSAGES, mergeCatalogs } from '@hk/client/i18n';
import type { StepUpFactor, StepUpStarted } from '@hk/contracts/core-api';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { AUTH_MESSAGES } from '../messages';
import { fakePasskeyDevice } from '../passkey-device';
import { StepUpDialog } from './step-up-dialog';
import { useStepUp } from './use-step-up';
import { StepUpCancelled } from './with-step-up';

afterEach(cleanup);

const CATALOGS = mergeCatalogs(
  COMMON_MESSAGES,
  DESIGN_SYSTEM_MESSAGES,
  FORMS_MESSAGES,
  AUTH_MESSAGES,
);
const KEY = 'key-0001';
const REQUEST = { params: {}, query: {} };

async function started(
  security: FakeSecurity,
  action = 'core.authenticator.turn_on',
): Promise<StepUpStarted> {
  return security.startStepUp({
    action,
    idempotencyKey: KEY,
    request: REQUEST,
  });
}

async function open(
  factor: StepUpFactor,
  verify?: SecurityPort['verifyStepUp'],
) {
  const security = new FakeSecurity({ stepUpRequired: true, factor });
  const onGranted = vi.fn();
  const onCancel = vi.fn();
  const start = await started(security);
  render(
    <ClientProvider locale="en-CM" catalogs={CATALOGS}>
      <StepUpDialog
        started={start}
        security={verify ? { verifyStepUp: verify } : security}
        passkeys={fakePasskeyDevice(factor === 'passkey' ? 'key-1' : undefined)}
        onGranted={onGranted}
        onCancel={onCancel}
      />
    </ClientProvider>,
  );
  return { security, onGranted, onCancel, user: userEvent.setup() };
}

const dialog = () => screen.getByRole('dialog', { name: 'Confirm it’s you' });

describe('the step-up dialog', () => {
  it('shows core’s own summary and where the code went', async () => {
    await open('password_and_code');
    expect(dialog().textContent).toContain('Turn on the authenticator app');
    expect(dialog().textContent).toContain(
      'We sent a code to +237 6•• ••• •90.',
    );
  });

  it('takes the password and the code sent, and hands over the token', async () => {
    const { user, onGranted } = await open('password_and_code');
    await user.type(screen.getByLabelText(/^Password/), FAKE_PASSWORD);
    await user.type(screen.getByLabelText(/Code we sent/), FAKE_STEP_UP_CODE);
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(onGranted).toHaveBeenCalledWith(expect.stringMatching(/^fake-/)),
    );
  });

  it('asks for both before sending anything', async () => {
    const { user, security } = await open('password_and_code');
    await user.type(screen.getByLabelText(/Code we sent/), FAKE_STEP_UP_CODE);
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(
      await screen.findByText('Fill in each box to confirm.'),
    ).toBeTruthy();
    expect(security.calls).not.toContain('verifyStepUp');
  });

  it('says how many tries are left after a wrong answer', async () => {
    const verify = vi.fn(async () => {
      throw new ApiProblem({
        status: 422,
        code: 'IDENTITY_STEP_UP_PROOF_INVALID',
        details: { answersLeft: 2 },
      });
    });
    const { user, onGranted } = await open('code', verify);
    await user.type(screen.getByLabelText(/Code we sent/), '111111');
    expect(
      await screen.findByText('That isn’t right. 2 tries left.'),
    ).toBeTruthy();
    expect(onGranted).not.toHaveBeenCalled();
  });

  it('stops asking once the step-up has expired', async () => {
    const verify = vi.fn(async () => {
      throw new ApiProblem({ status: 409, code: 'IDENTITY_STEP_UP_EXPIRED' });
    });
    const { user } = await open('code', verify);
    await user.type(screen.getByLabelText(/Code we sent/), '111111');
    expect(
      await screen.findByText(
        'This confirmation is no longer open. Close it and try again.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
  });

  it('takes a code from the app, or a backup code instead', async () => {
    const { user, onGranted } = await open('authenticator');
    expect(
      screen.getByLabelText(/Code from your authenticator app/),
    ).toBeTruthy();
    await user.click(
      screen.getByRole('link', { name: 'Use a backup code instead' }),
    );
    expect(screen.getByLabelText(/Backup code/)).toBeTruthy();
    await user.click(
      screen.getByRole('link', { name: 'Use the authenticator app instead' }),
    );
    await user.type(
      screen.getByLabelText(/Code from your authenticator app/),
      FAKE_AUTHENTICATOR_CODE,
    );
    await waitFor(() => expect(onGranted).toHaveBeenCalled());
  });

  it('confirms with a passkey', async () => {
    const { user, onGranted } = await open('passkey');
    await user.click(
      screen.getByRole('button', { name: 'Confirm with a passkey' }),
    );
    await waitFor(() => expect(onGranted).toHaveBeenCalled());
  });

  it('says so when the passkey prompt was closed', async () => {
    const security = new FakeSecurity({
      stepUpRequired: true,
      factor: 'passkey',
    });
    const onGranted = vi.fn();
    render(
      <ClientProvider locale="en-CM" catalogs={CATALOGS}>
        <StepUpDialog
          started={await started(security)}
          security={security}
          passkeys={fakePasskeyDevice()}
          onGranted={onGranted}
          onCancel={vi.fn()}
        />
      </ClientProvider>,
    );
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Confirm with a passkey' }));
    expect(
      await screen.findByText(
        'The passkey prompt was closed. Try again when you’re ready.',
      ),
    ).toBeTruthy();
    expect(onGranted).not.toHaveBeenCalled();
  });

  it('is closed by Cancel', async () => {
    const { user, onCancel } = await open('code');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });
});

describe('useStepUp', () => {
  const body = {
    challengeId: '01940000-0000-7000-8000-0000000000c1',
    response: { id: 'BAUG', rawId: 'BAUG', type: 'public-key', response: {} },
  };

  function AddPasskey({
    security,
    onDone,
  }: {
    readonly security: FakeSecurity;
    readonly onDone: (outcome: string) => void;
  }) {
    const stepUp = useStepUp({ security });
    const [busy, setBusy] = useState(false);
    return (
      <>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            stepUp
              .run(
                {
                  action: 'core.passkeys.add',
                  request: { params: {}, query: {}, body },
                },
                (auth) => security.addPasskey(body, auth),
              )
              .then(
                () => onDone('added'),
                (thrown) =>
                  onDone(
                    thrown instanceof StepUpCancelled ? 'closed' : 'failed',
                  ),
              )
              .finally(() => setBusy(false));
          }}
        >
          Add
        </button>
        {stepUp.dialog}
      </>
    );
  }

  const mount = (security: FakeSecurity) => {
    const onDone = vi.fn();
    render(
      <ClientProvider locale="en-CM" catalogs={CATALOGS}>
        <AddPasskey security={security} onDone={onDone} />
      </ClientProvider>,
    );
    return { onDone, user: userEvent.setup() };
  };

  it('opens the dialog when core asks, and sends the action again once proved', async () => {
    const security = new FakeSecurity({ stepUpRequired: true, factor: 'code' });
    const { onDone, user } = mount(security);
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.type(
      await screen.findByLabelText(/Code we sent/),
      FAKE_STEP_UP_CODE,
    );
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('added'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(security.passkeyList).toHaveLength(1);
  });

  it('opens nothing when core waives it', async () => {
    const security = new FakeSecurity();
    const { onDone, user } = mount(security);
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('added'));
    expect(security.calls).not.toContain('startStepUp');
  });

  it('leaves the action undone when the dialog is closed', async () => {
    const security = new FakeSecurity({ stepUpRequired: true, factor: 'code' });
    const { onDone, user } = mount(security);
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('closed'));
    expect(security.passkeyList).toHaveLength(0);
  });
});
