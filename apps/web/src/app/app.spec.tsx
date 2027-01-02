import { FAKE_AUTHENTICATOR_CODE } from '@hk/client/data-client';
import { checkCatalogs } from '@hk/client/i18n';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import {
  ADA,
  ATELIER,
  ATELIER_ID,
  PASSWORD,
  PORT,
  PORT_ID,
  SECOND_ID,
  SETUP_FIRST,
  memoryStorage,
  renderApp,
  MAIN_ID,
} from '../testing';

const nthOf = <T,>(list: readonly T[], index: number): T => {
  const item = list[index];
  if (item === undefined) throw new Error(`no item ${index}`);
  return item;
};
import { WEB_MESSAGES } from './messages';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const heading = (name: string | RegExp) =>
  screen.findByRole('heading', { level: 1, name });

const at = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;

describe('the web app', () => {
  it('has every message in French, with the English arguments', () => {
    expect(checkCatalogs(WEB_MESSAGES)).toEqual([]);
  });

  it('sends someone signed out to sign in, then into their only business', async () => {
    const { router, user } = await renderApp();
    await heading('Sign in');
    expect(at(router)).toBe('/sign-in');

    await user.type(
      screen.getByRole('textbox', { name: /Phone number/ }),
      '671234567',
    );
    await user.type(screen.getByLabelText(/^Password/), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await heading('Boutique du Port');
    expect(at(router)).toBe(`/b/${PORT_ID}`);
  });

  it('comes back to the page asked for after signing in', async () => {
    const { router, user } = await renderApp({
      path: `/b/${PORT_ID}/contacts`,
    });
    await heading('Sign in');
    await user.type(
      screen.getByRole('textbox', { name: /Phone number/ }),
      '671234567',
    );
    await user.type(screen.getByLabelText(/^Password/), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await heading('Contacts');
    expect(at(router)).toBe(`/b/${PORT_ID}/contacts`);
  });

  it('lists several businesses, opens the one chosen, and opens it next time', async () => {
    const storage = memoryStorage();
    const first = await renderApp({
      signedInAs: ADA,
      businesses: [PORT, ATELIER],
      storage,
    });
    await heading('Choose a business');
    expect(at(first.router)).toBe('/businesses');
    const list = screen.getByRole('list', { name: 'Your businesses' });
    expect(
      within(list)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual([
      'BPBoutique du PortCameroonOwner',
      'AEAtelier ExampleUnited Arab EmiratesCashier',
    ]);

    await first.user.click(
      within(list).getByRole('link', { name: /Atelier Example/ }),
    );
    await heading('Atelier Example');
    expect(at(first.router)).toBe(`/b/${ATELIER_ID}`);
    cleanup();

    const again = await renderApp({
      signedInAs: ADA,
      businesses: [PORT, ATELIER],
      storage,
    });
    await heading('Atelier Example');
    expect(at(again.router)).toBe(`/b/${ATELIER_ID}`);
  });

  it('starts a business for a person in none, and says so on the list', async () => {
    const { router } = await renderApp({
      signedInAs: ADA,
      businesses: [],
      secured: true,
    });
    await heading('Tell us about your business');
    expect(at(router)).toBe('/new-business');
    await router.navigate('/businesses');
    await heading('You are not in a business yet');
    expect(screen.getByRole('button', { name: 'Add a business' })).toBeTruthy();
  });

  it('secures the account before the first question', async () => {
    await renderApp({ signedInAs: ADA, businesses: [] });
    await heading('First, secure your account');
  });

  it('starts a business, asks the role, sets the books up, then asks where it starts', async () => {
    const { router, onboarding, core, user } = await renderApp({
      signedInAs: ADA,
      businesses: [],
      secured: true,
    });
    await heading('Tell us about your business');
    await user.type(screen.getByLabelText(/Business name/), 'Ada Boutique');
    await user.click(screen.getByRole('button', { name: /Legal form/ }));
    await user.click(
      await screen.findByRole('option', { name: 'Sole proprietorship' }),
    );
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    await heading('What do you do in this business?');
    const [started] = onboarding.started;
    expect(started).toMatchObject({
      country: 'CM',
      name: 'Ada Boutique',
      legalForm: 'ei',
      currency: 'XAF',
    });
    const { businessId } = (await core.myBusinesses()).businesses[0] ?? {};
    expect(at(router)).toBe(`/b/${businessId}/setup`);

    await user.click(screen.getByRole('radio', { name: /I keep the books/ }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await heading('Where are you starting from?');
    expect(at(router)).toBe(`/b/${businessId}/setup/start`);
    expect(onboarding.books).toEqual([{ chart: { from: 'template' } }]);
    expect(core.held(businessId ?? '')?.access.homeFocus).toBe('accountant');
  });

  it('goes from the starting point to the money, and adds a wallet in Cameroon', async () => {
    const { router, chart, user } = await renderApp({
      signedInAs: ADA,
      path: `/b/${PORT_ID}/setup/start`,
    });
    await heading('Where are you starting from?');
    await user.click(screen.getByRole('radio', { name: /A new business/ }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await heading('Where does your money go?');
    expect(at(router)).toBe(`/b/${PORT_ID}/setup/money`);
    expect(router.state.location.search).toBe('?from=new');
    await user.click(
      await screen.findByRole('button', { name: 'Add a wallet' }),
    );
    await user.click(screen.getByRole('button', { name: /Service/ }));
    await user.click(
      await screen.findByRole('option', { name: 'MTN Mobile Money' }),
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('MTN Mobile Money');
    // Cameroon's wallets sit beneath 552, the first taking it over.
    expect(chart.added).toMatchObject([
      { code: '5521', takesOverParent: true },
    ]);

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await heading('Your starting money');
    expect(at(router)).toBe(`/b/${PORT_ID}/setup/starting-money`);
    expect(router.state.location.search).toBe('?from=new');
  });

  it('records a new business’s starting money in its main branch, then goes on to its products', async () => {
    const { router, chart, ledger, user } = await renderApp({
      signedInAs: ADA,
      path: `/b/${PORT_ID}/setup/starting-money?from=new`,
    });
    await heading('Your starting money');
    await user.click(screen.getByRole('button', { name: /Paid into/ }));
    await user.click(
      await screen.findByRole('option', { name: 'Local banks' }),
    );
    await user.type(screen.getByRole('textbox', { name: /Amount/ }), '500000');
    await user.click(screen.getByRole('button', { name: 'Add a cost' }));
    await user.click(screen.getByRole('button', { name: /What it was for/ }));
    await user.click(
      await screen.findByRole('option', { name: 'Notary and legal fees' }),
    );
    await user.type(
      nthOf(screen.getAllByRole('textbox', { name: /Amount/ }), 1),
      '85000',
    );
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await heading('Choose your products');
    expect(at(router)).toBe(`/b/${PORT_ID}/setup/products`);
    expect(router.state.location.search).toBe('?from=new');

    // Cameroon's notary fees go to 6324, on the business's own chart.
    const accounts = chart.chartOf(PORT_ID);
    const idOf = (code: string) =>
      accounts.find((one) => one.code === code)?.id;
    expect(ledger.posted).toEqual([
      {
        date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        capital: [
          { accountId: idOf('521'), branchId: MAIN_ID, amount: '500000' },
        ],
        costs: [
          {
            accountId: idOf('6324'),
            branchId: MAIN_ID,
            amount: '85000',
            memo: 'Notary and legal fees',
          },
        ],
        replaces: null,
      },
    ]);
  });

  it('lets the starting money wait for the products, and sends a running business to its starting point', async () => {
    const { router, ledger, user } = await renderApp({
      signedInAs: ADA,
      path: `/b/${PORT_ID}/setup/starting-money?from=new`,
    });
    await heading('Your starting money');
    await user.click(screen.getByRole('button', { name: 'Skip for now' }));
    await heading('Choose your products');
    expect(ledger.posted).toEqual([]);

    await router.navigate(`/b/${PORT_ID}/setup/starting-money?from=existing`);
    await heading('Where are you starting from?');
    expect(at(router)).toBe(`/b/${PORT_ID}/setup/start`);
  });

  it('offers a business in the UAE no wallet, and keeps its codes to four digits', async () => {
    const { router, chart, user } = await renderApp({
      signedInAs: ADA,
      businesses: [
        { ...ATELIER, business: { ...ATELIER.business, isOwner: true } },
      ],
      path: `/b/${ATELIER_ID}/setup/money?from=existing`,
    });
    await heading('Where does your money go?');
    expect(screen.queryByRole('button', { name: 'Add a wallet' })).toBeNull();
    await user.click(
      await screen.findByRole('button', { name: 'Add a bank account' }),
    );
    await user.type(
      screen.getByRole('textbox', { name: /Bank and account/ }),
      'Harbour Bank',
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Harbour Bank');
    expect(chart.added).toMatchObject([
      { code: '1211', name: { en: 'Harbour Bank', fr: 'Harbour Bank' } },
    ]);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await heading('Where are you starting from?');
    expect(at(router)).toBe(`/b/${ATELIER_ID}/setup/start`);
    expect(router.state.location.search).toBe('?from=existing');
  });

  it('takes a business moving in from its money to its opening balances and its products, in the UAE', async () => {
    const { router, chart, ledger, onboarding, core, user } = await renderApp({
      signedInAs: ADA,
      businesses: [
        {
          ...ATELIER,
          business: { ...ATELIER.business, isOwner: true, status: 'SETUP' },
        },
      ],
      path: `/b/${ATELIER_ID}/setup/money?from=existing`,
    });
    await heading('Where does your money go?');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await heading('Your opening balances');
    expect(at(router)).toBe(`/b/${ATELIER_ID}/setup/opening-balances`);
    expect(router.state.location.search).toBe('?from=existing');

    await user.type(
      screen.getByRole('textbox', { name: 'Main bank account' }),
      '45000.50',
    );
    await user.click(screen.getByRole('button', { name: 'Add stock' }));
    await user.type(
      nthOf(screen.getAllByRole('textbox', { name: /Amount/ }), 0),
      '12000',
    );
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await heading('Choose your products');
    expect(router.state.location.search).toBe('?from=existing');

    // Sales to start with, as the person gave no role; the trial is the UAE's.
    expect(
      (
        screen.getByRole('checkbox', {
          name: /^Invoicing & Sales/,
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(screen.getByText(/Free for 14 days/)).toBeTruthy();
    await user.click(screen.getByText('Accounting'));
    await user.click(
      screen.getByRole('button', { name: 'Start my free trial' }),
    );
    await heading('Atelier Example');
    expect(at(router)).toBe(`/b/${ATELIER_ID}`);
    expect(onboarding.chosen).toEqual([
      { products: ['accounting', 'sales'], cycle: 'monthly' },
    ]);
    expect(core.held(ATELIER_ID)?.business.status).toBe('ACTIVE');

    // The UAE's stock and retained earnings, in the main branch.
    const idOf = (code: string) =>
      chart.chartOf(ATELIER_ID).find((one) => one.code === code)?.id;
    expect(ledger.openingsPosted).toMatchObject([
      {
        lines: [
          { accountId: idOf('1210'), branchId: MAIN_ID, debit: '45000.5' },
          { accountId: idOf('1410'), branchId: MAIN_ID, debit: '12000' },
        ],
        difference: { accountId: idOf('3400'), branchId: MAIN_ID },
        replaces: null,
      },
    ]);
  });

  it('sends the money step without a starting point back to choose one', async () => {
    const { router } = await renderApp({
      signedInAs: ADA,
      path: `/b/${PORT_ID}/setup/money`,
    });
    await heading('Where are you starting from?');
    expect(at(router)).toBe(`/b/${PORT_ID}/setup/start`);
  });

  it('opens a business still in setup at its next step', async () => {
    const { router, onboarding, user } = await renderApp({
      signedInAs: ADA,
      secured: true,
      // A page that lists nothing, so the list is asked for after.
      path: '/nowhere',
    });
    const { businessId } = await onboarding.startBusiness(
      { country: 'CM', name: 'Ada Nord', legalForm: 'ei' },
      'key-1',
    );
    await router.navigate('/businesses');
    await user.click(await screen.findByRole('link', { name: /Ada Nord/ }));
    await heading('What do you do in this business?');
    expect(at(router)).toBe(`/b/${businessId}/setup`);
  });

  it('shows the owner every section, and the ones not in the plan locked', async () => {
    await renderApp({ signedInAs: ADA, path: `/b/${PORT_ID}` });
    await heading('Boutique du Port');
    const menu = screen.getByRole('navigation', { name: 'Main' });
    const links = within(menu).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual([
      'Home',
      'Sell',
      'Sales',
      'Purchases',
      'Banking',
      'Inventory',
      'Contacts',
      'Accounting',
      'Reports',
      'Tax',
      'Settings',
    ]);
    // Accounting is in the plan, on trial; Sales is not.
    const described = (name: string) =>
      within(menu).getByRole('link', { name }).getAttribute('aria-describedby');
    expect(described('Accounting')).toBeNull();
    expect(described('Sales')).not.toBeNull();
    expect(
      within(menu)
        .getByRole('link', { name: 'Home' })
        .getAttribute('aria-current'),
    ).toBe('page');
  });

  it('shows a member only what their permissions reach', async () => {
    await renderApp({
      signedInAs: ADA,
      businesses: [ATELIER],
      path: `/b/${ATELIER_ID}`,
    });
    await heading('Atelier Example');
    const menu = screen.getByRole('navigation', { name: 'Main' });
    expect(
      within(menu)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Home', 'Contacts']);
    // One branch, theirs: nothing to switch.
    expect(screen.queryByRole('button', { name: /Switch branch/ })).toBeNull();
  });

  it('opens the chart of accounts in settings, and goes back to the app', async () => {
    const { router, chart, user } = await renderApp({
      signedInAs: ADA,
      path: `/b/${PORT_ID}`,
    });
    await heading('Boutique du Port');
    await user.click(screen.getByRole('link', { name: 'Settings' }));
    await heading('Chart of accounts');
    expect(at(router)).toBe(`/b/${PORT_ID}/settings/accounts`);
    expect(screen.getByText(/Accounts from the SYSCOHADA chart/)).toBeTruthy();
    const menu = screen.getByRole('navigation', { name: 'Main' });
    expect(
      within(menu)
        .getByRole('link', { name: 'Chart of accounts' })
        .getAttribute('aria-current'),
    ).toBe('page');

    // The business's own chart, found by code; the owner may change it.
    const account = chart
      .chartOf(PORT_ID)
      .find((one) => one.isPostable && !one.locked);
    expect(account).toBeDefined();
    await user.type(
      screen.getByRole('searchbox', { name: 'Search by code or name' }),
      account?.code ?? '',
    );
    expect(
      screen.getByRole('button', {
        name: `Edit ${account?.code} ${account?.name.en}`,
      }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add an account' })).toBeTruthy();

    await user.click(
      within(menu).getByRole('link', { name: 'Back to the app' }),
    );
    await heading('Boutique du Port');
    expect(at(router)).toBe(`/b/${PORT_ID}`);
  });

  it('keeps settings from a member with no settings page, and sends them home', async () => {
    const { router } = await renderApp({
      signedInAs: ADA,
      businesses: [ATELIER],
      path: `/b/${ATELIER_ID}/settings/accounts`,
    });
    await heading('Atelier Example');
    expect(at(router)).toBe(`/b/${ATELIER_ID}`);
    expect(screen.queryByRole('link', { name: 'Settings' })).toBeNull();
  });

  it('leads a section the person may not see back home', async () => {
    const { router } = await renderApp({
      signedInAs: ADA,
      businesses: [ATELIER],
      path: `/b/${ATELIER_ID}/accounting`,
    });
    await heading('Atelier Example');
    expect(at(router)).toBe(`/b/${ATELIER_ID}`);
  });

  it('says a section is not in the plan', async () => {
    await renderApp({ signedInAs: ADA, path: `/b/${PORT_ID}/sales` });
    await heading('Sales');
    // The menu says it too, to screen readers; this is the page's.
    const page = screen.getByRole('main');
    expect(within(page).getByText('Not in your plan')).toBeTruthy();
    expect(
      within(page).getByText(
        'Sales is not in this business’s plan. The owner can add it.',
      ),
    ).toBeTruthy();
  });

  it('switches business from the top bar', async () => {
    const { router, user } = await renderApp({
      signedInAs: ADA,
      businesses: [PORT, ATELIER],
      path: `/b/${PORT_ID}`,
    });
    await heading('Boutique du Port');
    await user.click(
      screen.getByRole('button', {
        name: 'Boutique du Port: switch business',
      }),
    );
    await user.click(
      screen.getByRole('menuitemradio', { name: /Atelier Example/ }),
    );
    await heading('Atelier Example');
    expect(at(router)).toBe(`/b/${ATELIER_ID}`);
  });

  it('works in all branches, or in one chosen and remembered', async () => {
    const storage = memoryStorage();
    const { user } = await renderApp({
      signedInAs: ADA,
      path: `/b/${PORT_ID}`,
      storage,
    });
    await heading('Boutique du Port');
    await user.click(
      screen.getByRole('button', {
        name: 'Branch: All branches. Switch branch',
      }),
    );
    await user.click(screen.getByRole('menuitemradio', { name: 'Yaoundé' }));
    await screen.findByRole('button', {
      name: 'Branch: Yaoundé. Switch branch',
    });
    expect(storage.items[`hk.web.branch.${PORT_ID}`]).toBe(SECOND_ID);
  });

  it('sends the person back to the list from a business they are not in', async () => {
    const { router } = await renderApp({
      signedInAs: ADA,
      businesses: [PORT, ATELIER],
      path: '/b/01940000-0000-7000-8000-0000000000ff',
    });
    await heading('Choose a business');
    expect(at(router)).toBe('/businesses');
  });

  it('signs out from the account menu, back to sign in', async () => {
    const { router, user, store } = await renderApp({
      signedInAs: ADA,
      path: `/b/${PORT_ID}`,
    });
    await heading('Boutique du Port');
    await user.click(screen.getByRole('button', { name: 'Your account' }));
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    await heading('Sign in');
    expect(at(router)).toBe('/sign-in');
    expect(store.getState().status).toBe('signed_out');
  });

  it('keeps a session that must set up a strong factor at that step, until one is on', async () => {
    const { user, router, security } = await renderApp({
      signedInAs: SETUP_FIRST,
      path: `/b/${PORT_ID}`,
    });
    await heading('Secure your account first');
    // jsdom has no passkeys: the authenticator app it is.
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(
      await screen.findByRole('button', { name: 'I’ve added it' }),
    );
    await user.type(
      screen.getByLabelText(/Code from your authenticator app/),
      FAKE_AUTHENTICATOR_CODE,
    );
    await user.click(await screen.findByText('I have saved my backup codes'));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await heading('Boutique du Port');
    expect(at(router)).toBe(`/b/${PORT_ID}`);
    expect((await security.authenticatorStatus()).on).toBe(true);
  });

  it('shows that step when core refuses for want of a strong factor', async () => {
    const { store } = await renderApp({ signedInAs: ADA, path: '/' });
    await heading('Boutique du Port');
    // What the data client does on that refusal (its own tests show it).
    store.strongFactorRequired();
    await heading('Secure your account first');
  });

  it('keeps someone signed in away from the sign-in page', async () => {
    const { router } = await renderApp({
      signedInAs: ADA,
      path: '/sign-in',
    });
    await heading('Boutique du Port');
    expect(at(router)).toBe(`/b/${PORT_ID}`);
  });

  it('says a page does not exist', async () => {
    await renderApp({ signedInAs: ADA, path: '/nowhere' });
    await heading('This page does not exist');
  });

  it('speaks French', async () => {
    await renderApp({
      signedInAs: ADA,
      locale: 'fr-CM',
      businesses: [PORT, ATELIER],
    });
    await heading('Choisissez une entreprise');
    await waitFor(() => expect(document.documentElement.lang).toBe('fr-CM'));
  });
});
