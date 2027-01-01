import { FakeSecurity } from '@hk/client/data-client';
import { Button } from '@hk/client/design-system';
import type { StepUpFactor, StepUpStarted } from '@hk/contracts/core-api';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useState } from 'react';
import { AUTH_MESSAGES } from '../messages';
import { fakePasskeyDevice } from '../passkey-device';
import { StepUpDialog } from './step-up-dialog';

/**
 * "Confirm it's you", on the fake, for each factor core may ask for. The
 * fake takes the password Fake-password-1 with the code 424242, and the
 * authenticator code 135790. Made up, as every value here.
 */
function Confirm({ factor }: { readonly factor: StepUpFactor }) {
  const [security] = useState(
    () => new FakeSecurity({ stepUpRequired: true, factor }),
  );
  const [started, setStarted] = useState<StepUpStarted | null>(null);
  const [outcome, setOutcome] = useState<string>('');
  const start = () =>
    void security
      .startStepUp({
        action: 'core.passkeys.add',
        idempotencyKey: 'story-key',
        request: { params: {}, query: {} },
      })
      .then(setStarted);
  useEffect(start, [security]);
  return (
    <div className="p-6">
      <Button onPress={start}>Open again</Button>
      <output className="ms-4 text-body text-ink-muted">{outcome}</output>
      {started !== null && (
        <StepUpDialog
          key={started.stepUpId}
          started={started}
          security={security}
          passkeys={fakePasskeyDevice('passkey-story')}
          onGranted={() => {
            setOutcome('Confirmed');
            setStarted(null);
          }}
          onCancel={() => {
            setOutcome('Closed');
            setStarted(null);
          }}
        />
      )}
    </div>
  );
}

const meta = {
  title: 'Auth/Step-up dialog',
  parameters: { bleed: true, catalogs: [AUTH_MESSAGES] },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** The first factor of a new owner: their password and a code. */
export const PasswordAndCode: Story = {
  render: () => <Confirm factor="password_and_code" />,
};

export const Authenticator: Story = {
  render: () => <Confirm factor="authenticator" />,
};

export const Passkey: Story = { render: () => <Confirm factor="passkey" /> };

/** Someone with no password: a code alone. */
export const Code: Story = { render: () => <Confirm factor="code" /> };
