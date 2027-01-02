import { AUTH_MESSAGES } from '@hk/client/auth';
import { FakeChart } from '@hk/client/data-client';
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
import { ONBOARDING_MESSAGES } from './messages';
import {
  moneyAccounts,
  moneyHomes,
  planMoneyAccount,
  walletProviders,
} from './money-accounts';
import { MoneyStep } from './money-step';
import { SAMPLE_NORTHLAND, SAMPLE_SOUTHLAND, sampleChart } from './samples';
import { StartStep } from './start-step';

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
const BUSINESS = '01940000-0000-7000-8000-0000000000b1';
const place = { businessId: BUSINESS };
const name = (text: string) => ({ en: text, fr: text });
const must = <T,>(value: T | undefined): T => {
  if (value === undefined) throw new Error('missing from the sample chart');
  return value;
};
const disabled = (element: HTMLElement) =>
  element.hasAttribute('disabled') ||
  element.getAttribute('aria-disabled') === 'true';

describe('where a business keeps its money', () => {
  it('offers the kinds the country’s chart has, each with its home', () => {
    expect(moneyHomes(SAMPLE_NORTHLAND)).toEqual([
      { kind: 'bank', code: '521' },
      { kind: 'mobile_money', code: '552' },
      { kind: 'cash', code: '571' },
    ]);
    // No wallets where the chart has no account for them.
    expect(moneyHomes(SAMPLE_SOUTHLAND)).toEqual([
      { kind: 'bank', code: '1210' },
      { kind: 'cash', code: '1110' },
    ]);
    expect(walletProviders(SAMPLE_NORTHLAND).map((one) => one.key)).toEqual([
      'sunrise_pay',
      'lake_wallet',
    ]);
  });

  it('has the first account beneath a home take it over, and the next sit beside it', () => {
    const chart = sampleChart(SAMPLE_NORTHLAND);
    const home = chart.find((account) => account.code === '571');
    const first = planMoneyAccount(SAMPLE_NORTHLAND, chart, 'cash', name('A'));
    expect(first).toEqual({
      code: '5711',
      name: name('A'),
      parentId: home?.id,
      takesOverParent: true,
    });
    const after = [
      ...chart.map((account) =>
        account.id === home?.id
          ? { ...account, isPostable: false, systemRole: null }
          : account,
      ),
      {
        ...must(home),
        id: 'added',
        code: '5711',
        parentId: home?.id ?? null,
      },
    ];
    expect(
      planMoneyAccount(SAMPLE_NORTHLAND, after, 'cash', name('B')),
    ).toEqual({
      code: '5712',
      name: name('B'),
      parentId: home?.id,
    });
  });

  it('keeps a code to the country’s pattern: four digits, the last 0 replaced', () => {
    const chart = sampleChart(SAMPLE_SOUTHLAND);
    expect(
      planMoneyAccount(SAMPLE_SOUTHLAND, chart, 'bank', name('A'))?.code,
    ).toBe('1211');
    expect(
      planMoneyAccount(SAMPLE_SOUTHLAND, chart, 'mobile_money', name('A')),
    ).toBeNull();
  });

  it('says when no code is left beneath a home', () => {
    const chart = sampleChart(SAMPLE_SOUTHLAND);
    const home = chart.find((account) => account.code === '1210');
    const taken = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(
      (digit) => ({
        ...must(home),
        id: `taken-${digit}`,
        code: `121${digit}`,
        parentId: home?.id ?? null,
      }),
    );
    expect(
      planMoneyAccount(
        SAMPLE_SOUTHLAND,
        [...chart, ...taken],
        'bank',
        name('A'),
      ),
    ).toBeNull();
  });

  it('lists only the accounts beneath the homes, by kind', () => {
    const chart = sampleChart(SAMPLE_NORTHLAND);
    expect(moneyAccounts(moneyHomes(SAMPLE_NORTHLAND), chart)).toEqual([]);
  });
});

describe('the starting point', () => {
  it('goes on with the choice made, and notes what moving means', async () => {
    const onChoose = vi.fn();
    inApp(<StartStep onChoose={onChoose} />);
    const go = screen.getByRole('button', { name: 'Continue' });
    expect(disabled(go)).toBe(true);
    await userEvent.click(
      screen.getByRole('radio', { name: /An existing business/ }),
    );
    expect(screen.getByText(/You enter opening balances once/)).toBeTruthy();
    await userEvent.click(go);
    expect(onChoose).toHaveBeenCalledWith('existing');
  });

  it('speaks French', () => {
    inApp(<StartStep onChoose={() => undefined} />, 'fr-CM');
    expect(
      screen.getByRole('heading', { name: 'D’où partez-vous ?' }),
    ).toBeTruthy();
  });
});

