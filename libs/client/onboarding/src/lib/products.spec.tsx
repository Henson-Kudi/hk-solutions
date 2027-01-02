import { AUTH_MESSAGES } from '@hk/client/auth';
import { FakeBilling, FakeCore, FakeOnboarding } from '@hk/client/data-client';
import {
  ClientProvider,
  DESIGN_SYSTEM_MESSAGES,
} from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import { COMMON_MESSAGES, mergeCatalogs } from '@hk/client/i18n';
import type { HomeFocusKey, OfferView } from '@hk/contracts/core-api';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { ONBOARDING_MESSAGES } from './messages';
import {
  completeSelection,
  monthsFree,
  neededByOf,
  startingSelection,
  tick,
  untick,
} from './products';
import { ProductsStep } from './products-step';
import { SAMPLE_OFFER } from './samples';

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

// Made up: no one's business, and invented prices.
const BUSINESS = '01940000-0000-7000-8000-0000000000b1';
const place = { businessId: BUSINESS };
const noSales: OfferView = {
  ...SAMPLE_OFFER,
  products: SAMPLE_OFFER.products.filter((product) => product.key !== 'sales'),
};

describe('choosing products, worked out', () => {
  it('starts from the role: Accounting for an accountant, Sales for the rest', () => {
    expect(startingSelection(SAMPLE_OFFER, 'owner')).toEqual(['sales']);
    expect(startingSelection(SAMPLE_OFFER, null)).toEqual(['sales']);
    expect(startingSelection(SAMPLE_OFFER, 'accountant')).toEqual([
      'accounting',
    ]);
    // Only what is offered: nothing to start with where Sales is not.
    expect(startingSelection(noSales, 'manager')).toEqual([]);
  });

  it('brings what a product needs, the first offered of several', () => {
    expect(tick(['hr'], 'pos', SAMPLE_OFFER)).toEqual([
      'sales',
      'inventory',
      'pos',
      'hr',
    ]);
    // Inventory needs Sales or Purchases: Sales comes first in the catalog.
    expect(completeSelection(['inventory'], SAMPLE_OFFER)).toEqual([
      'sales',
      'inventory',
    ]);
    expect(completeSelection(['inventory'], noSales)).toEqual([
      'purchases',
      'inventory',
    ]);
  });

  it('keeps what another ticked product needs, and says which', () => {
    const selection = tick([], 'pos', SAMPLE_OFFER);
    expect(untick(selection, 'inventory')).toEqual({
      ok: false,
      neededBy: ['pos'],
    });
    expect(untick(selection, 'pos')).toEqual({
      ok: true,
      selection: ['sales', 'inventory'],
    });
    expect(neededByOf(selection)).toEqual({
      // Without Sales, Inventory would lack Sales or Purchases too.
      sales: ['inventory', 'pos'],
      inventory: ['pos'],
    });
    // Purchases can stand in for Sales under Inventory.
    expect(untick(['sales', 'purchases', 'inventory'], 'sales')).toEqual({
      ok: true,
      selection: ['purchases', 'inventory'],
    });
  });

  it('counts the months a year does not charge', () => {
    expect(monthsFree(SAMPLE_OFFER)).toBe(2);
    expect(monthsFree({ ...SAMPLE_OFFER, yearlyMonthsCharged: 12 })).toBe(0);
  });
});

const step = (
  options: {
    focus?: HomeFocusKey | null;
    offer?: OfferView | null;
    locale?: string;
  } = {},
) => {
  const core = new FakeCore([
    {
      business: {
        businessId: BUSINESS,
        tenantId: '01940000-0000-7000-8000-0000000000f1',
        name: 'Boutique Example',
        country: 'XA',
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
        homeFocus: options.focus ?? 'owner',
      },
      entitlements: [],
      branches: [],
    },
  ]);
  const onboarding = new FakeOnboarding(core);
  const offer = options.offer === undefined ? SAMPLE_OFFER : options.offer;
  const billing = new FakeBilling(offer === null ? {} : { [BUSINESS]: offer });
  const onDone = vi.fn();
  inApp(
    <ProductsStep
      billing={billing}
      onboarding={onboarding}
      place={place}
      focus={options.focus === undefined ? 'owner' : options.focus}
      onDone={onDone}
      onBack={() => undefined}
    />,
    options.locale,
  );
  return { core, onboarding, billing, onDone };
};

