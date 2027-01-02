import { AUTH_MESSAGES } from '@hk/client/auth';
import {
  FakeBilling,
  FakeChart,
  FakeCore,
  FakeLedger,
  FakeOnboarding,
  FakeSecurity,
} from '@hk/client/data-client';
import { Avatar } from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useMemo, useState } from 'react';
import { CompanyStep } from './company-step';
import { ONBOARDING_MESSAGES } from './messages';
import { MoneyStep } from './money-step';
import { planMoneyAccount } from './money-accounts';
import { RoleStep } from './role-step';
import {
  SAMPLE_COUNTRIES,
  SAMPLE_NORTHLAND,
  SAMPLE_OFFER,
  SAMPLE_SOUTHLAND,
  sampleChart,
} from './samples';
import { SecurityGate } from './security-gate';
import { StartStep } from './start-step';
import { StartingMoneyStep } from './starting-money-step';
import { OpeningBalancesStep } from './opening-balances-step';
import { ProductsStep } from './products-step';
import { openingAccounts, openingRequest } from './opening-balances';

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

export const StartingPoint: Story = {
  name: 'Starting point',
  tags: ['wide'],
  render: () => (
    <StartStep
      initial="existing"
      onChoose={() => undefined}
      topEnd={<Avatar initials="AM" />}
    />
  ),
};

const MONEY_BUSINESS = '01940000-0000-7000-8000-0000000000b1';

/** A bank, a wallet and a till already added, on the fake chart. */
function moneyChart(): FakeChart {
  const fake = new FakeChart();
  fake.set(MONEY_BUSINESS, sampleChart(SAMPLE_NORTHLAND));
  const place = { businessId: MONEY_BUSINESS };
  const names = [
    ['bank', 'City Bank, current account'],
    ['mobile_money', 'Sunrise Pay, Shop phone'],
    ['cash', 'Till, market stall'],
  ] as const;
  for (const [kind, name] of names) {
    const request = planMoneyAccount(
      SAMPLE_NORTHLAND,
      fake.chartOf(MONEY_BUSINESS),
      kind,
      { en: name, fr: name },
    );
    if (request !== null) void fake.addAccount(place, request, name);
  }
  return fake;
}

function Money() {
  const chart = useMemo(moneyChart, []);
  return (
    <MoneyStep
      country={SAMPLE_NORTHLAND}
      chart={chart}
      place={{ businessId: MONEY_BUSINESS }}
      startingPoint="new"
      onContinue={() => undefined}
      onBack={() => undefined}
      topEnd={<Avatar initials="AM" />}
    />
  );
}

export const WhereYourMoneyIs: Story = {
  name: 'Where your money is',
  tags: ['wide'],
  render: () => <Money />,
};

export const WhereYourMoneyIsNarrow: Story = {
  name: 'Where your money is, on a phone',
  render: () => <Money />,
};

const STARTING_TODAY = '2027-01-02';
const STARTING_BRANCH = '01940000-0000-7000-8000-0000000000a1';

/**
 * The starting-money step on the accounts above: empty, recorded once
 * (to change), or changed once already (final).
 */
function StartingMoney({
  recorded = 'no',
}: {
  readonly recorded?: 'no' | 'once' | 'final';
}) {
  const [fakes] = useState(() => {
    const chart = moneyChart();
    const ledger = new FakeLedger({ today: STARTING_TODAY });
    const accounts = chart.chartOf(MONEY_BUSINESS);
    const idOf = (test: (name: string, code: string) => boolean) =>
      accounts.find((one) => test(one.name.en, one.code))?.id ?? '';
    const place = { businessId: MONEY_BUSINESS };
    const figures = (bank: string) => ({
      date: '2026-12-15',
      capital: [
        {
          accountId: idOf((name) => name.startsWith('City Bank')),
          branchId: STARTING_BRANCH,
          amount: bank,
        },
        {
          accountId: idOf((name) => name.startsWith('Till')),
          branchId: STARTING_BRANCH,
          amount: '150000',
        },
      ],
      costs: [
        {
          accountId: idOf((_, code) => code === '6324'),
          branchId: STARTING_BRANCH,
          amount: '85000',
          memo: 'Notary and legal fees',
        },
        {
          accountId: idOf((_, code) => code === '244'),
          branchId: STARTING_BRANCH,
          amount: '240000',
          memo: 'Equipment',
        },
      ],
    });
    if (recorded !== 'no') {
      void ledger
        .postStartingMoney(
          place,
          { ...figures('1000000'), replaces: null },
          'a',
        )
        .then((first) =>
          recorded === 'final'
            ? ledger.postStartingMoney(
                place,
                { ...figures('1200000'), replaces: first.journal.id },
                'b',
              )
            : undefined,
        );
    }
    return { chart, ledger };
  });
  return (
    <StartingMoneyStep
      country={SAMPLE_NORTHLAND}
      chart={fakes.chart}
      ledger={fakes.ledger}
      place={{ businessId: MONEY_BUSINESS }}
      currency="XAF"
      branchId={STARTING_BRANCH}
      today={STARTING_TODAY}
      onContinue={() => undefined}
      onSkip={() => undefined}
      onBack={() => undefined}
      topEnd={<Avatar initials="AM" />}
    />
  );
}

export const YourStartingMoney: Story = {
  name: 'Your starting money',
  tags: ['wide'],
  render: () => <StartingMoney />,
};

