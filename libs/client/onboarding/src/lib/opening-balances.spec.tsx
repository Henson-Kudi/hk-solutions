import { AUTH_MESSAGES } from '@hk/client/auth';
import { FakeChart, FakeLedger } from '@hk/client/data-client';
import {
  ClientProvider,
  DESIGN_SYSTEM_MESSAGES,
} from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import { COMMON_MESSAGES, mergeCatalogs } from '@hk/client/i18n';
import type { AccountView } from '@hk/contracts/core-api';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { ONBOARDING_MESSAGES } from './messages';
import {
  dayAfter,
  dayBefore,
  endOfLastMonth,
  isYearStart,
  openingAccounts,
  openingRequest,
  openingTotals,
  repeatedIn,
  valuesOfOpening,
  type OpeningValues,
} from './opening-balances';
import { OpeningBalancesStep } from './opening-balances-step';
import { SAMPLE_NORTHLAND, sampleChart } from './samples';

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
const BRANCH = '01940000-0000-7000-8000-0000000000a1';
const place = { businessId: BUSINESS };
const TODAY = '2027-03-10';
const CHART = sampleChart(SAMPLE_NORTHLAND);
const byCode = (code: string): AccountView => {
  const account = CHART.find((one) => one.code === code);
  if (account === undefined) throw new Error('missing from the sample chart');
  return account;
};
const codes = (accounts: readonly AccountView[]) =>
  accounts.map((one) => one.code);

const empty: OpeningValues = {
  lastDay: '2027-02-28',
  money: [],
  stock: [],
  equipment: [],
  loans: [],
  other: [],
  capital: '',
  sales: '',
  costs: '',
};

describe('opening balances, worked out', () => {
  it('offers each part its accounts, and keeps customers and computed ones out', () => {
    const accounts = openingAccounts(
      SAMPLE_NORTHLAND,
      'private_limited',
      CHART,
    );
    expect(codes(accounts.parts.money)).toEqual(['521', '552', '571']);
    expect(codes(accounts.parts.stock)).toEqual(['311']);
    expect(codes(accounts.parts.equipment)).toEqual(['244']);
    expect(codes(accounts.parts.loans)).toEqual(['162']);
    // No customers' account (411), no capital or retained earnings.
    expect(codes(accounts.parts.other)).toEqual(['103', '441']);
    expect(accounts.capital?.code).toBe('101');
    expect(accounts.retained?.code).toBe('121');
    expect(accounts.sales?.code).toBe('701');
    expect(accounts.costs?.code).toBe('601');
  });

  it('puts a sole trader’s capital on the owner’s capital', () => {
    const accounts = openingAccounts(SAMPLE_NORTHLAND, 'sole', CHART);
    expect(accounts.capital?.code).toBe('103');
    expect(codes(accounts.parts.other)).toEqual(['101', '441']);
  });

  it('counts days without time zones', () => {
    expect(dayAfter('2026-12-31')).toBe('2027-01-01');
    expect(dayAfter('2028-02-28')).toBe('2028-02-29');
    expect(dayBefore('2027-03-01')).toBe('2027-02-28');
    expect(endOfLastMonth('2027-03-10')).toBe('2027-02-28');
    expect(endOfLastMonth('2027-01-02')).toBe('2026-12-31');
    expect(isYearStart('2027-01-01', 1)).toBe(true);
    expect(isYearStart('2027-07-01', 7)).toBe(true);
    expect(isYearStart('2027-03-01', 1)).toBe(false);
  });

  it('sends each figure on its usual side, the day after, with the rest to retained earnings', () => {
    const accounts = openingAccounts(
      SAMPLE_NORTHLAND,
      'private_limited',
      CHART,
    );
    const values: OpeningValues = {
      ...empty,
      money: [
        { accountId: byCode('521').id, amount: '800000' },
        { accountId: byCode('571').id, amount: '' },
      ],
      stock: [{ accountId: byCode('311').id, amount: '300000' }],
      loans: [{ accountId: byCode('162').id, amount: '500000' }],
      capital: '100000',
      sales: '900000',
      costs: '600000',
    };
    const line = (code: string, debit: string, credit: string) => ({
      accountId: byCode(code).id,
      branchId: BRANCH,
      debit,
      credit,
    });
    // March: mid-year, so the year's totals go in.
    expect(
      openingRequest(
        { ...values, lastDay: '2027-02-28' },
        accounts,
        CHART,
        1,
        BRANCH,
        null,
      ),
    ).toEqual({
      asOf: '2027-03-01',
      lines: [
        line('521', '800000', '0'),
        line('311', '300000', '0'),
        line('162', '0', '500000'),
        line('101', '0', '100000'),
        line('701', '0', '900000'),
        line('601', '600000', '0'),
      ],
      difference: { accountId: byCode('121').id, branchId: BRANCH },
      replaces: null,
    });
    // The first day of the year: a balance sheet only.
    const yearStart = openingRequest(
      { ...values, lastDay: '2026-12-31' },
      accounts,
      CHART,
      1,
      BRANCH,
      null,
    );
    expect(yearStart.asOf).toBe('2027-01-01');
    expect(yearStart.lines.map((l) => l.accountId)).not.toContain(
      byCode('701').id,
    );
    // Own 1,100,000; owe 600,000; this year 300,000; kept 200,000.
    expect(openingTotals(values, accounts, CHART, true)).toEqual({
      own: '1100000',
      owe: '600000',
      result: '300000',
      kept: '200000',
    });
  });

  it('finds an account listed twice, across parts too', () => {
    expect(
      repeatedIn({
        ...empty,
        stock: [{ accountId: 'a', amount: '1' }],
        other: [
          { accountId: 'b', amount: '1' },
          { accountId: 'a', amount: '1' },
        ],
      }),
    ).toMatchObject({ stock: [], other: [1] });
  });

  it('opens with what is recorded, leaving out what balanced it', async () => {
    const accounts = openingAccounts(
      SAMPLE_NORTHLAND,
      'private_limited',
      CHART,
    );
    const values: OpeningValues = {
      ...empty,
      money: accounts.parts.money.map((one) => ({
        accountId: one.id,
        amount: one.code === '521' ? '800000' : '',
      })),
      equipment: [{ accountId: byCode('244').id, amount: '250000' }],
      other: [{ accountId: byCode('441').id, amount: '40000' }],
      capital: '100000',
      sales: '900000',
    };
    const posted = await new FakeLedger().putOpeningBalances(
      place,
      openingRequest(
        { ...values, lastDay: '2027-02-28' },
        accounts,
        CHART,
        1,
        BRANCH,
        null,
      ),
      'k',
    );
    expect(valuesOfOpening(posted.journal, accounts)).toEqual(values);
  });
});

