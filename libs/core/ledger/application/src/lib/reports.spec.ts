import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
} from '@hk/core/accounts/domain';
import {
  TEST_CONTACT_IDS,
  LEDGER_ERRORS,
  testIntent,
  type JournalIntent,
} from '@hk/core/ledger/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import {
  createFakeLedgerGate,
  createInMemoryLedgerStore,
  createTestChartReader,
  createTestLedgerProfiles,
} from './in-memory';
import { createLedger } from './ledger';
import type { Actor, BusinessScope } from './ports';
import { REPORT_USE_CASES, createLedgerReports } from './reports';
import { ledgerReportsConformance } from './reports-conformance';

/**
 * The reports, read from books the ledger's own use cases have written.
 * The arithmetic of each report is tested in core/ledger/domain; these
 * tests are about who may ask, for which branch, and that a report shows
 * what was posted.
 *
 * Every name, amount and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const viewer: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: ['reports:view'],
};
const branchTwoViewer: Actor = { ...viewer, branchIds: [TEST_BRANCH_2] };
/** May read and write journals, and not see reports. */
const bookkeeper: Actor = {
  userId: id(0xa3),
  isOwner: false,
  permissions: ['journals:view', 'journals:create', 'periods:view'],
};

/**
 * A shop that sold 100 on credit in March (branch 1), 40 for cash in March
 * (branch 2), and 60 on credit in April (branch 1).
 */
const trading = async (options: { inSetup?: boolean } = {}) => {
  const store = createInMemoryLedgerStore();
  const chart = createTestChartReader();
  const profiles = createTestLedgerProfiles();
  const ledger = createLedger({
    ...store,
    chart,
    profiles,
    gate: createFakeLedgerGate(),
    newId: sequentialIds(0x7),
  });
  const reports = createLedgerReports({
    ...store,
    chart,
    profiles,
    gate: createFakeLedgerGate({ inSetup: options.inSetup }),
  });
  await ledger.openFiscalYear({
    scope: SHOP,
    actor: owner,
    startDate: '2026-01-01',
  });
  const post = (intent: Partial<JournalIntent>) =>
    ledger.postEvent({ scope: SHOP, intent: testIntent(intent) });
  await post({});
  await post({
    eventId: id(0xe102),
    documentDate: '2026-03-20',
    branchId: TEST_BRANCH_2,
    lines: [
      { kind: 'line.cash', amount: '40.00' },
      { kind: 'line.revenue', amount: '40.00' },
    ],
  });
  await post({
    eventId: id(0xe103),
    documentDate: '2026-04-02',
    lines: [
      {
        kind: 'line.receivable',
        amount: '60.00',
        contactId: TEST_CONTACT_IDS.customer,
      },
      { kind: 'line.revenue', amount: '60.00' },
    ],
  });
  return { reports, ledger };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error)
      ? [error.code, error.details?.['reason']].filter(Boolean).join(' ')
      : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

const quarter = { from: '2026-01-01', to: '2026-03-31' };

describe('the in-memory storage reads lines for reports', () => {
  for (const testCase of ledgerReportsConformance) {
    it(testCase.name, () => testCase.run(createInMemoryLedgerStore()));
  }
});

describe('the report use cases', () => {
  it('each say whether they run offline, and none does', () => {
    for (const useCase of Object.values(REPORT_USE_CASES)) {
      expect(useCase.offline).toBe(false);
      expect(useCase.name).toMatch(/^core\.ledger\.[a-z_]+$/);
    }
  });
});

describe('who may see reports', () => {
  /** Every report, asked by `actor` for `branchId`. */
  const everyReport = (
    made: Awaited<ReturnType<typeof trading>>,
    actor: Actor,
    branchId?: string,
    scope: BusinessScope = SHOP,
  ): (() => Promise<unknown>)[] => {
    const on = { scope, actor, branchId };
    return [
      () => made.reports.trialBalance({ ...on, ...quarter }),
      () => made.reports.profitAndLoss({ ...on, ...quarter }),
      () => made.reports.balanceSheet({ ...on, asOf: '2026-03-31' }),
      () => made.reports.generalLedger({ ...on, ...quarter }),
      () =>
        made.reports.accountStatement({
          ...on,
          ...quarter,
          accountId: ACCOUNTS.sales,
        }),
    ];
  };

  it('refuses every report to someone without the permission, whatever else they may do', async () => {
    const made = await trading();
    for (const report of everyReport(made, bookkeeper)) {
      expect(await errorOf(report)).toBe(LEDGER_ERRORS.ACCESS_DENIED);
    }
  });

  it('gives every report to the owner and to someone with the permission', async () => {
    const made = await trading();
    for (const actor of [owner, viewer]) {
      for (const report of everyReport(made, actor)) {
        expect(await errorOf(report)).toBe('nothing was thrown');
      }
    }
  });

  it('refuses everyone but the owner while the business is being set up', async () => {
    const made = await trading({ inSetup: true });
    for (const report of everyReport(made, viewer)) {
      expect(await errorOf(report)).toBe('TEST_BUSINESS_IN_SETUP');
    }
    expect(
      await errorOf(everyReport(made, owner)[0] as () => Promise<unknown>),
    ).toBe('nothing was thrown');
  });

  it('gives someone limited to branches the figures of a branch of theirs, and no others', async () => {
    const made = await trading();
    // The whole business, or a branch that is not theirs: refused.
    for (const branchId of [undefined, TEST_BRANCH_1]) {
      for (const report of everyReport(made, branchTwoViewer, branchId)) {
        expect(await errorOf(report)).toBe(LEDGER_ERRORS.ACCESS_DENIED);
      }
    }
    for (const report of everyReport(made, branchTwoViewer, TEST_BRANCH_2)) {
      expect(await errorOf(report)).toBe('nothing was thrown');
    }
  });

  it('shows one business nothing of another', async () => {
    const made = await trading();
    // The depot has no fiscal year: there is no period to report on.
    expect(
      await errorOf(() =>
        made.reports.trialBalance({ scope: DEPOT, actor: owner, ...quarter }),
      ),
    ).toBe(`${LEDGER_ERRORS.REPORT_INVALID} not_period_start`);
    const ledgerOfDepot = await made.reports.generalLedger({
      scope: DEPOT,
      actor: owner,
      ...quarter,
    });
    expect(ledgerOfDepot.accounts).toEqual([]);
  });
});

