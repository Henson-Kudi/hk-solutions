import {
  ClientProvider,
  DESIGN_SYSTEM_MESSAGES,
} from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import { checkCatalogs, COMMON_MESSAGES, mergeCatalogs } from '@hk/client/i18n';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AuthProvider, useSession } from '../auth-provider';
import { FAKE_CODE, FakeAuth, type FakeAccount } from '../fake-auth';
import { AUTH_MESSAGES } from '../messages';
import { fakePasskeyDevice, type PasskeyDevice } from '../passkey-device';
import { SessionStore } from '../session-store';
import {
  SIGN_IN_KIND_KEY,
  SignInScreen,
  type KindStorage,
  type SignInScreenProps,
} from './sign-in-screen';

afterEach(cleanup);

const CATALOGS = mergeCatalogs(
  COMMON_MESSAGES,
  DESIGN_SYSTEM_MESSAGES,
  FORMS_MESSAGES,
  AUTH_MESSAGES,
);

// Every value is made up; the numbers are in ranges Cameroon uses.
const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const ADA: FakeAccount = {
  name: 'Ada Example',
  identifier: '+237671234567',
  password: PASSWORD,
  passkeyId: 'passkey-ada',
};
const BEA: FakeAccount = {
  name: 'Bea Example',
  identifier: 'bea@example.com',
  password: PASSWORD,
  authenticatorCode: '135790',
  backupCode: 'ABCD-EFGH',
};

function memoryStorage(start: Record<string, string> = {}): KindStorage & {
  readonly items: Record<string, string>;
} {
  const items = { ...start };
  return {
    items,
    getItem: (key) => items[key] ?? null,
    setItem: (key, value) => {
      items[key] = value;
    },
  };
}

function Status() {
  return <output aria-label="session">{useSession().status}</output>;
}

function setup(
  options: {
    readonly port?: FakeAuth;
    readonly storage?: KindStorage;
    readonly passkeyDevice?: PasskeyDevice;
  } & Partial<SignInScreenProps> = {},
) {
  const port =
    options.port ?? new FakeAuth({ accounts: [ADA, BEA], passkeys: true });
  const store = new SessionStore({ port, askMs: 1 });
  const props = {
    onForgotPassword: vi.fn(),
    onCreateAccount: vi.fn(),
    onSignedIn: vi.fn(),
  };
  const storage = options.storage ?? memoryStorage();
  render(
    <ClientProvider locale="en-CM" catalogs={CATALOGS}>
      <AuthProvider store={store}>
        <SignInScreen
          {...props}
          storage={storage}
          passkeyDevice={options.passkeyDevice}
          notice={options.notice}
          // The app passes its country; the tests pass the one of their numbers.
          defaultCountry={options.defaultCountry ?? 'CM'}
        />
        <Status />
      </AuthProvider>
    </ClientProvider>,
  );
  return { port, store, storage, ...props, user: userEvent.setup() };
}

const phoneBox = () => screen.getByRole('textbox', { name: /Phone number/ });
const passwordBox = () => screen.getByLabelText(/^Password/);
const session = () => screen.getByRole('status', { name: 'session' });

async function signedOut() {
  await waitFor(() => expect(session().textContent).toBe('signed_out'));
}

