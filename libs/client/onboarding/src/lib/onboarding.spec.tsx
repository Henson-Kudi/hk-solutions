import {
  FakeCore,
  FakeOnboarding,
  FakeSecurity,
  type FakeOnboardingOptions,
} from '@hk/client/data-client';
import { AUTH_MESSAGES } from '@hk/client/auth';
import {
  ClientProvider,
  DESIGN_SYSTEM_MESSAGES,
} from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import { checkCatalogs, COMMON_MESSAGES, mergeCatalogs } from '@hk/client/i18n';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { CompanyStep } from './company-step';
import { ONBOARDING_MESSAGES } from './messages';
import { RoleStep } from './role-step';
import {
  SAMPLE_COUNTRIES,
  SAMPLE_NORTHLAND,
  SAMPLE_SOUTHLAND,
} from './samples';
import { SecurityGate } from './security-gate';

afterEach(cleanup);

const CATALOGS = mergeCatalogs(
  COMMON_MESSAGES,
  DESIGN_SYSTEM_MESSAGES,
  FORMS_MESSAGES,
  AUTH_MESSAGES,
  ONBOARDING_MESSAGES,
);

const inApp = (node: ReactNode, locale = 'en-CM') =>
  render(
    <ClientProvider locale={locale} catalogs={CATALOGS}>
      {node}
    </ClientProvider>,
  );

// Made up: no one's business.
const OTHER_BUSINESS = '01940000-0000-7000-8000-0000000000ff';

function company(
  options: FakeOnboardingOptions = {},
  defaultCountry = SAMPLE_NORTHLAND.code,
) {
  const onboarding = new FakeOnboarding(new FakeCore(), options);
  const onStarted = vi.fn();
  let key = 0;
  inApp(
    <CompanyStep
      countries={SAMPLE_COUNTRIES}
      defaultCountry={defaultCountry}
      onboarding={onboarding}
      onStarted={onStarted}
      newKey={() => `key-${++key}`}
    />,
  );
  return { onboarding, onStarted, user: userEvent.setup() };
}

const press = (name: string | RegExp) => screen.getByRole('button', { name });

async function pick(
  user: ReturnType<typeof userEvent.setup>,
  field: RegExp,
  option: string,
) {
  await user.click(screen.getByRole('button', { name: field }));
  await user.click(await screen.findByRole('option', { name: option }));
}

