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
import { SAMPLE_NORTHLAND, SAMPLE_SOUTHLAND, sampleChart } from './samples';
import {
  OTHER_COST,
  capitalAccounts,
  costAccounts,
  costKinds,
  repeatedRows,
  startingMoneyRequest,
  valuesOfJournal,
} from './starting-money';
import { StartingMoneyStep } from './starting-money-step';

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
const TODAY = '2027-01-02';
const CHART = sampleChart(SAMPLE_NORTHLAND);
const byCode = (code: string): AccountView => {
  const account = CHART.find((one) => one.code === code);
  if (account === undefined) throw new Error('missing from the sample chart');
  return account;
};
const codes = (accounts: readonly AccountView[]) =>
  accounts.map((one) => one.code);

describe('the starting money, worked out', () => {
  it('takes capital on money accounts, and costs on expenses or other assets', () => {
    expect(codes(capitalAccounts(CHART))).toEqual(['521', '552', '571']);
    // Not a customers' account (411): it needs the customer named.
    expect(codes(costAccounts(CHART))).toEqual([
      '244',
      '6324',
      '6328',
      '311',
      '601',
      '6468',
    ]);
  });

  it('offers the country’s kinds whose account the chart has', () => {
    expect(
      costKinds(SAMPLE_NORTHLAND, CHART).map((k) => [k.key, k.account.code]),
    ).toEqual([
      ['registration', '6468'],
      ['legal', '6324'],
      ['equipment', '244'],
    ]);
    const without = CHART.filter((one) => one.code !== '6468');
    expect(costKinds(SAMPLE_NORTHLAND, without).map((k) => k.key)).toEqual([
      'legal',
      'equipment',
    ]);
    expect(costKinds(SAMPLE_SOUTHLAND, sampleChart(SAMPLE_SOUTHLAND))).toEqual(
      [],
    );
  });

  it('finds an account named twice, after the first', () => {
    expect(repeatedRows(['a', null, 'b', 'a', null, 'a'])).toEqual([3, 5]);
  });

  it('opens with what the journal records, each cost of its kind or other', async () => {
    const kinds = costKinds(SAMPLE_NORTHLAND, CHART);
    const request = startingMoneyRequest(
      {
        date: '2026-12-15',
        capital: [
          { accountId: byCode('521').id, amount: '400000' },
          { accountId: byCode('571').id, amount: '100000' },
        ],
        costs: [
          { what: 'legal', accountId: null, amount: '85000' },
          { what: OTHER_COST, accountId: byCode('6328').id, amount: '12000' },
        ],
      },
      kinds,
      BRANCH,
      null,
      (kind) => kind.name.en,
    );
    expect(request.costs).toEqual([
      {
        accountId: byCode('6324').id,
        branchId: BRANCH,
        amount: '85000',
        memo: 'Notary and legal fees',
      },
      { accountId: byCode('6328').id, branchId: BRANCH, amount: '12000' },
    ]);
    const posted = await new FakeLedger().postStartingMoney(
      place,
      request,
      'k',
    );
    expect(valuesOfJournal(posted.journal, CHART, kinds)).toEqual({
      date: '2026-12-15',
      capital: [
        { accountId: byCode('521').id, amount: '400000' },
        { accountId: byCode('571').id, amount: '100000' },
      ],
      costs: [
        { what: 'legal', accountId: null, amount: '85000' },
        { what: OTHER_COST, accountId: byCode('6328').id, amount: '12000' },
      ],
    });
  });
});

function step(ledger = new FakeLedger({ today: TODAY }), locale = 'en-CM') {
  const chart = new FakeChart();
  chart.set(BUSINESS, CHART);
  const onContinue = vi.fn();
  const onSkip = vi.fn();
  let key = 0;
  inApp(
    <StartingMoneyStep
      country={SAMPLE_NORTHLAND}
      chart={chart}
      ledger={ledger}
      place={place}
      currency="XAF"
      branchId={BRANCH}
      today={TODAY}
      onContinue={onContinue}
      onSkip={onSkip}
      newKey={() => `key-${++key}`}
    />,
    locale,
  );
  return { ledger, onContinue, onSkip };
}

const pick = async (field: HTMLElement, option: string) => {
  await userEvent.click(field);
  await userEvent.click(await screen.findByRole('option', { name: option }));
};
const nth = <T,>(list: readonly T[], index: number): T => {
  const item = list[index];
  if (item === undefined) throw new Error(`no item ${index}`);
  return item;
};
const paidInto = () => screen.getAllByRole('button', { name: /Paid into/ });
const amounts = () => screen.getAllByRole('textbox', { name: /Amount/ });
const whats = () => screen.getAllByRole('button', { name: /What it was for/ });

