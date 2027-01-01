import { readPhone, type CountryCode } from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { AuthProvider } from '../auth-provider';
import { FakeAuth, type FakeAccount } from '../fake-auth';
import { AUTH_MESSAGES } from '../messages';
import { SessionStore } from '../session-store';
import { ResetPasswordScreen } from './reset-password-screen';

/**
 * The screen on the fake. The code is 246810; bea@example.com has an
 * authenticator showing 135790, which a reset asks for too.
 */
const ACCOUNTS: readonly FakeAccount[] = [
  {
    name: 'Ada Example',
    identifier: '+237671234567',
    password: 'Harbour73-green', // gitleaks:allow (made up for the stories)
  },
  {
    name: 'Bea Example',
    identifier: 'bea@example.com',
    password: 'Harbour73-green', // gitleaks:allow (made up for the stories)
    authenticatorCode: '135790',
  },
];

/** The country of the sample number: an app passes its own, from its packs. */
const COUNTRY = readPhone(ACCOUNTS[0]?.identifier ?? '', undefined).country as
  CountryCode | undefined;

function Screen({ identifier }: { readonly identifier?: string }) {
  const [store] = useState(
    () =>
      new SessionStore({
        port: new FakeAuth({ accounts: ACCOUNTS, latencyMs: 400 }),
        askMs: 1,
      }),
  );
  return (
    <AuthProvider store={store}>
      <ResetPasswordScreen
        identifier={identifier}
        defaultCountry={COUNTRY}
        preferredCountries={COUNTRY === undefined ? [] : [COUNTRY]}
        onBack={() => undefined}
        onReset={() => undefined}
      />
    </AuthProvider>
  );
}

const meta = {
  title: 'Screens/Reset password',
  parameters: { bleed: true, catalogs: [FORMS_MESSAGES, AUTH_MESSAGES] },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** Opened from "Forgot it?", with the number typed at sign-in. */
export const Wide: Story = {
  tags: ['wide'],
  render: () => <Screen identifier={ACCOUNTS[0]?.identifier} />,
};

/** A phone: the form alone under the brand. */
export const Narrow: Story = { render: () => <Screen /> };
