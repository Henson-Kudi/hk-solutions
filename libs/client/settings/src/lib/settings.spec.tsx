import { ApiProblem, FakeChart } from '@hk/client/data-client';
import {
  ClientProvider,
  DESIGN_SYSTEM_MESSAGES,
} from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import { COMMON_MESSAGES, mergeCatalogs } from '@hk/client/i18n';
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { ChartOfAccounts } from './chart-page';
import { chartRows, usedIn } from './chart-tree';
import { SETTINGS_MESSAGES } from './messages';
import { chartRightsOf, settingsPagesFor, type ChartRights } from './pages';
import { SettingsNav } from './settings-nav';
import { SAMPLE_BRANCHES, SAMPLE_BUSINESS, sampleChart } from './samples';

afterEach(cleanup);

const CATALOGS = mergeCatalogs(
  COMMON_MESSAGES,
  DESIGN_SYSTEM_MESSAGES,
  FORMS_MESSAGES,
  SETTINGS_MESSAGES,
);

const inApp = (node: ReactNode, locale = 'en-CM') =>
  render(
    <ClientProvider locale={locale} catalogs={CATALOGS}>
      {node}
    </ClientProvider>,
  );

const codeOf = (code: string) => {
  const account = sampleChart().find((one) => one.code === code);
  if (account === undefined) throw new Error(`no account ${code}`);
  return account;
};

describe('the chart, worked out', () => {
  it('puts each account beneath its parent, siblings by code', () => {
    const rows = chartRows(sampleChart(), { locale: 'en' });
    expect(
      rows.map((row) => `${'  '.repeat(row.depth)}${row.account.code}`),
    ).toEqual([
      '1',
      '  101',
      '4',
      '  411',
      '5',
      '  521',
      '  571',
      '6',
      '  601',
      '  622',
      '    6222',
      '7',
      '  701',
    ]);
  });

  it('finds by code or name, without accents, and keeps the parents above', () => {
    const found = (search: string, locale = 'en') =>
      chartRows(sampleChart(), { search, locale }).map(
        (row) => `${row.account.code}${row.isMatch ? '' : '*'}`,
      );
    expect(found('shop')).toEqual(['6*', '622*', '6222']);
    expect(found('62')).toEqual(['6*', '622', '6222']);
    expect(found('tresor', 'fr')).toEqual(['5']);
  });

  it('shows the balance sheet, or income and expenses', () => {
    const codes = (view: 'balance' | 'income') =>
      chartRows(sampleChart(), { view, locale: 'en' })
        .filter((row) => row.depth === 0)
        .map((row) => row.account.code);
    expect(codes('balance')).toEqual(['1', '4', '5']);
    expect(codes('income')).toEqual(['6', '7']);
  });

  it('says who uses an account, from the nearest account that decides', () => {
    const chart = sampleChart().map((one) =>
      one.code === '6'
        ? {
            ...one,
            branchPolicy: 'BRANCH_RESTRICTED' as const,
            allowedBranchIds: [SAMPLE_BRANCHES[0]?.id ?? ''],
          }
        : one,
    );
    const of = (code: string) =>
      usedIn(chart.find((one) => one.code === code) ?? codeOf(code), chart);
    expect(of('101')).toEqual({ kind: 'all' });
    expect(of('6222')).toEqual({
      kind: 'some',
      branchIds: [SAMPLE_BRANCHES[0]?.id],
    });
    expect(usedIn({ ...codeOf('571'), ownerBranchId: 'b' }, chart)).toEqual({
      kind: 'own',
      branchId: 'b',
    });
  });

  it('shows pages and buttons by permission, all of them to the owner', () => {
    expect(settingsPagesFor({ isOwner: true, permissions: [] })).toEqual([
      'accounts',
    ]);
    expect(settingsPagesFor({ isOwner: false, permissions: [] })).toEqual([]);
    expect(
      chartRightsOf({
        isOwner: false,
        permissions: ['accounts:view', 'accounts:archive'],
      }),
    ).toEqual({ add: false, change: false, archive: true });
  });
});

const ALL: ChartRights = { add: true, change: true, archive: true };