describe('your starting money', () => {
  it('records capital split over two accounts, the owners’ capital on the other side', async () => {
    const { ledger, onContinue } = step();
    await screen.findByRole('heading', { name: 'Capital brought in' });
    await pick(nth(paidInto(), 0), 'Account 521');
    await userEvent.type(nth(amounts(), 0), '400000');
    await userEvent.click(
      screen.getByRole('button', { name: 'Add another account' }),
    );
    await pick(nth(paidInto(), 1), 'Account 571');
    await userEvent.type(nth(amounts(), 1), '100000');
    expect(screen.getByText('The owners’ capital')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(onContinue).toHaveBeenCalled());
    expect(ledger.posted).toEqual([
      {
        date: TODAY,
        capital: [
          { accountId: byCode('521').id, branchId: BRANCH, amount: '400000' },
          { accountId: byCode('571').id, branchId: BRANCH, amount: '100000' },
        ],
        costs: [],
        replaces: null,
      },
    ]);
  });

  it('records the costs the owners paid, by kind or on an account picked', async () => {
    const { ledger, onContinue } = step();
    await screen.findByRole('heading', { name: 'Capital brought in' });
    await userEvent.click(
      screen.getByRole('button', { name: 'Remove capital line 1' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add a cost' }));
    await pick(nth(whats(), 0), 'Notary and legal fees');
    await userEvent.type(nth(amounts(), 0), '85000');
    await userEvent.click(screen.getByRole('button', { name: 'Add a cost' }));
    await pick(nth(whats(), 1), 'Something else');
    await userEvent.type(nth(amounts(), 1), '12000');
    await userEvent.type(
      screen.getByRole('combobox', { name: /Account/ }),
      '6328',
    );
    await userEvent.click(await screen.findByRole('option', { name: /6328/ }));
    expect(screen.getByText('Owed back to the owners')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(onContinue).toHaveBeenCalled());
    expect(ledger.posted).toEqual([
      {
        date: TODAY,
        capital: [],
        costs: [
          {
            accountId: byCode('6324').id,
            branchId: BRANCH,
            amount: '85000',
            memo: 'Notary and legal fees',
          },
          { accountId: byCode('6328').id, branchId: BRANCH, amount: '12000' },
        ],
        replaces: null,
      },
    ]);
  });

  it('asks for one line per account, and sends nothing until then', async () => {
    const { ledger } = step();
    await screen.findByRole('heading', { name: 'Capital brought in' });
    await pick(nth(paidInto(), 0), 'Account 521');
    await userEvent.type(nth(amounts(), 0), '400000');
    await userEvent.click(
      screen.getByRole('button', { name: 'Add another account' }),
    );
    await pick(nth(paidInto(), 1), 'Account 521');
    await userEvent.type(nth(amounts(), 1), '100000');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/Already listed above/)).toBeTruthy();
    expect(ledger.calls).not.toContain('postStartingMoney');
  });

  it('says when there is nothing to record, and lets the step wait', async () => {
    const { ledger, onSkip } = step();
    await screen.findByRole('heading', { name: 'Capital brought in' });
    await userEvent.click(
      screen.getByRole('button', { name: 'Remove capital line 1' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/Add the capital or a cost/)).toBeTruthy();
    expect(ledger.calls).not.toContain('postStartingMoney');

    await userEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    expect(onSkip).toHaveBeenCalled();
  });

  it('opens with what is recorded, changes it once, then shows it as final', async () => {
    const ledger = new FakeLedger({ today: TODAY });
    const first = await ledger.postStartingMoney(
      place,
      {
        date: '2026-12-15',
        capital: [
          { accountId: byCode('521').id, branchId: BRANCH, amount: '400000' },
        ],
        costs: [],
        replaces: null,
      },
      'seed',
    );
    const { onContinue } = step(ledger);
    expect(
      await screen.findByText('Recorded on 15 December 2026'),
    ).toBeTruthy();
    const box = nth(amounts(), 0) as HTMLInputElement;
    expect(box.value).toMatch(/^400[\s\u202f\u00a0,.]?000$/u);
    await userEvent.clear(box);
    await userEvent.type(box, '450000');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(onContinue).toHaveBeenCalled());
    expect(ledger.posted.at(-1)).toMatchObject({
      replaces: first.journal.id,
      capital: [{ amount: '450000' }],
    });

    cleanup();
    step(ledger);
    expect(await screen.findByText(/already changed once/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Paid into/ })).toBeNull();
  });

  it('shows what someone recorded meanwhile, to change it knowingly', async () => {
    const ledger = new FakeLedger({ today: TODAY });
    step(ledger);
    await screen.findByRole('heading', { name: 'Capital brought in' });
    // Someone else records it while this form is open.
    await ledger.postStartingMoney(
      place,
      {
        date: TODAY,
        capital: [
          { accountId: byCode('571').id, branchId: BRANCH, amount: '90000' },
        ],
        costs: [],
        replaces: null,
      },
      'other',
    );
    await pick(nth(paidInto(), 0), 'Account 521');
    await userEvent.type(nth(amounts(), 0), '400000');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/Recorded on 2 January 2027/)).toBeTruthy();
    expect(ledger.posted).toHaveLength(1);
  });

  it('speaks French', async () => {
    step(new FakeLedger({ today: TODAY }), 'fr-CM');
    expect(
      await screen.findByRole('heading', { name: 'Capital apporté' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Passer pour l’instant' }),
    ).toBeTruthy();
  });
});