const box = (name: RegExp) => screen.getByRole('checkbox', { name });
const ticked = (name: RegExp) => (box(name) as HTMLInputElement).checked;
const figure = (digits: string) =>
  new RegExp(
    digits.replace(/(\d)(?=(\d{3})+$)/g, '$1[\\s\\u202f\\u00a0,.]?'),
    'u',
  );

describe('the products step', () => {
  it('opens with Sales, priced by the server, and the trial', async () => {
    step();
    await screen.findByRole('group', { name: 'Choose what you need' });
    expect(ticked(/^Core/)).toBe(true);
    expect(ticked(/^Invoicing & Sales/)).toBe(true);
    expect(ticked(/^Accounting/)).toBe(false);
    expect(screen.getByText(/Free for 30 days/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(figure('15000'))).toBeTruthy());
    expect(screen.getByText('1 product: Invoicing & Sales')).toBeTruthy();
  });

  it('brings what Point of sale needs, says so, and keeps it', async () => {
    step();
    await screen.findByRole('group', { name: 'Choose what you need' });
    await userEvent.click(screen.getByText('Point of sale'));
    expect(ticked(/^Inventory/)).toBe(true);
    expect(screen.getByText('Needed by Point of sale')).toBeTruthy();
    expect(
      screen.getByText('Needed by Inventory and Point of sale'),
    ).toBeTruthy();
    // 5,000 + 10,000 + 8,000 + 7,000, less 10% of the three together.
    await waitFor(() => expect(screen.getByText(figure('27500'))).toBeTruthy());

    await userEvent.click(screen.getByText('Inventory'));
    expect(ticked(/^Inventory/)).toBe(true);
    expect(
      await screen.findByText(
        'Inventory is needed by Point of sale. To remove it, untick those first.',
      ),
    ).toBeTruthy();
  });

  it('prices a year of ten months, and says what it saves', async () => {
    const { billing } = step();
    await screen.findByRole('group', { name: 'Choose what you need' });
    await userEvent.click(screen.getByRole('radio', { name: 'Yearly' }));
    await waitFor(() =>
      expect(screen.getByText(figure('150000'))).toBeTruthy(),
    );
    expect(screen.getByText('Per year')).toBeTruthy();
    expect(screen.getByText('2 months free each year')).toBeTruthy();
    expect(billing.quoted.at(-1)).toEqual({
      products: ['sales'],
      cycle: 'yearly',
    });
  });

  it('starts the trial of what is ticked, then goes on', async () => {
    const { onboarding, core, onDone } = step();
    await screen.findByRole('group', { name: 'Choose what you need' });
    await userEvent.click(screen.getByText('Purchases & Expenses'));
    await userEvent.click(
      screen.getByRole('button', { name: 'Start my free trial' }),
    );
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onboarding.chosen).toEqual([
      { products: ['sales', 'purchases'], cycle: 'monthly' },
    ]);
    expect(core.held(BUSINESS)?.business.status).toBe('ACTIVE');
  });

  it('starts an accountant on Accounting, and asks for one product at least', async () => {
    const { onboarding } = step({ focus: 'accountant' });
    await screen.findByRole('group', { name: 'Choose what you need' });
    expect(ticked(/^Accounting/)).toBe(true);
    expect(ticked(/^Invoicing & Sales/)).toBe(false);
    await userEvent.click(screen.getByText('Accounting'));
    expect(screen.getByText('No product chosen yet.')).toBeTruthy();
    await userEvent.click(
      screen.getByRole('button', { name: 'Start my free trial' }),
    );
    expect(
      await screen.findByText('Choose at least one product.'),
    ).toBeTruthy();
    expect(onboarding.calls).not.toContain('chooseProducts');
  });

  it('says so where HK is not sold yet', async () => {
    step({ offer: null });
    expect(
      await screen.findByText(
        'HK isn’t sold in your country yet, so there are no products to choose.',
      ),
    ).toBeTruthy();
  });

  it('speaks French', async () => {
    step({ locale: 'fr-CM' });
    await screen.findByRole('group', { name: 'Choisissez ce qu’il vous faut' });
    expect(ticked(/^Facturation et ventes/)).toBe(true);
    expect(screen.getByText(/Gratuit pendant 30 jours/)).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Commencer mon essai gratuit' }),
    ).toBeTruthy();
  });
});
