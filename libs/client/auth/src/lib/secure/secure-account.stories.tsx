import { FakeSecurity } from '@hk/client/data-client';
import { PlainLayout } from '@hk/client/design-system';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { AUTH_MESSAGES } from '../messages';
import { fakePasskeyDevice } from '../passkey-device';
import { AuthenticatorKey } from './authenticator-key';
import { BackupCodes } from './backup-codes';
import { SecureAccount } from './secure-account';

/**
 * Securing an account, on the fake. The page's heading is the web app's
 * words, so it stays in English here. The authenticator app shows 135790;
 * a step-up (Step-up stories) takes Fake-password-1 and the code 424242.
 * Every value is made up.
 */
function Screen({
  passkeys = true,
  stepUp = false,
}: {
  readonly passkeys?: boolean;
  readonly stepUp?: boolean;
}) {
  const [security] = useState(
    () => new FakeSecurity({ stepUpRequired: stepUp }),
  );
  const [done, setDone] = useState(false);
  return (
    <PlainLayout
      title="Secure your account first"
      description="Your account opens businesses and their money. Add a passkey or the authenticator app, so a password alone is never enough to get in."
    >
      {done ? (
        <p className="m-0">Secured.</p>
      ) : (
        <SecureAccount
          security={security}
          passkeys={
            passkeys
              ? fakePasskeyDevice('passkey-story')
              : { ...fakePasskeyDevice(), available: false }
          }
          onDone={() => setDone(true)}
        />
      )}
    </PlainLayout>
  );
}

const meta = {
  title: 'Screens/Secure your account',
  parameters: { bleed: true, catalogs: [AUTH_MESSAGES] },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const Choose: Story = { tags: ['wide'], render: () => <Screen /> };

/** A phone. */
export const Narrow: Story = { render: () => <Screen /> };

/** A browser without passkeys: the app is the one way. */
export const WithoutPasskeys: Story = {
  tags: ['wide'],
  render: () => <Screen passkeys={false} />,
};

/**
 * An owner opening their first business: core asks for a step-up. Tried
 * here by hand; it opens the same as Choose, so it has no screenshot.
 */
export const WithStepUp: Story = {
  tags: ['wide', 'interactive'],
  render: () => <Screen stepUp />,
};

export const Key: Story = {
  name: 'The authenticator key',
  render: () => (
    <div className="max-w-[560px] p-6">
      <AuthenticatorKey
        uri="otpauth://totp/HK%20Solutions:ada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=HK%20Solutions"
        secret="JBSWY3DPEHPK3PXP"
      />
    </div>
  ),
};

export const Codes: Story = {
  name: 'Backup codes',
  render: () => (
    <div className="max-w-[560px] p-6">
      <BackupCodes
        codes={Array.from(
          { length: 10 },
          (_, index) => `story-${String(index + 1).padStart(4, '0')}`,
        )}
      />
    </div>
  ),
};
