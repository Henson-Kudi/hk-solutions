import { readPhone, type CountryCode } from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { AuthProvider } from '../auth-provider';
import { FakeAuth, type FakeAccount } from '../fake-auth';
import { AUTH_MESSAGES } from '../messages';
import { fakePasskeyDevice } from '../passkey-device';
import { SessionStore } from '../session-store';
import { SignInScreen } from './sign-in-screen';

/**
 * The screen on the fake, so every path can be tried here. Made-up people:
 * +237 671 234 567 or ada@example.com with Harbour73-green; the code is
 * 246810; bea@example.com has an authenticator showing 135790.
 */
const ACCOUNTS: readonly FakeAccount[] = [
  {
    name: 'Ada Example',
    identifier: '+237671234567',
    password: 'Harbour73-green', // gitleaks:allow (made up for the stories)
    passkeyId: 'passkey-ada',
  },
  {
    name: 'Ada Example',
    identifier: 'ada@example.com',
    password: 'Harbour73-green', // gitleaks:allow (made up for the stories)
  },
  {
    name: 'Bea Example',
    identifier: 'bea@example.com',
    password: 'Harbour73-green', // gitleaks:allow (made up for the stories)
    authenticatorCode: '135790',
    backupCode: 'ABCD-EFGH',
  },
];

/** The country of the sample number: an app passes its own, from its packs. */
const COUNTRY = readPhone(ACCOUNTS[0]?.identifier ?? '', undefined).country as
  CountryCode | undefined;

function Screen({ passkeys = true }: { readonly passkeys?: boolean }) {
  const [store] = useState(
    () =>
      new SessionStore({
        port: new FakeAuth({ accounts: ACCOUNTS, latencyMs: 400 }),
        askMs: 1,
      }),
  );
  return (
    <AuthProvider store={store}>
      <SignInScreen
        defaultCountry={COUNTRY}
        preferredCountries={COUNTRY === undefined ? [] : [COUNTRY]}
        passkeyDevice={passkeys ? fakePasskeyDevice('passkey-ada') : undefined}
        storage={null}
        onForgotPassword={() => undefined}
        onCreateAccount={() => undefined}
      />
    </AuthProvider>
  );
}

const meta = {
  title: 'Screens/Sign in',
  parameters: { bleed: true, catalogs: [FORMS_MESSAGES, AUTH_MESSAGES] },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const Wide: Story = { tags: ['wide'], render: () => <Screen /> };

/** A phone: the form alone under the brand. */
export const Narrow: Story = { render: () => <Screen /> };

/** A browser or deployment without passkeys: no button, no "or". */
export const WithoutPasskeys: Story = {
  tags: ['wide'],
  render: () => <Screen passkeys={false} />,
};
