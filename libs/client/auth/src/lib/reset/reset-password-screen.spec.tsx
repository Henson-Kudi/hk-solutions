import {
  ClientProvider,
  DESIGN_SYSTEM_MESSAGES,
} from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import { COMMON_MESSAGES, mergeCatalogs } from '@hk/client/i18n';
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AuthProvider } from '../auth-provider';
import { FAKE_CODE, FakeAuth, type FakeAccount } from '../fake-auth';
import { AUTH_MESSAGES } from '../messages';
import { SessionStore } from '../session-store';
import { ResetPasswordScreen } from './reset-password-screen';

afterEach(cleanup);

const CATALOGS = mergeCatalogs(
  COMMON_MESSAGES,
  DESIGN_SYSTEM_MESSAGES,
  FORMS_MESSAGES,
  AUTH_MESSAGES,
);

// Every value is made up; the numbers are in ranges Cameroon uses.
const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const NEW_PASSWORD = 'Lagoon58-amber'; // gitleaks:allow (made up for the tests)
const ADA: FakeAccount = {
  name: 'Ada Example',
  identifier: '+237671234567',
  password: PASSWORD,
};
const BEA: FakeAccount = {
  name: 'Bea Example',
  identifier: 'bea@example.com',
  password: PASSWORD,
  authenticatorCode: '135790',
};

function setup(identifier?: string) {
  const port = new FakeAuth({ accounts: [ADA, BEA] });
  const store = new SessionStore({ port, askMs: 1 });
  const props = { onBack: vi.fn(), onReset: vi.fn() };
  render(
    <ClientProvider locale="en-CM" catalogs={CATALOGS}>
      <AuthProvider store={store}>
        <ResetPasswordScreen
          {...props}
          identifier={identifier}
          defaultCountry="CM"
        />
      </AuthProvider>
    </ClientProvider>,
  );
  return { port, ...props, user: userEvent.setup() };
}

const codeBox = () => screen.getByRole('textbox', { name: /^Code/ });
const newPasswordBox = () => screen.getByLabelText(/^New password/);
const rule = (name: RegExp) =>
  within(screen.getByRole('list', { name: 'Password rules' }))
    .getAllByRole('listitem')
    .find((item) => name.test(item.textContent ?? ''))?.textContent;

async function askForCode(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Send me a code' }));
  expect(await screen.findByText('Code sent')).toBeTruthy();
}

describe('the reset-password screen', () => {
  it('starts from what was typed at sign-in, and resets with the code and a new password', async () => {
    const { user, port, onReset } = setup(ADA.identifier);
    expect(
      screen.getByRole('textbox', { name: /Phone number/ }),
    ).toHaveProperty('value', '6 71 23 45 67');
    await askForCode(user);

    await user.type(codeBox(), FAKE_CODE);
    await user.type(newPasswordBox(), NEW_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Reset password' }));

    await waitFor(() => expect(onReset).toHaveBeenCalled());
    await expect(
      port.signInWithPassword({
        identifier: ADA.identifier,
        password: NEW_PASSWORD,
      }),
    ).resolves.toMatchObject({ outcome: 'signed_in' });
  });

  it('ticks each rule as it is met, and names what is missing', async () => {
    const { user, port } = setup(ADA.identifier);
    await askForCode(user);
    expect(rule(/capital/)).toBe('A capital letter, not yet');

    await user.type(newPasswordBox(), 'Lagoon');
    expect(rule(/capital/)).toBe('A capital letter, met');
    expect(rule(/8 characters/)).toBe('8 characters or more, not yet');
    expect(rule(/number/)).toBe('A number, not yet');

    await user.type(codeBox(), FAKE_CODE);
    await user.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(await screen.findByText('That password is too short.')).toBeTruthy();
    expect(port.calls).not.toContain('resetPassword');
  });

  it('refuses a password built from the number, which the rules do not show', async () => {
    const { user, port } = setup(ADA.identifier);
    await askForCode(user);
    await user.type(codeBox(), FAKE_CODE);
    await user.type(newPasswordBox(), 'Aa237671234567');
    await user.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(
      await screen.findByText(
        'Don’t use your name, phone number or email in your password.',
      ),
    ).toBeTruthy();
    expect(port.calls).not.toContain('resetPassword');
  });

  it('asks a person with an authenticator for its code too', async () => {
    const { user, onReset } = setup(BEA.identifier);
    expect(screen.getByRole('textbox', { name: /Email/ })).toHaveProperty(
      'value',
      BEA.identifier,
    );
    await askForCode(user);
    await user.type(codeBox(), FAKE_CODE);
    await user.type(newPasswordBox(), NEW_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Reset password' }));

    const second = await screen.findByRole('textbox', {
      name: /Code from your authenticator app/,
    });
    expect(
      screen.getByText(
        'Enter the code from your authenticator app, or a backup code.',
      ),
    ).toBeTruthy();
    expect(onReset).not.toHaveBeenCalled();

    await user.type(second, '135790');
    await user.click(screen.getByRole('button', { name: 'Reset password' }));
    await waitFor(() => expect(onReset).toHaveBeenCalled());
  });

  it('says a wrong reset code is wrong', async () => {
    const { user, onReset } = setup(ADA.identifier);
    await askForCode(user);
    await user.type(codeBox(), '000000');
    await user.type(newPasswordBox(), NEW_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(await screen.findByText('That code isn’t right.')).toBeTruthy();
    expect(onReset).not.toHaveBeenCalled();
  });

  it('says what resetting does to the other devices', async () => {
    const { user } = setup(ADA.identifier);
    await askForCode(user);
    expect(
      screen.getByText(
        'Resetting signs you out on your other devices, and lifts any pause on password sign-in.',
      ),
    ).toBeTruthy();
  });

  it('goes back to sign in', async () => {
    const { user, onBack } = setup();
    await user.click(screen.getByRole('link', { name: 'Back to sign in' }));
    expect(onBack).toHaveBeenCalled();
  });
});