describe('setting a business up', () => {
  it('has every message in French', () => {
    expect(checkCatalogs(ONBOARDING_MESSAGES)).toEqual([]);
  });

  it('starts a business with only what its country needs from the start', async () => {
    const { onboarding, onStarted, user } = company();
    expect(screen.getByText('Step 1 of 6')).toBeTruthy();
    expect(screen.getByText(/taxes and documents for Northland/)).toBeTruthy();
    // The tax number may wait for the first invoice: offered, not asked.
    expect(screen.queryByRole('textbox', { name: /Taxpayer/ })).toBeNull();

    await user.type(screen.getByLabelText(/Business name/), 'Ada Boutique');
    await pick(user, /Legal form/, 'Private limited company');
    await user.click(press('Continue'));

    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
    expect(onboarding.started).toEqual([
      {
        country: SAMPLE_NORTHLAND.code,
        name: 'Ada Boutique',
        legalForm: 'private_limited',
        fiscalYearStartMonth: 1,
        currency: 'XAF',
      },
    ]);
    // Nothing typed, so nothing to check against other businesses.
    expect(onboarding.calls).toEqual(['startBusiness']);
    expect(onStarted.mock.calls[0]?.[1]).toBe('Ada Boutique');
  });

  it('asks for a field required from the start, and refuses a number that fails its check', async () => {
    const { onboarding, user } = company({}, SAMPLE_SOUTHLAND.code);
    await user.type(screen.getByLabelText(/Business name/), 'Example Trading');
    await pick(user, /Legal form/, 'Limited liability company');
    await user.click(press('Continue'));
    expect(await screen.findByText('This field is required.')).toBeTruthy();

    await pick(user, /Province/, 'Coast');
    await user.click(press('Add registration numbers now'));
    await user.type(screen.getByLabelText(/VAT number/), '12345');
    await user.click(press('Continue'));
    expect(await screen.findByText('Check this number.')).toBeTruthy();
    expect(onboarding.started).toEqual([]);

    await user.clear(screen.getByLabelText(/VAT number/));
    await user.type(screen.getByLabelText(/VAT number/), '100000000000003');
    await user.click(press('Continue'));
    await waitFor(() => expect(onboarding.started).toHaveLength(1));
    expect(onboarding.started[0]).toMatchObject({
      country: SAMPLE_SOUTHLAND.code,
      currency: 'AED',
      fiscalYearStartMonth: 4,
      registration: { province: 'coast', vat: '100000000000003' },
    });
  });

  it('warns once when another of the person’s businesses has a number, then goes on', async () => {
    const { onboarding, onStarted, user } = company({
      shared: [
        {
          field: 'register',
          businessId: OTHER_BUSINESS,
          businessName: 'Ada Sud',
        },
      ],
    });
    await user.type(screen.getByLabelText(/Business name/), 'Ada Nord');
    await pick(user, /Legal form/, 'Sole trader');
    await user.click(press('Add registration numbers now'));
    await user.type(screen.getByLabelText(/Trade register/), 'RC-2027-B-0001');
    await user.click(press('Continue'));

    expect(
      await screen.findByText('Another of your businesses has these details'),
    ).toBeTruthy();
    expect(screen.getByText('Trade register: Ada Sud')).toBeTruthy();
    expect(onboarding.started).toEqual([]);

    await user.click(press('Continue anyway'));
    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
    expect(onboarding.calls).toEqual(['checkRegistration', 'startBusiness']);
  });

  it('starts the form again for another country, keeping the name', async () => {
    const { user } = company();
    await user.type(screen.getByLabelText(/Business name/), 'Ada Boutique');
    await pick(user, /Country/, 'Southland');
    expect(screen.getByRole('button', { name: /Province/ })).toBeTruthy();
    expect(
      (screen.getByLabelText(/Business name/) as HTMLInputElement).value,
    ).toBe('Ada Boutique');
  });

  it('speaks French', () => {
    inApp(
      <CompanyStep
        countries={SAMPLE_COUNTRIES}
        defaultCountry={SAMPLE_NORTHLAND.code}
        onboarding={new FakeOnboarding(new FakeCore())}
        onStarted={vi.fn()}
      />,
      'fr-CM',
    );
    expect(screen.getByText('Étape 1 sur 6')).toBeTruthy();
    expect(screen.getByText(/documents pour : Pays du Nord/)).toBeTruthy();
  });
});

describe('the person’s role', () => {
  it('keeps what they choose, and says so when it could not', async () => {
    const onChoose = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined);
    inApp(<RoleStep onChoose={onChoose} />);
    const user = userEvent.setup();
    expect(
      (press('Continue') as HTMLButtonElement).disabled ||
        press('Continue').getAttribute('aria-disabled') === 'true',
    ).toBe(true);
    await user.click(screen.getByRole('radio', { name: /I keep the books/ }));
    await user.click(press('Continue'));
    expect(
      await screen.findByText('We couldn’t save your choice. Try again.'),
    ).toBeTruthy();
    await user.click(press('Continue'));
    await waitFor(() => expect(onChoose).toHaveBeenCalledTimes(2));
    expect(onChoose).toHaveBeenLastCalledWith('accountant');
  });

  it('starts from the choice made before', () => {
    inApp(<RoleStep initial="manager" onChoose={vi.fn()} />);
    expect(
      (
        screen.getByRole('radio', {
          name: /I run it day to day/,
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
  });
});

describe('the security check', () => {
  it('asks for a passkey or the app first, for an account with neither', async () => {
    inApp(
      <SecurityGate security={new FakeSecurity()}>
        <p>the form</p>
      </SecurityGate>,
    );
    expect(await screen.findByText('First, secure your account')).toBeTruthy();
    expect(screen.queryByText('the form')).toBeNull();
  });

  it('goes straight on for an account with a passkey', async () => {
    const security = new FakeSecurity();
    security.passkeyList.push({
      id: '01940000-0000-7000-8000-0000000000aa',
      name: 'Laptop',
      createdAt: '2027-01-01T08:00:00.000Z',
      lastUsedAt: null,
      multiDevice: true,
      backedUp: true,
    });
    inApp(
      <SecurityGate security={security}>
        <p>the form</p>
      </SecurityGate>,
    );
    expect(await screen.findByText('the form')).toBeTruthy();
  });
});
