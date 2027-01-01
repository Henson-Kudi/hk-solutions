import { AUTH_MESSAGES } from '@hk/client/auth';
import { FakeCore, FakeOnboarding, FakeSecurity } from '@hk/client/data-client';
import { Avatar } from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { CompanyStep } from './company-step';
import { ONBOARDING_MESSAGES } from './messages';
import { RoleStep } from './role-step';
import {
  SAMPLE_COUNTRIES,
  SAMPLE_NORTHLAND,
  SAMPLE_SOUTHLAND,
} from './samples';
import { SecurityGate } from './security-gate';

/**
 * Setting a business up, on the fakes, with the two sample countries.
 * Every value is made up.
 */
function Company({ country }: { readonly country: string }) {
  const [onboarding] = useState(() => new FakeOnboarding(new FakeCore()));
  const [started, setStarted] = useState<string | null>(null);
  if (started !== null) return <p className="m-6">Started: {started}</p>;
  return (
    <CompanyStep
      countries={SAMPLE_COUNTRIES}
      defaultCountry={country}
      onboarding={onboarding}
      onStarted={(_, name) => setStarted(name)}
      topEnd={<Avatar initials="AM" />}
    />
  );
}

function Security() {
  const [security] = useState(() => new FakeSecurity());
  return (
    <SecurityGate security={security} topEnd={<Avatar initials="AM" />}>
      <p className="m-6">Secured.</p>
    </SecurityGate>
  );
}

const meta = {
  title: 'Screens/Onboarding',
  parameters: {
    bleed: true,
    catalogs: [FORMS_MESSAGES, AUTH_MESSAGES, ONBOARDING_MESSAGES],
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const CompanyStory: Story = {
  name: 'Company',
  tags: ['wide'],
  render: () => <Company country={SAMPLE_NORTHLAND.code} />,
};

/** A phone: the steps in a bar above the question. */
export const CompanyNarrow: Story = {
  name: 'Company, on a phone',
  render: () => <Company country={SAMPLE_NORTHLAND.code} />,
};

/** A country that asks for a province from the start. */
export const CompanyFieldFirst: Story = {
  name: 'Company, a field from the start',
  tags: ['wide'],
  render: () => <Company country={SAMPLE_SOUTHLAND.code} />,
};

export const Role: Story = {
  name: 'Your role',
  tags: ['wide'],
  render: () => (
    <RoleStep
      initial="owner"
      onChoose={async () => undefined}
      topEnd={<Avatar initials="AM" />}
    />
  ),
};

/** An account with no passkey or app: secured before the first question. */
export const SecureFirst: Story = {
  name: 'Secure first',
  tags: ['wide'],
  render: () => <Security />,
};