describe('what the reports show', () => {
  it('a trial balance of what was posted, for the business and for a branch', async () => {
    const made = await trading();
    const business = await made.reports.trialBalance({
      scope: SHOP,
      actor: viewer,
      ...quarter,
    });
    expect(business.rows.map((row) => [row.code, row.closing])).toEqual([
      ['101', { debit: '40.00', credit: '0.00' }],
      ['12', { debit: '100.00', credit: '0.00' }],
      ['4', { debit: '0.00', credit: '140.00' }],
    ]);
    expect(business.balanced).toBe(true);

    const branch = await made.reports.trialBalance({
      scope: SHOP,
      actor: branchTwoViewer,
      branchId: TEST_BRANCH_2,
      ...quarter,
    });
    expect(branch.rows.map((row) => row.code)).toEqual(['101', '4']);
    expect(branch.branchId).toBe(TEST_BRANCH_2);
  });

  it('a profit and loss of the periods asked, and a balance sheet that balances', async () => {
    const made = await trading();
    const on = { scope: SHOP, actor: viewer };
    const march = await made.reports.profitAndLoss({ ...on, ...quarter });
    const april = await made.reports.profitAndLoss({
      ...on,
      from: '2026-04-01',
      to: '2026-04-30',
    });
    expect([march.result, april.result]).toEqual(['140.00', '60.00']);

    const sheet = await made.reports.balanceSheet({
      ...on,
      asOf: '2026-04-30',
    });
    expect(sheet).toMatchObject({
      totalAssets: '200.00',
      resultNotClosed: '200.00',
      totalLiabilitiesAndEquity: '200.00',
      balanced: true,
    });
  });

  it('a general ledger between any two dates, with an opening from before them', async () => {
    const made = await trading();
    const report = await made.reports.generalLedger({
      scope: SHOP,
      actor: viewer,
      from: '2026-03-16',
      to: '2026-04-15',
    });
    expect(
      report.accounts.map((account) => [
        account.code,
        account.opening,
        account.entries.map((entry) => entry.postingDate),
        account.closing,
      ]),
    ).toEqual([
      ['101', '0.00', ['2026-03-20'], '40.00'],
      // 100 from before the range; 60 inside it.
      ['12', '100.00', ['2026-04-02'], '160.00'],
      ['4', '-100.00', ['2026-03-20', '2026-04-02'], '-200.00'],
    ]);
  });

  it('an account statement for one account, and for one branch of it', async () => {
    const made = await trading();
    const on = {
      scope: SHOP,
      actor: viewer,
      from: '2026-01-01',
      to: '2026-12-31',
    };
    const sales = await made.reports.accountStatement({
      ...on,
      accountId: ACCOUNTS.sales,
    });
    expect(sales.accounts).toHaveLength(1);
    expect(sales.accounts[0]).toMatchObject({
      code: '4',
      totalCredit: '200.00',
      closing: '-200.00',
    });
    const ofBranch = await made.reports.accountStatement({
      ...on,
      accountId: ACCOUNTS.sales,
      branchId: TEST_BRANCH_2,
    });
    expect(ofBranch.accounts[0]?.entries.map((entry) => entry.credit)).toEqual([
      '40.00',
    ]);
  });

  it.each([
    [
      'a trial balance not over whole periods',
      (made: Awaited<ReturnType<typeof trading>>) =>
        made.reports.trialBalance({
          scope: SHOP,
          actor: owner,
          from: '2026-01-10',
          to: '2026-03-31',
        }),
      'not_period_start',
    ],
    [
      'a balance sheet in the middle of a period',
      (made: Awaited<ReturnType<typeof trading>>) =>
        made.reports.balanceSheet({
          scope: SHOP,
          actor: owner,
          asOf: '2026-03-15',
        }),
      'not_period_end',
    ],
    [
      'a general ledger with a date that is not one',
      (made: Awaited<ReturnType<typeof trading>>) =>
        made.reports.generalLedger({
          scope: SHOP,
          actor: owner,
          from: 'March',
          to: '2026-03-31',
        }),
      'date_invalid',
    ],
    [
      'an account statement for an account that is not in the chart',
      (made: Awaited<ReturnType<typeof trading>>) =>
        made.reports.accountStatement({
          scope: SHOP,
          actor: owner,
          ...quarter,
          accountId: id(0xdead),
        }),
      'account_missing',
    ],
    [
      'an account statement for no account',
      (made: Awaited<ReturnType<typeof trading>>) =>
        made.reports.accountStatement({
          scope: SHOP,
          actor: owner,
          ...quarter,
          accountId: '',
        }),
      'account_missing',
    ],
  ])('refuses %s', async (_what, ask, reason) => {
    const made = await trading();
    expect(await errorOf(() => ask(made))).toBe(
      `${LEDGER_ERRORS.REPORT_INVALID} ${reason}`,
    );
  });
});