export const YourStartingMoneyNarrow: Story = {
  name: 'Your starting money, on a phone',
  render: () => <StartingMoney />,
};

export const StartingMoneyRecorded: Story = {
  name: 'Your starting money, recorded',
  tags: ['wide'],
  render: () => <StartingMoney recorded="once" />,
};

export const StartingMoneyFinal: Story = {
  name: 'Your starting money, changed once already',
  tags: ['wide'],
  render: () => <StartingMoney recorded="final" />,
};

const OPENING_TODAY = '2027-03-10';

/**
 * The opening-balances step of a business moving in, on the accounts
 * above: empty (mid-year, so the year so far shows), recorded once, or
 * changed once already.
 */
function OpeningBalances({
  recorded = 'no',
}: {
  readonly recorded?: 'no' | 'once' | 'final';
}) {
  const [fakes] = useState(() => {
    const chart = moneyChart();
    const ledger = new FakeLedger();
    const accounts = chart.chartOf(MONEY_BUSINESS);
    const parts = openingAccounts(
      SAMPLE_NORTHLAND,
      'private_limited',
      accounts,
    );
    const idOf = (test: (name: string, code: string) => boolean) =>
      accounts.find((one) => test(one.name.en, one.code))?.id ?? null;
    const place = { businessId: MONEY_BUSINESS };
    const figures = (bank: string) =>
      openingRequest(
        {
          lastDay: '2027-02-28',
          money: [
            {
              accountId: idOf((name) => name.startsWith('City Bank')),
              amount: bank,
            },
            {
              accountId: idOf((name) => name.startsWith('Till')),
              amount: '85000',
            },
          ],
          stock: [
            { accountId: idOf((_, code) => code === '311'), amount: '1250000' },
          ],
          equipment: [
            { accountId: idOf((_, code) => code === '244'), amount: '600000' },
          ],
          loans: [
            { accountId: idOf((_, code) => code === '162'), amount: '900000' },
          ],
          other: [],
          capital: '1000000',
          sales: '3400000',
          costs: '2600000',
        },
        parts,
        accounts,
        1,
        STARTING_BRANCH,
        null,
      );
    if (recorded !== 'no') {
      void ledger
        .putOpeningBalances(place, figures('2400000'), 'a')
        .then((first) =>
          recorded === 'final'
            ? ledger.putOpeningBalances(
                place,
                { ...figures('2450000'), replaces: first.journal.id },
                'b',
              )
            : undefined,
        );
    }
    return { chart, ledger };
  });
  return (
    <OpeningBalancesStep
      country={SAMPLE_NORTHLAND}
      chart={fakes.chart}
      ledger={fakes.ledger}
      place={{ businessId: MONEY_BUSINESS }}
      currency="XAF"
      legalForm="private_limited"
      fiscalYearStartMonth={1}
      branchId={STARTING_BRANCH}
      today={OPENING_TODAY}
      onContinue={() => undefined}
      onSkip={() => undefined}
      onBack={() => undefined}
      topEnd={<Avatar initials="AM" />}
    />
  );
}

export const YourOpeningBalances: Story = {
  name: 'Your opening balances',
  tags: ['wide'],
  render: () => <OpeningBalances />,
};

export const YourOpeningBalancesNarrow: Story = {
  name: 'Your opening balances, on a phone',
  render: () => <OpeningBalances />,
};

export const OpeningBalancesRecorded: Story = {
  name: 'Your opening balances, recorded',
  tags: ['wide'],
  render: () => <OpeningBalances recorded="once" />,
};

export const OpeningBalancesFinal: Story = {
  name: 'Your opening balances, changed once already',
  tags: ['wide'],
  render: () => <OpeningBalances recorded="final" />,
};

function Products({
  focus = 'owner',
  sold = true,
}: {
  readonly focus?: 'owner' | 'accountant';
  readonly sold?: boolean;
}) {
  const [fakes] = useState(() => {
    const core = new FakeCore([
      {
        business: {
          businessId: MONEY_BUSINESS,
          tenantId: '01940000-0000-7000-8000-0000000000f1',
          name: 'Boutique Example',
          country: SAMPLE_NORTHLAND.code,
          currency: 'XAF',
          status: 'SETUP',
          isOwner: true,
          roleKey: 'owner',
        },
        access: {
          isOwner: true,
          roleKey: 'owner',
          permissions: [],
          branchIds: null,
          homeFocus: focus,
        },
        entitlements: [],
        branches: [],
      },
    ]);
    return {
      onboarding: new FakeOnboarding(core),
      billing: new FakeBilling(sold ? { [MONEY_BUSINESS]: SAMPLE_OFFER } : {}),
    };
  });
  return (
    <ProductsStep
      billing={fakes.billing}
      onboarding={fakes.onboarding}
      place={{ businessId: MONEY_BUSINESS }}
      focus={focus}
      onDone={() => undefined}
      onBack={() => undefined}
      topEnd={<Avatar initials="AM" />}
    />
  );
}

export const YourProducts: Story = {
  name: 'Your products',
  tags: ['wide'],
  render: () => <Products />,
};

export const YourProductsNarrow: Story = {
  name: 'Your products, on a phone',
  render: () => <Products />,
};

export const YourProductsAccountant: Story = {
  name: 'Your products, for an accountant',
  tags: ['wide'],
  render: () => <Products focus="accountant" />,
};

export const YourProductsNotSold: Story = {
  name: 'Your products, where HK is not sold yet',
  render: () => <Products sold={false} />,
};
