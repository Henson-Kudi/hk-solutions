import {
  ClientProvider,
  DESIGN_SYSTEM_MESSAGES,
} from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import { COMMON_MESSAGES, mergeCatalogs } from '@hk/client/i18n';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AuthProvider, useSession } from '../auth-provider';
import { FAKE_CODE, FakeAuth, type FakeAccount } from '../fake-auth';
import { AUTH_MESSAGES } from '../messages';
import { SessionStore } from '../session-store';
import { SignUpScreen } from './sign-up-screen';

afterEach(cleanup);

const CATALOGS = mergeCatalogs(
  COMMON_MESSAGES,
  DESIGN_SYSTEM_MESSAGES,
  FORMS_MESSAGES,
  AUTH_MESSAGES,
);

// Every value is made up; the numbers are in ranges Cameroon uses.
const ADA: FakeAccount = {
  name: 'Ada Example',
  identifier: '+237671234567',
};

function Status() {
  return <output aria-label="session">{useSession().status}</output>;
}

function setup(locale = 'en-CM') {
  const port = new FakeAuth({ accounts: [ADA] });
  const store = new SessionStore({ port, askMs: 1 });
  const props = { onSignIn: vi.fn(), onSignedUp: vi.fn() };
  render(
    <ClientProvider locale={locale} catalogs={CATALOGS}>
      <AuthProvider store={store}>
        <SignUpScreen
          {...props}
          defaultCountry="CM"
          deviceName="Test phone"
          termsHref="/terms"
          privacyHref="/privacy"
        />
        <Status />
      </AuthProvider>
    </ClientProvider>,
  );
  return { port, store, ...props, user: userEvent.setup() };
}

const nameBox = () => screen.getByRole('textbox', { name: /Your name/ });
const phoneBox = () => screen.getByRole('textbox', { name: /Phone number/ });
const session = () => screen.getByRole('status', { name: 'session' });
const stepNow = () =>
  screen
    .getByRole('list', { name: 'Signing up' })
    .querySelector('[aria-current="step"]')?.textContent;

async function signedOut() {
  await waitFor(() => expect(session().textContent).toBe('signed_out'));
}

describe('the sign-up screen', () => {
  it('signs up with a name and a phone number, and the code signs the person in', async () => {
    const { user, port, onSignedUp } = setup();
    await signedOut();
    expect(stepNow()).toBe('Your details');
    expect(screen.getByText('We’ll text you a 6-digit code.')).toBeTruthy();

    await user.type(nameBox(), 'Dee Example');
    await user.type(phoneBox(), '677654321');
    await user.click(screen.getByRole('button', { name: 'Send me a code' }));

    expect(
      await screen.findByRole('heading', { name: 'Enter the code' }),
    ).toBeTruthy();
    expect(stepNow()).toBe('Verify');
    expect(port.calls).toContain('signUp');

    // Six digits submit by themselves.
    await user.type(screen.getByRole('textbox', { name: 'Code' }), FAKE_CODE);
    await waitFor(() => expect(onSignedUp).toHaveBeenCalledWith('signed_in'));
    expect(session().textContent).toBe('signed_in');
    expect(port.hasCookie).toBe(true);
  });

  it('signs up with an email, keeping the name typed before the switch', async () => {
    const { user, onSignedUp } = setup();
    await signedOut();
    await user.type(nameBox(), 'Dee Example');
    await user.click(screen.getByRole('radio', { name: 'Email' }));

    expect(nameBox()).toHaveProperty('value', 'Dee Example');
    expect(screen.getByText('We’ll email you a 6-digit code.')).toBeTruthy();
    await user.type(
      screen.getByRole('textbox', { name: /Email/ }),
      'dee@example.com',
    );
    await user.click(screen.getByRole('button', { name: 'Send me a code' }));
    await user.type(
      await screen.findByRole('textbox', { name: 'Code' }),
      FAKE_CODE,
    );
    await waitFor(() => expect(onSignedUp).toHaveBeenCalledWith('signed_in'));
  });

  it('checks the name and the number before sending anything', async () => {
    const { user, port } = setup();
    await signedOut();
    await user.type(phoneBox(), '6712');
    await user.click(screen.getByRole('button', { name: 'Send me a code' }));
    expect(await screen.findByText('Enter your name.')).toBeTruthy();
    expect(
      screen.getByText(
        'This number is too short. Check that it has every digit.',
      ),
    ).toBeTruthy();
    expect(port.calls).not.toContain('signUp');
  });

  it('says when an account already has the number, and offers to sign in', async () => {
    const { user, onSignIn } = setup();
    await signedOut();
    await user.type(nameBox(), 'Ada Again');
    await user.type(phoneBox(), '671234567');
    await user.click(screen.getByRole('button', { name: 'Send me a code' }));
    expect(
      await screen.findByText(
        'An account already has this phone number or email. Sign in instead.',
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole('link', { name: 'Sign in' }));
    expect(onSignIn).toHaveBeenCalled();
  });

  it('goes back to change the number, with what was typed', async () => {
    const { user } = setup();
    await signedOut();
    await user.type(nameBox(), 'Dee Example');
    await user.type(phoneBox(), '677654321');
    await user.click(screen.getByRole('button', { name: 'Send me a code' }));
    await user.click(
      await screen.findByRole('link', { name: 'Change number' }),
    );

    expect(nameBox()).toHaveProperty('value', 'Dee Example');
    expect(phoneBox()).toHaveProperty('value', '6 77 65 43 21');
  });

  it('says a wrong code is wrong and keeps the person signed out', async () => {
    const { user } = setup();
    await signedOut();
    await user.type(nameBox(), 'Dee Example');
    await user.type(phoneBox(), '677654321');
    await user.click(screen.getByRole('button', { name: 'Send me a code' }));
    await user.type(
      await screen.findByRole('textbox', { name: 'Code' }),
      '000000',
    );
    expect(await screen.findByText('That code isn’t right.')).toBeTruthy();
    expect(session().textContent).toBe('signed_out');
  });

  it('links the terms and the privacy notice', async () => {
    setup();
    await signedOut();
    expect(
      screen.getByRole('link', { name: 'terms of use' }).getAttribute('href'),
    ).toBe('/terms');
    expect(
      screen.getByRole('link', { name: 'privacy notice' }).getAttribute('href'),
    ).toBe('/privacy');
  });

  it('speaks French', async () => {
    setup('fr-CM');
    await signedOut();
    expect(
      screen.getByRole('heading', { name: 'Créer votre compte' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Recevoir un code' }),
    ).toBeTruthy();
  });
});