function money(country = SAMPLE_NORTHLAND, chart = new FakeChart()) {
  if (chart.chartOf(BUSINESS).length === 0)
    chart.set(BUSINESS, sampleChart(country));
  const onContinue = vi.fn();
  let key = 0;
  inApp(
    <MoneyStep
      country={country}
      chart={chart}
      place={place}
      startingPoint="new"
      onContinue={onContinue}
      newKey={() => `key-${++key}`}
    />,
  );
  return { chart, onContinue };
}

describe('where your money is', () => {
  it('adds a till, a bank and a wallet, each beneath its home', async () => {
    const { chart } = money();
    expect(await screen.findByText(/Nothing added yet/)).toBeTruthy();

    await userEvent.click(
      screen.getByRole('button', { name: 'Add a cash till' }),
    );
    await userEvent.type(
      screen.getByRole('textbox', { name: /Name of the till/ }),
      'Till, market stall',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Till, market stall');

    await userEvent.click(
      screen.getByRole('button', { name: 'Add a bank account' }),
    );
    await userEvent.type(
      screen.getByRole('textbox', { name: /Bank and account/ }),
      'City Bank',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('City Bank');

    await userEvent.click(screen.getByRole('button', { name: 'Add a wallet' }));
    await userEvent.click(screen.getByRole('button', { name: /Service/ }));
    await userEvent.click(screen.getByRole('option', { name: 'Sunrise Pay' }));
    await userEvent.type(
      screen.getByRole('textbox', { name: /Which wallet/ }),
      'Shop phone',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Sunrise Pay, Shop phone');

    expect(chart.added.map((one) => [one.code, one.takesOverParent])).toEqual([
      ['5711', true],
      ['5211', true],
      ['5521', true],
    ]);
    // Banks first, then wallets, then tills.
    const rows = within(
      screen.getByRole('list', { name: 'Where the business keeps its money' }),
    ).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('City Bank'),
      expect.stringContaining('Sunrise Pay, Shop phone'),
      expect.stringContaining('Till, market stall'),
    ]);
  });

  it('adds a second till beside the first, taking nothing over', async () => {
    const { chart } = money();
    for (const till of ['Till, front', 'Till, back']) {
      await userEvent.click(
        await screen.findByRole('button', { name: 'Add a cash till' }),
      );
      await userEvent.type(
        screen.getByRole('textbox', { name: /Name of the till/ }),
        till,
      );
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByText(till);
    }
    expect(chart.added.map((one) => [one.code, one.takesOverParent])).toEqual([
      ['5711', true],
      ['5712', undefined],
    ]);
  });

  it('renames one, and when someone renamed it meanwhile, tries again on what is there now', async () => {
    const chart = new FakeChart();
    chart.set(BUSINESS, sampleChart(SAMPLE_NORTHLAND));
    const home = chart.chartOf(BUSINESS).find((one) => one.code === '571');
    const { account: till } = await chart.addAccount(
      place,
      {
        code: '5711',
        name: name('Till'),
        parentId: home?.id,
        takesOverParent: true,
      },
      'seed',
    );
    money(SAMPLE_NORTHLAND, chart);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Edit Till' }),
    );
    const field = screen.getByRole('textbox', { name: /Name/ });
    await userEvent.clear(field);
    await userEvent.type(field, 'Till, market');
    // Someone else, elsewhere, while the dialog is open.
    await chart.renameAccount(
      place,
      till.id,
      { name: name('Till, front'), version: till.version },
      'elsewhere',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText(/Someone changed this account meanwhile/),
    ).toBeTruthy();
    // The list shows what is there now, and trying again goes through.
    expect(screen.getByText('Till, front')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Till, market');
    expect(
      chart.chartOf(BUSINESS).find((one) => one.id === till.id),
    ).toMatchObject({ name: name('Till, market'), version: 3 });
  });

  it('offers no wallet where the country has none', async () => {
    money(SAMPLE_SOUTHLAND);
    await screen.findByRole('button', { name: 'Add a cash till' });
    expect(screen.queryByRole('button', { name: 'Add a wallet' })).toBeNull();
  });

  it('goes on with nothing added, and says when the chart cannot be read', async () => {
    const { onContinue } = money();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Continue' }),
    );
    expect(onContinue).toHaveBeenCalled();
    cleanup();

    const broken = new FakeChart();
    inApp(
      <MoneyStep
        country={SAMPLE_NORTHLAND}
        chart={broken}
        place={place}
        startingPoint="existing"
        onContinue={() => undefined}
      />,
    );
    expect(
      await screen.findByText('We couldn’t load your accounts.'),
    ).toBeTruthy();
    broken.set(BUSINESS, sampleChart(SAMPLE_NORTHLAND));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(screen.getByText(/Next you’ll type what each/)).toBeTruthy(),
    );
    expect(disabled(screen.getByRole('button', { name: 'Continue' }))).toBe(
      false,
    );
  });
});
