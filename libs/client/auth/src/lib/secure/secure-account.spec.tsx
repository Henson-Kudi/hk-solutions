import {
  FAKE_AUTHENTICATOR_CODE,
  FAKE_PASSWORD,
  FAKE_STEP_UP_CODE,
  FakeSecurity,
  type FakeSecurityOptions,
} from '@hk/client/data-client';
import {
  ClientProvider,
  DESIGN_SYSTEM_MESSAGES,
} from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import { checkCatalogs, COMMON_MESSAGES, mergeCatalogs } from '@hk/client/i18n';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AUTH_MESSAGES } from '../messages';
import { fakePasskeyDevice, type PasskeyDevice } from '../passkey-device';
import { SecureAccount } from './secure-account';

afterEach(cleanup);

const CATALOGS = mergeCatalogs(
  COMMON_MESSAGES,
  DESIGN_SYSTEM_MESSAGES,
  FORMS_MESSAGES,
  AUTH_MESSAGES,
);

function setup(
  options: FakeSecurityOptions = {},
  passkeys: PasskeyDevice | undefined = fakePasskeyDevice('passkey-1'),
) {
  const security = new FakeSecurity(options);
  const onDone = vi.fn();
  render(
    <ClientProvider locale="en-CM" catalogs={CATALOGS}>
      <SecureAccount security={security} passkeys={passkeys} onDone={onDone} />
    </ClientProvider>,
  );
  return { security, onDone, user: userEvent.setup() };
}

const radio = (name: RegExp) =>
  screen.getByRole('radio', { name }) as HTMLInputElement;
const press = (name: string | RegExp) => screen.getByRole('button', { name });

describe('securing an account', () => {
  it('has every message in French', () => {
    expect(checkCatalogs(AUTH_MESSAGES)).toEqual([]);
  });

  it('offers a passkey first, where the device can make one', () => {
    setup();
    expect(radio(/^Passkey/).checked).toBe(true);
    expect(screen.getByText('Recommended')).toBeTruthy();
  });

  it('offers only the app where the browser has no passkeys', () => {
    setup({}, { ...fakePasskeyDevice('passkey-1'), available: false });
    expect(radio(/^Passkey/).disabled).toBe(true);
    expect(radio(/Authenticator app/).checked).toBe(true);
    expect(screen.getByText(/This browser can’t make passkeys/)).toBeTruthy();
  });

  it('adds a passkey with the name given, without a step-up in a setup-only session', async () => {
    const { security, onDone, user } = setup();
    await user.click(press('Continue'));
    await user.type(screen.getByLabelText(/Name this passkey/), 'Work laptop');
    await user.click(press('Add a passkey'));
    expect(await screen.findByText('Passkey “Work laptop” added')).toBeTruthy();
    expect(security.calls).not.toContain('startStepUp');
    await user.click(press('Continue'));
    expect(onDone).toHaveBeenCalled();
  });

  it('asks a new owner to confirm it’s them before the passkey is added', async () => {
    const { security, user } = setup({ stepUpRequired: true });
    await user.click(press('Continue'));
    await user.click(press('Add a passkey'));
    const dialog = await screen.findByRole('dialog', {
      name: 'Confirm it’s you',
    });
    expect(dialog.textContent).toContain('Add a passkey to your account');
    await user.type(screen.getByLabelText(/^Password/), FAKE_PASSWORD);
    await user.type(screen.getByLabelText(/Code we sent/), FAKE_STEP_UP_CODE);
    await user.click(press('Confirm'));
    expect(await screen.findByText('Passkey “This device” added')).toBeTruthy();
    expect(security.passkeyList).toHaveLength(1);
  });

  it('says so when the passkey prompt is closed, and adds nothing', async () => {
    const { security, user } = setup({}, fakePasskeyDevice());
    await user.click(press('Continue'));
    await user.click(press('Add a passkey'));
    expect(
      await screen.findByText(
        'The passkey prompt was closed. Add it when you’re ready.',
      ),
    ).toBeTruthy();
    expect(security.calls).not.toContain('addPasskey');
  });

  it('turns to the app where core has passkeys off', async () => {
    const { user } = setup({ passkeysOn: false });
    await user.click(press('Continue'));
    await user.click(press('Add a passkey'));
    await waitFor(() => expect(radio(/^Passkey/).disabled).toBe(true));
    expect(radio(/Authenticator app/).checked).toBe(true);
  });

  it('sets up the app: scan, a code, then the backup codes, saved before going on', async () => {
    const { security, onDone, user } = setup();
    await user.click(screen.getByText('Authenticator app'));
    await user.click(press('Continue'));

    expect(
      await screen.findByRole('img', {
        name: 'QR code to scan with your authenticator app',
      }),
    ).toBeTruthy();
    // The key as text, in groups, for someone who cannot scan.
    expect(screen.getByText('JBSW Y3DP EHPK 3PXP')).toBeTruthy();
    await user.click(press('I’ve added it'));

    await user.type(
      screen.getByLabelText(/Code from your authenticator app/),
      '000000',
    );
    expect(await screen.findByText(/That code isn’t right/)).toBeTruthy();
    await user.type(
      screen.getByLabelText(/Code from your authenticator app/),
      FAKE_AUTHENTICATOR_CODE,
    );

    expect(await screen.findByText('The authenticator app is on')).toBeTruthy();
    const codes = screen.getByRole('list', { name: 'Backup codes' });
    expect(codes.querySelectorAll('li')).toHaveLength(10);
    const onward = press('Continue');
    expect(onward.hasAttribute('disabled')).toBe(true);
    await user.click(screen.getByText('I have saved my backup codes'));
    await user.click(press('Continue'));
    expect(onDone).toHaveBeenCalled();
    expect((await security.authenticatorStatus()).on).toBe(true);
  });

  it('asks a new owner to confirm before the app is turned on, and checks the code once', async () => {
    const { security, user } = setup({
      stepUpRequired: true,
      factor: 'code',
    });
    await user.click(screen.getByText('Authenticator app'));
    await user.click(press('Continue'));
    await user.click(
      await screen.findByRole('button', { name: 'I’ve added it' }),
    );
    await user.type(
      screen.getByLabelText(/Code from your authenticator app/),
      FAKE_AUTHENTICATOR_CODE,
    );
    // Closed: nothing is on, and the screen waits where it was.
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await security.authenticatorStatus()).on).toBe(false);

    await user.click(press('Turn on'));
    await user.type(
      await screen.findByLabelText(/Code we sent/),
      FAKE_STEP_UP_CODE,
    );
    expect(await screen.findByText('The authenticator app is on')).toBeTruthy();
    expect(
      security.calls.filter((c) => c === 'checkAuthenticator'),
    ).toHaveLength(1);
  });

  it('counts the account as secured when the app is on already', async () => {
    const { security, onDone, user } = setup();
    await security.setUpAuthenticator();
    await security.checkAuthenticator({ code: FAKE_AUTHENTICATOR_CODE });
    await security.turnOnAuthenticator({ idempotencyKey: 'elsewhere' });
    await user.click(screen.getByText('Authenticator app'));
    await user.click(press('Continue'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });
});