const screenWith = (
  options: {
    rights?: ChartRights;
    locale?: string;
    chart?: FakeChart;
  } = {},
) => {
  const chart = options.chart ?? new FakeChart();
  if (options.chart === undefined) chart.set(SAMPLE_BUSINESS, sampleChart());
  let n = 0;
  inApp(
    <ChartOfAccounts
      chart={chart}
      place={{ businessId: SAMPLE_BUSINESS }}
      rights={options.rights ?? ALL}
      branches={SAMPLE_BRANCHES}
      frameworkName="XA"
      newKey={() => `key-${++n}`}
    />,
    options.locale,
  );
  return chart;
};

const table = () => screen.findByRole('grid', { name: 'Chart of accounts' });
const rowOf = (name: string) =>
  screen.getByRole('row', { name: new RegExp(name) });

describe('the chart of accounts screen', () => {
  it('shows the tree, what HK posts to, and who uses each account', async () => {
    screenWith();
    await table();
    expect(
      screen.getByText(
        'Accounts from the XA chart, plus any you add. System accounts can’t be removed.',
      ),
    ).toBeTruthy();
    expect(within(rowOf('Customers')).getByText('System')).toBeTruthy();
    expect(within(rowOf('Shop rent')).getByText('All branches')).toBeTruthy();
    expect(screen.getAllByRole('row')).toHaveLength(14);
  });

  it('finds by name and shows income and expenses', async () => {
    const user = userEvent.setup();
    screenWith();
    await table();
    await user.type(
      screen.getByRole('searchbox', { name: 'Search by code or name' }),
      'shop',
    );
    expect(screen.getAllByRole('row')).toHaveLength(4);
    await user.clear(screen.getByRole('searchbox'));
    await user.click(
      screen.getByRole('radio', { name: 'Income and expenses' }),
    );
    expect(screen.queryByText('Customers')).toBeNull();
    expect(screen.getByText('Sales of goods')).toBeTruthy();
    await user.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByText('No account matches “zzz”.')).toBeTruthy();
  });

  it('adds an account beneath another', async () => {
    const user = userEvent.setup();
    const chart = screenWith();
    await table();
    await user.click(screen.getByRole('button', { name: 'Add an account' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Add an account',
    });
    await user.type(
      within(dialog).getByRole('combobox', { name: /Goes under/ }),
      '622',
    );
    await user.click(await screen.findByRole('option', { name: '622 Rent' }));
    expect(within(dialog).getByText('Usually starts with 622.')).toBeTruthy();
    await user.type(
      within(dialog).getByRole('textbox', { name: /Code/ }),
      '6223',
    );
    await user.type(
      within(dialog).getByRole('textbox', { name: /English/ }),
      'Store rent',
    );
    await user.type(
      within(dialog).getByRole('textbox', { name: /French/ }),
      'Loyer du dépôt',
    );
    await user.click(
      within(dialog).getByRole('button', { name: 'Add account' }),
    );
    expect(await screen.findByText('6223 Store rent added')).toBeTruthy();
    expect(chart.added).toEqual([
      {
        code: '6223',
        name: { en: 'Store rent', fr: 'Loyer du dépôt' },
        parentId: codeOf('622').id,
      },
    ]);
    await waitFor(() => expect(rowOf('Store rent')).toBeTruthy());
  });

  it('says a parent in use hands over its balance, and asks for the takeover', async () => {
    const user = userEvent.setup();
    const chart = screenWith();
    await table();
    await user.click(screen.getByRole('button', { name: 'Add an account' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(
      within(dialog).getByRole('combobox', { name: /Goes under/ }),
      '571',
    );
    await user.click(await screen.findByRole('option', { name: '571 Cash' }));
    expect(within(dialog).getByText('571 Cash is in use')).toBeTruthy();
    await user.type(
      within(dialog).getByRole('textbox', { name: /Code/ }),
      '5711',
    );
    await user.type(
      within(dialog).getByRole('textbox', { name: /English/ }),
      'Till',
    );
    await user.type(
      within(dialog).getByRole('textbox', { name: /French/ }),
      'Caisse',
    );
    await user.click(
      within(dialog).getByRole('button', { name: 'Add and take over' }),
    );
    await screen.findByText('5711 Till added');
    expect(chart.added[0]).toMatchObject({ takesOverParent: true });
  });

  it('changes names and the branches that use an account', async () => {
    const user = userEvent.setup();
    const chart = screenWith();
    await table();
    await user.click(
      screen.getByRole('button', { name: 'Edit 6222 Shop rent' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Edit 6222 Shop rent',
    });
    const english = within(dialog).getByRole('textbox', { name: /English/ });
    await user.clear(english);
    await user.type(english, 'Harbour shop rent');
    await user.click(within(dialog).getByRole('button', { name: /Branches/ }));
    await user.click(
      await screen.findByRole('option', { name: 'Only the branches chosen' }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(
      await within(dialog).findByText('Choose at least one branch.'),
    ).toBeTruthy();
    await user.click(within(dialog).getByText('Harbour Road'));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await screen.findByText('6222 Harbour shop rent saved');
    const saved = chart
      .chartOf(SAMPLE_BUSINESS)
      .find((one) => one.code === '6222');
    expect(saved).toMatchObject({
      name: { en: 'Harbour shop rent', fr: 'Loyer de la boutique' },
      branchPolicy: 'BRANCH_RESTRICTED',
      allowedBranchIds: [SAMPLE_BRANCHES[0]?.id],
    });
    await waitFor(() =>
      expect(
        within(rowOf('Harbour shop rent')).getByText('Harbour Road'),
      ).toBeTruthy(),
    );
  });

  it('keeps a system account’s code, and refuses to archive money in plain words', async () => {
    const user = userEvent.setup();
    const chart = screenWith();
    chart.withBalance.add(codeOf('601').id);
    await table();
    await user.click(
      screen.getByRole('button', { name: 'Edit 411 Customers' }),
    );
    let dialog = await screen.findByRole('dialog');
    expect(
      (
        within(dialog).getByRole('textbox', {
          name: /Code/,
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    expect(
      within(dialog).queryByRole('button', { name: 'Archive' }),
    ).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await user.click(
      screen.getByRole('button', { name: 'Edit 601 Purchases of goods' }),
    );
    dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Archive' }));
    expect(
      await within(dialog).findByText(
        'This account still holds money. Move its balance first, then archive it.',
      ),
    ).toBeTruthy();
  });

  it('archives an account, shows it among the archived, and restores it', async () => {
    const user = userEvent.setup();
    const chart = screenWith();
    await table();
    await user.click(screen.getByRole('button', { name: 'Edit 521 Banks' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Archive',
      }),
    );
    await screen.findByText('521 Banks archived');
    await waitFor(() => expect(screen.queryByText('Banks')).toBeNull());
    await user.click(screen.getByRole('checkbox', { name: 'Show archived' }));
    expect(within(rowOf('Banks')).getByText('Archived')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Edit 521 Banks' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Restore' }));
    await screen.findByText('521 Banks restored');
    expect(chart.calls).toContain('restoreAccount');
  });

  it('shows no buttons to someone who may only look', async () => {
    screenWith({ rights: { add: false, change: false, archive: false } });
    await table();
    expect(screen.queryByRole('button', { name: 'Add an account' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull();
  });

  it('says when the chart could not be loaded, and tries again', async () => {
    const user = userEvent.setup();
    const chart = new FakeChart();
    const accounts = vi
      .spyOn(chart, 'accounts')
      .mockRejectedValueOnce(
        new ApiProblem({ status: 503, code: 'UNAVAILABLE' }),
      );
    chart.set(SAMPLE_BUSINESS, sampleChart());
    screenWith({ chart });
    expect(
      await screen.findByText('We couldn’t load your chart of accounts.'),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await table();
    expect(accounts).toHaveBeenCalledTimes(2);
  });

  it('speaks French', async () => {
    screenWith({ locale: 'fr-CM' });
    await screen.findByRole('grid', { name: 'Plan comptable' });
    expect(screen.getByText('Loyer de la boutique')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Ajouter un compte' }),
    ).toBeTruthy();
  });
});

describe('the settings menu', () => {
  it('goes back to the app, and lists the pages the person sees', () => {
    inApp(
      <SettingsNav
        business={{ name: 'Boutique Example', initials: 'BE' }}
        pages={['accounts']}
        current="accounts"
        hrefOf={(page) => `/b/x/settings/${page}`}
        backHref="/b/x"
      />,
    );
    expect(
      screen
        .getByRole('link', { name: 'Back to the app' })
        .getAttribute('href'),
    ).toBe('/b/x');
    const page = screen.getByRole('link', { name: 'Chart of accounts' });
    expect(page.getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('Accounting')).toBeTruthy();
    expect(screen.queryByText('Sales')).toBeNull();
  });
});
