import { readPhone, type CountryCode } from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { AuthProvider } from '../auth-provider';
import { FakeAuth, type FakeAccount } from '../fake-auth';
import { AUTH_MESSAGES } from '../messages';
import { SessionStore } from '../session-store';
import { SignUpScreen } from './sign-up-screen';

/**
 * The screen on the fake. Any made-up name and number signs up, and the
 * code is 246810; +237 671 234 567 already has an account.
 */
const ACCOUNTS: readonly FakeAccount[] = [
  { name: 'Ada Example', identifier: '+237671234567' },
];

/** The country of the sample number: an app passes its own, from its packs. */
const COUNTRY = readPhone(ACCOUNTS[0]?.identifier ?? '', undefined).country as
  CountryCode | undefined;

function Screen() {
  const [store] = useState(
    () =>
      new SessionStore({
        port: new FakeAuth({ accounts: ACCOUNTS, latencyMs: 400 }),
        askMs: 1,
      }),
  );
  return (
    <AuthProvider store={store}>
      <SignUpScreen
        defaultCountry={COUNTRY}
        preferredCountries={COUNTRY === undefined ? [] : [COUNTRY]}
        termsHref="#terms"
        privacyHref="#privacy"
        onSignIn={() => undefined}
      />
    </AuthProvider>
  );
}

const meta = {
  title: 'Screens/Sign up',
  parameters: { bleed: true, catalogs: [FORMS_MESSAGES, AUTH_MESSAGES] },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const Wide: Story = { tags: ['wide'], render: () => <Screen /> };

/** A phone: the form alone under the brand. */
export const Narrow: Story = { render: () => <Screen /> };