function step(
  ledger = new FakeLedger(),
  options: { locale?: string; legalForm?: string } = {},
) {
  const chart = new FakeChart();
  chart.set(BUSINESS, CHART);
  const onContinue = vi.fn();
  const onSkip = vi.fn();
  let key = 0;
  inApp(
    <OpeningBalancesStep
      country={SAMPLE_NORTHLAND}
      chart={chart}
      ledger={ledger}
      place={place}
      currency="XAF"
      legalForm={options.legalForm ?? 'private_limited'}
      fiscalYearStartMonth={1}
      branchId={BRANCH}
      today={TODAY}
      onContinue={onContinue}
      onSkip={onSkip}
      newKey={() => `key-${++key}`}
    />,
    options.locale,
  );
  return { ledger, onContinue, onSkip };
}

const box = (name: RegExp | string) => screen.getByRole('textbox', { name });
const nthBox = (name: RegExp, index: number): HTMLElement => {
  const found = screen.getAllByRole('textbox', { name })[index];
  if (found === undefined) throw new Error(`no box ${index}`);
  return found;
};
const keptText = () =>
  screen
    .getAllByRole('listitem')
    .find((item) => item.textContent?.includes('Profit kept'))?.textContent;

describe('your opening balances', () => {
  it('records money, stock and a loan, the rest kept, the day after the last', async () => {
    const { ledger, onContinue } = step();
    await screen.findByRole('heading', { name: 'Your money' });
    expect(screen.getByText('HK starts on 1 March 2027.')).toBeTruthy();
    await userEvent.type(box('Account 521'), '800000');
    // One stock account: a new line names it already.
    await userEvent.click(screen.getByRole('button', { name: 'Add stock' }));
    await userEvent.type(nthBox(/Amount/, 0), '300000');
    await userEvent.click(screen.getByRole('button', { name: 'Add a loan' }));
    await userEvent.type(nthBox(/Amount/, 1), '500000');
    // Own 1,100,000; owe 500,000: 600,000 kept.
    expect(keptText()).toMatch(/600[\s\u202f\u00a0,.]?000/u);

    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(onContinue).toHaveBeenCalled());
    const line = (code: string, debit: string, credit: string) => ({
      accountId: byCode(code).id,
      branchId: BRANCH,
      debit,
      credit,
    });
    expect(ledger.openingsPosted).toEqual([
      {
        asOf: '2027-03-01',
        lines: [
          line('521', '800000', '0'),
          line('311', '300000', '0'),
          line('162', '0', '500000'),
        ],
        difference: { accountId: byCode('121').id, branchId: BRANCH },
        replaces: null,
      },
    ]);
  });

  it('records the capital and the year so far, the profit shown apart', async () => {
    const { ledger, onContinue } = step();
    await screen.findByRole('heading', { name: 'Your money' });
    await userEvent.type(box('Account 521'), '800000');
    await userEvent.type(nthBox(/Amount/, 0), '100000');
    await userEvent.type(box(/Sales so far/), '900000');
    await userEvent.type(box(/Costs so far/), '600000');
    // Own 800,000; owe 100,000; this year 300,000: 400,000 kept.
    expect(keptText()).toMatch(/400[\s\u202f\u00a0,.]?000/u);

    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(onContinue).toHaveBeenCalled());
    expect(ledger.openingsPosted[0]?.lines.map((l) => l.accountId)).toEqual(
      ['521', '101', '701', '601'].map((code) => byCode(code).id),
    );
  });

  it('hides the year so far when HK starts the year', async () => {
    step();
    await screen.findByRole('heading', { name: 'Your money' });
    expect(
      screen.getByRole('heading', { name: 'This year so far' }),
    ).toBeTruthy();
    const date = screen.getByRole('group', { name: /Your last day/ });
    // Day, month, year: the order of English in Cameroon.
    const [dayPart, month, year] = screen.getAllByRole('spinbutton');
    if (month === undefined || dayPart === undefined || year === undefined)
      throw new Error('three parts');
    expect(date).toBeTruthy();
    await userEvent.click(dayPart);
    await userEvent.keyboard('31');
    await userEvent.click(month);
    await userEvent.keyboard('12');
    await userEvent.click(year);
    await userEvent.keyboard('2026');
    expect(
      await screen.findByText('HK starts on 1 January 2027.'),
    ).toBeTruthy();
    expect(
      screen.queryByRole('heading', { name: 'This year so far' }),
    ).toBeNull();
  });

  it('says when there is nothing to record, and lets the step wait', async () => {
    const { ledger, onSkip } = step();
    await screen.findByRole('heading', { name: 'Your money' });
    await userEvent.click(screen.getByRole('button', { name: 'Add stock' }));
    await userEvent.click(
      screen.getByRole('button', { name: 'Remove Stock line 1' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/Enter at least one balance/)).toBeTruthy();
    expect(ledger.calls).not.toContain('putOpeningBalances');
    await userEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    expect(onSkip).toHaveBeenCalled();
  });

  it('opens with what is recorded, changes it once, then shows it as final', async () => {
    const ledger = new FakeLedger();
    const accounts = openingAccounts(
      SAMPLE_NORTHLAND,
      'private_limited',
      CHART,
    );
    const first = await ledger.putOpeningBalances(
      place,
      openingRequest(
        {
          ...empty,
          lastDay: '2026-12-31',
          money: [{ accountId: byCode('521').id, amount: '800000' }],
        },
        accounts,
        CHART,
        1,
        BRANCH,
        null,
      ),
      'seed',
    );
    const { onContinue } = step(ledger);
    expect(
      await screen.findByText('Recorded as of 1 January 2027'),
    ).toBeTruthy();
    const bank = box('Account 521') as HTMLInputElement;
    expect(bank.value).toMatch(/^800[\s\u202f\u00a0,.]?000$/u);
    await userEvent.clear(bank);
    await userEvent.type(bank, '850000');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(onContinue).toHaveBeenCalled());
    expect(ledger.openingsPosted.at(-1)).toMatchObject({
      replaces: first.journal.id,
      asOf: '2027-01-01',
    });

    cleanup();
    step(ledger);
    expect(await screen.findByText(/already changed once/)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('shows what someone recorded meanwhile, to change it knowingly', async () => {
    const ledger = new FakeLedger();
    step(ledger);
    await screen.findByRole('heading', { name: 'Your money' });
    const accounts = openingAccounts(
      SAMPLE_NORTHLAND,
      'private_limited',
      CHART,
    );
    await ledger.putOpeningBalances(
      place,
      openingRequest(
        {
          ...empty,
          lastDay: '2027-02-28',
          money: [{ accountId: byCode('571').id, amount: '9000' }],
        },
        accounts,
        CHART,
        1,
        BRANCH,
        null,
      ),
      'other',
    );
    await userEvent.type(box('Account 521'), '800000');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/Recorded as of 1 March 2027/)).toBeTruthy();
    expect(ledger.openingsPosted).toHaveLength(1);
  });

  it('speaks French, and names the step for a business moving in', async () => {
    step(new FakeLedger(), { locale: 'fr-CM' });
    expect(
      await screen.findByRole('heading', { name: 'Votre argent' }),
    ).toBeTruthy();
    expect(screen.getAllByText('Soldes d’ouverture').length).toBeGreaterThan(0);
  });
});