describe('the sign-in screen', () => {
  it('has every message in French, with the English arguments', () => {
    expect(checkCatalogs(AUTH_MESSAGES)).toEqual([]);
  });

  it('opens with the notice the app gives, as after a reset', async () => {
    setup({ notice: 'Your password is changed. Sign in with it.' });
    await signedOut();
    expect(
      screen.getByText('Your password is changed. Sign in with it.'),
    ).toBeTruthy();
  });

  it('signs in with a phone number and a password', async () => {
    const { user, onSignedIn, port } = setup();
    await signedOut();
    await user.type(phoneBox(), '671234567');
    await user.type(passwordBox(), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith('signed_in'));
    expect(session().textContent).toBe('signed_in');
    expect(port.calls).toContain('signInWithPassword');
  });

  it('says a wrong password does not match, without saying which part', async () => {
    const { user } = setup();
    await signedOut();
    await user.type(phoneBox(), '671234567');
    await user.type(passwordBox(), 'not-it');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(
      await screen.findByText(
        'That phone number or email and password don’t match.',
      ),
    ).toBeTruthy();
  });

  it('checks the number before sending anything', async () => {
    const { user, port } = setup();
    await signedOut();
    await user.type(phoneBox(), '6712');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(
      await screen.findByText(
        'This number is too short. Check that it has every digit.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Enter your password.')).toBeTruthy();
    expect(port.calls).not.toContain('signInWithPassword');
  });

  it('shows how long password sign-in is paused, and keeps the other ways open', async () => {
    const { user, port } = setup({ passkeyDevice: fakePasskeyDevice() });
    await signedOut();
    port.failNext('signInWithPassword', {
      status: 429,
      code: 'IDENTITY_ACCOUNT_LOCKED',
      details: { retryAfterSeconds: 3101 },
    });
    await user.type(phoneBox(), '671234567');
    await user.type(passwordBox(), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(
      await screen.findByText('Password sign-in is paused for 52 minutes'),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Send me a code instead' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Sign in with a passkey' }),
    ).toBeTruthy();
  });

  it('says so when HK Solutions cannot be reached', async () => {
    const { user, port } = setup();
    await signedOut();
    port.failNext('signInWithPassword', 'unreachable');
    await user.type(phoneBox(), '671234567');
    await user.type(passwordBox(), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(
      await screen.findByText(
        'HK Solutions can’t be reached. Check your connection and try again.',
      ),
    ).toBeTruthy();
  });

  it('remembers email on this device, but not the address', async () => {
    const storage = memoryStorage();
    const first = setup({ storage });
    await signedOut();
    await first.user.click(screen.getByRole('radio', { name: 'Email' }));
    await first.user.type(
      screen.getByRole('textbox', { name: /Email/ }),
      BEA.identifier,
    );
    expect(storage.items).toEqual({ [SIGN_IN_KIND_KEY]: 'email' });
    cleanup();

    setup({ storage });
    await signedOut();
    const box = screen.getByRole('textbox', { name: /Email/ });
    expect((box as HTMLInputElement).value).toBe('');
    expect(screen.queryByRole('textbox', { name: /Phone number/ })).toBeNull();
  });

  it('passes what was typed to "Forgot it?", and opens sign-up', async () => {
    const { user, onForgotPassword, onCreateAccount } = setup();
    await signedOut();
    await user.type(phoneBox(), '671234567');
    await user.click(screen.getByRole('link', { name: 'Forgot it?' }));
    expect(onForgotPassword).toHaveBeenCalledWith('+237671234567');
    await user.click(screen.getByRole('link', { name: 'Create an account' }));
    expect(onCreateAccount).toHaveBeenCalled();
  });

  describe('with a code', () => {
    it('sends one, shows where it went, and signs in when it is typed', async () => {
      const { user, onSignedIn } = setup();
      await signedOut();
      await user.type(phoneBox(), '671234567');
      await user.click(
        screen.getByRole('button', { name: 'Send me a code instead' }),
      );
      expect(
        await screen.findByRole('heading', { name: 'Enter the code' }),
      ).toBeTruthy();
      expect(screen.getByText('+237•••••567')).toBeTruthy();
      await user.type(screen.getByRole('textbox', { name: /Code/ }), FAKE_CODE);
      await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith('signed_in'));
    });

    it('needs a number first, and sends nothing without one', async () => {
      const { user, port } = setup();
      await signedOut();
      await user.click(
        screen.getByRole('button', { name: 'Send me a code instead' }),
      );
      expect(await screen.findByText('This field is required.')).toBeTruthy();
      expect(port.calls).not.toContain('requestSignInCode');
    });

    it('says how many tries are left after a wrong code', async () => {
      const { user, port } = setup();
      await signedOut();
      await user.type(phoneBox(), '671234567');
      await user.click(
        screen.getByRole('button', { name: 'Send me a code instead' }),
      );
      await screen.findByRole('heading', { name: 'Enter the code' });
      port.failNext('signInWithCode', {
        status: 422,
        code: 'IDENTITY_OTP_INVALID',
        details: { attemptsLeft: 2 },
      });
      await user.type(screen.getByRole('textbox', { name: /Code/ }), '111111');
      expect(
        await screen.findByText('That code isn’t right. 2 tries left.'),
      ).toBeTruthy();
    });

    it('counts down when a new code is asked for too soon', async () => {
      const { user, port } = setup();
      await signedOut();
      await user.type(phoneBox(), '671234567');
      await user.click(
        screen.getByRole('button', { name: 'Send me a code instead' }),
      );
      await screen.findByRole('heading', { name: 'Enter the code' });
      port.failNext('requestSignInCode', {
        status: 429,
        code: 'IDENTITY_OTP_RESEND_TOO_SOON',
        details: { retryAfterSeconds: 42 },
      });
      await user.click(screen.getByRole('link', { name: 'Send a new code' }));
      expect(
        await screen.findByText('You can ask for a new code in 42 seconds.'),
      ).toBeTruthy();
    });

    it('goes back to change the number', async () => {
      const { user } = setup();
      await signedOut();
      await user.type(phoneBox(), '671234567');
      await user.click(
        screen.getByRole('button', { name: 'Send me a code instead' }),
      );
      await screen.findByRole('heading', { name: 'Enter the code' });
      await user.click(
        screen.getByRole('link', { name: 'Use another number or email' }),
      );
      expect(
        await screen.findByRole('heading', { name: 'Sign in' }),
      ).toBeTruthy();
    });
  });

  describe('the second step', () => {
    async function toSecondStep(context: ReturnType<typeof setup>) {
      await signedOut();
      await context.user.click(screen.getByRole('radio', { name: 'Email' }));
      await context.user.type(
        screen.getByRole('textbox', { name: /Email/ }),
        BEA.identifier,
      );
      await context.user.type(passwordBox(), PASSWORD);
      await context.user.click(screen.getByRole('button', { name: 'Sign in' }));
      await screen.findByRole('heading', { name: 'Confirm it’s you' });
    }

    it('asks for the authenticator’s code, then signs in', async () => {
      const context = setup();
      await toSecondStep(context);
      expect(context.onSignedIn).not.toHaveBeenCalled();
      await context.user.type(
        screen.getByRole('textbox', { name: /Code from the app/ }),
        '135790',
      );
      await waitFor(() =>
        expect(context.onSignedIn).toHaveBeenCalledWith('signed_in'),
      );
    });

    it('takes a backup code instead', async () => {
      const context = setup();
      await toSecondStep(context);
      await context.user.click(
        screen.getByRole('link', { name: 'Use a backup code instead' }),
      );
      await context.user.type(
        screen.getByRole('textbox', { name: /Backup code/ }),
        'ABCD-EFGH',
      );
      await context.user.click(screen.getByRole('button', { name: 'Sign in' }));
      await waitFor(() =>
        expect(context.onSignedIn).toHaveBeenCalledWith('signed_in'),
      );
    });

    it('starts again, and says why, when its time has run out', async () => {
      const context = setup();
      await toSecondStep(context);
      context.port.failNext('finishSignIn', {
        status: 422,
        code: 'IDENTITY_SECOND_STEP_EXPIRED',
      });
      await context.user.type(
        screen.getByRole('textbox', { name: /Code from the app/ }),
        '135790',
      );
      expect(
        await screen.findByText('That took too long. Sign in again.'),
      ).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy();
    });
  });

  describe('with a passkey', () => {
    it('signs in with the device’s passkey', async () => {
      const { user, onSignedIn } = setup({
        passkeyDevice: fakePasskeyDevice('passkey-ada'),
      });
      await signedOut();
      await user.click(
        screen.getByRole('button', { name: 'Sign in with a passkey' }),
      );
      await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith('signed_in'));
    });

    it('does nothing when the person closes the prompt', async () => {
      const { user, onSignedIn } = setup({
        passkeyDevice: fakePasskeyDevice(),
      });
      await signedOut();
      await user.click(
        screen.getByRole('button', { name: 'Sign in with a passkey' }),
      );
      await waitFor(() =>
        expect(
          screen
            .getByRole('button', { name: 'Sign in with a passkey' })
            .getAttribute('aria-disabled'),
        ).toBeNull(),
      );
      expect(onSignedIn).not.toHaveBeenCalled();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('hides the button where passkeys are off, and says how else to sign in', async () => {
      const { user } = setup({
        port: new FakeAuth({ accounts: [ADA], passkeys: false }),
        passkeyDevice: fakePasskeyDevice('passkey-ada'),
      });
      await signedOut();
      await user.click(
        screen.getByRole('button', { name: 'Sign in with a passkey' }),
      );
      expect(
        await screen.findByText(
          'Passkeys aren’t available here. Sign in with your password or a code.',
        ),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Sign in with a passkey' }),
      ).toBeNull();
    });

    it('shows no button without a device that has passkeys', async () => {
      setup({ passkeyDevice: { ...fakePasskeyDevice(), available: false } });
      await signedOut();
      expect(
        screen.queryByRole('button', { name: 'Sign in with a passkey' }),
      ).toBeNull();
    });
  });
});
