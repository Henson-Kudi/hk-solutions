import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
  type Account,
} from '@hk/core/accounts/domain';
import {
  TEST_CONTACT_IDS,
  LEDGER_ERRORS,
  TEST_FOREIGN_CURRENCY,
  TEST_FX_IDS,
  TEST_REVALUATION_CLASSES,
  createTestFxChart,
  testIntent,
  type JournalIntent,
  type Period,
} from '@hk/core/ledger/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import { createAccountLedger } from './account-ledger';
import { ledgerTotalsFailureConformance } from './closing-conformance';
import {
  createFakeLedgerGate,
  createInMemoryLedgerStore,
  createRecordingLedgerAudit,
  createTestChartReader,
  createTestLedgerProfiles,
} from './in-memory';
import { createLedger } from './ledger';
import type { Actor, BusinessScope } from './ports';

/**
 * FAILURE-PATH TESTS FOR THE LEDGER (plan row 3.6). They were written,
 * reviewed and merged before the implementation (PR 50), marked
 * `it`. When the implementation landed, `it` became `it`
 * and nothing else in a test changed. If a test looks wrong, stop and raise
 * it. Do not edit it to make the code pass.
 *
 * The ledger as the chart of accounts needs it (has postings, balance is
 * zero, move a balance), and revaluing foreign money: what is refused, and
 * what a refusal leaves behind.
 *
 * Every name, amount, rate and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };
const XXA = TEST_FOREIGN_CURRENCY;
const HEIR = id(0x121);

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const accountant: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: ['journals:view', 'journals:create', 'periods:view'],
};
const stranger: Actor = { userId: id(0xa4), isOwner: false, permissions: [] };

/** The foreign-money chart after Receivables gained its first sub-account. */
const afterTakeover = (): Account[] => {
  const chart = createTestFxChart();
  const receivables = chart.find(
    (account) => account.id === ACCOUNTS.receivables,
  ) as Account;
  return [
    ...chart.map((account) =>
      account.id === ACCOUNTS.receivables
        ? { ...account, isPostable: false, systemRole: null }
        : account,
    ),
    { ...receivables, id: HEIR, code: '121', parentId: ACCOUNTS.receivables },
  ];
};

const world = async (options: { inSetup?: boolean } = {}) => {
  const store = createInMemoryLedgerStore();
  const audit = createRecordingLedgerAudit();
  const profiles = createTestLedgerProfiles();
  profiles.set({ revaluation: TEST_REVALUATION_CLASSES });
  const chart = createTestChartReader(createTestFxChart());
  const newId = sequentialIds(0x7);
  let today = '2026-03-20';
  const ledger = createLedger({
    ...store,
    chart,
    profiles,
    audit,
    gate: createFakeLedgerGate({ inSetup: options.inSetup }),
    newId,
  });
  const forChart = createAccountLedger({
    ledger: store.ledger,
    chart,
    profiles,
    newId,
    today: () => today,
  });
  const { periods } = await ledger.openFiscalYear({
    scope: SHOP,
    actor: owner,
    startDate: '2026-01-01',
  });
  audit.events.length = 0;
  /** Runs inside the shop's unit of work, as the chart's use case would. */
  const inShop = <T>(action: () => Promise<T>): Promise<T> =>
    store.unitOfWork.tenant(SHOP, action);
  const post = (intent: Partial<JournalIntent>) =>
    ledger.postEvent({ scope: SHOP, intent: testIntent(intent) });
  return {
    store,
    audit,
    profiles,
    chart,
    ledger,
    forChart,
    periods,
    inShop,
    post,
    setToday: (date: string) => {
      today = date;
    },
  };
};

type World = Awaited<ReturnType<typeof world>>;

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

/** Everything the shop's books hold, for checking a refusal changed none of it. */
const snapshot = (made: World) =>
  made.inShop(async () => ({
    balances: await made.store.ledger.listBalances(),
    lines: await made.store.ledger.computeBalances(),
    totals: await made.store.ledger.sumBalances({}),
  }));

const totalsOf = (made: World, accountId: string, through?: string) =>
  made.inShop(async () =>
    (
      await made.store.ledger.sumBalances({
        accountId,
        ...(through === undefined ? {} : { through }),
      })
    ).map((total) => [
      total.branchId,
      total.currency,
      total.debit,
      total.credit,
      total.amountTxn,
    ]),
  );

/** The next GENERAL journal's number: a refusal must not have used one. */
const nextGeneralNumber = (made: World) =>
  made.inShop(() => made.store.ledger.nextJournalNumber('GENERAL'));

describe('the in-memory storage keeps totals apart as every storage does', () => {
  for (const testCase of ledgerTotalsFailureConformance) {
    it(testCase.name, () => testCase.run(createInMemoryLedgerStore()));
  }
});

describe('the ledger, as the chart of accounts asks it', () => {
  const reclass = (
    made: World,
    overrides: Partial<{ to: string; from: string; key: string }> = {},
  ) =>
    made.forChart.reclassBalance({
      fromAccountId: overrides.from ?? ACCOUNTS.receivables,
      toAccountId: overrides.to ?? HEIR,
      actorUserId: owner.userId,
      idempotencyKey: overrides.key ?? `core:account:${HEIR}:takeover`,
    });

  /** A shop whose receivables hold 100 for branch 1 and 40 for branch 2. */
  const owed = async () => {
    const made = await world();
    await made.post({});
    await made.post({
      eventId: id(0xe102),
      branchId: TEST_BRANCH_2,
      lines: [
        {
          kind: 'line.receivable',
          amount: '40.00',
          contactId: TEST_CONTACT_IDS.customer,
        },
        { kind: 'line.revenue', amount: '40.00' },
      ],
    });
    made.chart.set(afterTakeover());
    return made;
  };

  it('says an account has postings only once a journal line has gone to it', async () => {
    const made = await world();
    const ask = () =>
      made.inShop(async () => [
        await made.forChart.hasPostings(ACCOUNTS.receivables),
        await made.forChart.hasPostings(ACCOUNTS.stock),
      ]);
    expect(await ask()).toEqual([false, false]);
    await made.post({});
    expect(await ask()).toEqual([true, false]);
  });

  it('says an account’s balance is not zero while it holds something, in any currency', async () => {
    const made = await world();
    const isZero = (accountId: string) =>
      made.inShop(() => made.forChart.balanceIsZero(accountId));
    expect(await isZero(ACCOUNTS.receivables)).toBe(true);
    await made.post({ currency: XXA, exchangeRate: '650' });
    expect(await isZero(ACCOUNTS.receivables)).toBe(false);
    expect(await isZero(ACCOUNTS.stock)).toBe(true);
  });

  it('still says an account has postings after they were reversed, though its balance is zero again', async () => {
    // Why an account with history is archived and never deleted.
    const made = await world();
    const sale = await made.post({});
    if (sale.outcome !== 'posted') throw new Error('not posted');
    await made.ledger.reverseJournal({
      scope: SHOP,
      actor: owner,
      journalId: sale.journal.id,
      postingDate: '2026-03-31',
      requestId: 'reversal-1',
    });
    expect(
      await made.inShop(async () => [
        await made.forChart.hasPostings(ACCOUNTS.receivables),
        await made.forChart.balanceIsZero(ACCOUNTS.receivables),
      ]),
    ).toEqual([true, true]);
  });

  it('answers only inside the unit of work of the chart’s use case', async () => {
    const made = await owed();
    for (const action of [
      () => made.forChart.hasPostings(ACCOUNTS.receivables),
      () => made.forChart.balanceIsZero(ACCOUNTS.receivables),
      () => reclass(made),
    ]) {
      expect(await errorOf(action)).toBe('TRANSACTION_MISSING');
    }
    // Inside one, the same questions are answered.
    expect(
      await made.inShop(() => made.forChart.hasPostings(ACCOUNTS.receivables)),
    ).toBe(true);
  });

  it('answers for the business of that unit of work, and no other', async () => {
    const made = await owed();
    expect(
      await made.store.unitOfWork.tenant(DEPOT, async () => [
        await made.forChart.hasPostings(ACCOUNTS.receivables),
        await made.forChart.balanceIsZero(ACCOUNTS.receivables),
      ]),
    ).toEqual([false, true]);
  });

  it('moves the whole balance to the sub-account, each branch’s with its branch', async () => {
    const made = await owed();
    await made.inShop(() => reclass(made));
    expect(await totalsOf(made, ACCOUNTS.receivables)).toEqual([
      [TEST_BRANCH_1, 'XTS', '100', '100', '0'],
      [TEST_BRANCH_2, 'XTS', '40', '40', '0'],
    ]);
    expect(await totalsOf(made, HEIR)).toEqual([
      [TEST_BRANCH_1, 'XTS', '100', '0', '100'],
      [TEST_BRANCH_2, 'XTS', '40', '0', '40'],
    ]);
    expect(
      await made.inShop(() =>
        made.forChart.balanceIsZero(ACCOUNTS.receivables),
      ),
    ).toBe(true);
    expect(await made.ledger.verifyBalances({ scope: SHOP })).toEqual({
      matches: true,
      differences: [],
    });
  });

  it('dates the move today and numbers it as a journal like any other', async () => {
    const made = await owed();
    made.setToday('2026-04-07');
    await made.inShop(() => reclass(made));
    const record = await made.inShop(() =>
      made.store.ledger.findEvent(`core:account:${HEIR}:takeover:XTS`),
    );
    if (record?.status !== 'posted') throw new Error('not posted');
    expect(
      await made.inShop(() => made.store.ledger.findJournal(record.journalId)),
    ).toMatchObject({
      number: 'GENERAL-000001',
      journalType: 'GENERAL',
      postingDate: '2026-04-07',
      periodId: (made.periods[3] as Period).id,
      source: {
        product: 'core',
        documentType: 'account.reclass',
        documentId: HEIR,
      },
    });
  });

  it('asked twice with the same key, moves the balance once', async () => {
    const made = await owed();
    await made.inShop(() => reclass(made));
    const before = await snapshot(made);
    await made.inShop(() => reclass(made));
    expect(await snapshot(made)).toEqual(before);
    expect(await nextGeneralNumber(made)).toBe('GENERAL-000002');
  });

  it('posts nothing for an account that holds nothing', async () => {
    const made = await world();
    made.chart.set(afterTakeover());
    await made.inShop(() => reclass(made));
    expect(await snapshot(made)).toEqual({
      balances: [],
      lines: [],
      totals: [],
    });
    expect(await nextGeneralNumber(made)).toBe('GENERAL-000001');
  });

  it('moves each currency in a journal of its own, with its amount in that currency', async () => {
    const made = await owed();
    made.chart.set(createTestFxChart());
    await made.post({
      eventId: id(0xe103),
      currency: XXA,
      exchangeRate: '650',
    });
    made.chart.set(afterTakeover());
    await made.inShop(() => reclass(made));
    expect(await totalsOf(made, HEIR)).toEqual([
      [TEST_BRANCH_1, 'XTS', '100', '0', '100'],
      [TEST_BRANCH_1, XXA, '65000', '0', '100'],
      [TEST_BRANCH_2, 'XTS', '40', '0', '40'],
    ]);
    expect(await nextGeneralNumber(made)).toBe('GENERAL-000003');
  });

  it.each([
    ['closed', 'CLOSED', LEDGER_ERRORS.PERIOD_CLOSED],
    ['being closed', 'SOFT_CLOSED', LEDGER_ERRORS.PERIOD_SOFT_CLOSED],
  ])(
    'refuses when today’s period is %s, and moves nothing',
    async (_what, to, code) => {
      const made = await owed();
      for (const month of [1, 2, 3]) {
        await made.ledger.changePeriodStatus({
          scope: SHOP,
          actor: owner,
          periodId: (made.periods[month - 1] as Period).id,
          to: month === 3 ? to : 'CLOSED',
        });
      }
      const before = await snapshot(made);
      expect(await errorOf(() => made.inShop(() => reclass(made)))).toBe(code);
      expect(await snapshot(made)).toEqual(before);
      expect(await nextGeneralNumber(made)).toBe('GENERAL-000001');
    },
  );

  it('refuses on or before the lock date, and when today has no period', async () => {
    const made = await owed();
    const before = await snapshot(made);
    made.profiles.set({ lockDate: '2026-03-20' });
    expect(await errorOf(() => made.inShop(() => reclass(made)))).toBe(
      LEDGER_ERRORS.DATE_LOCKED,
    );
    made.profiles.set({ lockDate: null });
    // Today was 2027-01-02 until ADR 0053, which has the fiscal year that
    // follows the last one opened by the posting. A day before the books
    // began still has no period, and never gets one this way.
    made.setToday('2025-12-31');
    expect(await errorOf(() => made.inShop(() => reclass(made)))).toBe(
      LEDGER_ERRORS.PERIOD_NOT_FOUND,
    );
    expect(await snapshot(made)).toEqual(before);
  });

  // Written before the code (ADR 0053), and merged marked `it.failing`.
  it('opens the new fiscal year when today is in the one after the last', async () => {
    const made = await owed();
    made.setToday('2027-01-02');
    await made.inShop(() => reclass(made));
    const record = await made.inShop(() =>
      made.store.ledger.findEvent(`core:account:${HEIR}:takeover:XTS`),
    );
    if (record?.status !== 'posted') throw new Error('not posted');
    expect(
      await made.inShop(() => made.store.ledger.findJournal(record.journalId)),
    ).toMatchObject({ postingDate: '2027-01-02' });
    expect(
      await made.inShop(async () =>
        (await made.store.ledger.listFiscalYears())
          .map((year) => year.startDate)
          .sort(),
      ),
    ).toEqual(['2026-01-01', '2027-01-01']);
  });

  it.each([
    ['is not in the chart', id(0xdead)],
    ['is archived', ACCOUNTS.oldCosts],
    ['has sub-accounts', ACCOUNTS.expenses],
  ])('refuses when the account to move to %s', async (_what, to) => {
    const made = await owed();
    const before = await snapshot(made);
    expect(await errorOf(() => made.inShop(() => reclass(made, { to })))).toBe(
      LEDGER_ERRORS.JOURNAL_INVALID,
    );
    expect(await snapshot(made)).toEqual(before);
  });

  it('refuses to move a balance onto the account it is on', async () => {
    const made = await owed();
    expect(
      await errorOf(() =>
        made.inShop(() => reclass(made, { to: ACCOUNTS.receivables })),
      ),
    ).toBe(LEDGER_ERRORS.RECLASS_INVALID);
  });

  it('is undone with the chart’s change when that change fails after it', async () => {
    const made = await owed();
    const before = await snapshot(made);
    await expect(
      made.inShop(async () => {
        await reclass(made);
        // The chart's use case fails after the journal is posted.
        throw new Error('the chart could not be saved');
      }),
    ).rejects.toThrow('the chart could not be saved');
    expect(await snapshot(made)).toEqual(before);
    expect(await nextGeneralNumber(made)).toBe('GENERAL-000001');
  });
});

describe('revaluing foreign money', () => {
  /** 10 owed by customers and 4 in the foreign bank, both booked at 650. */
  const holding = async (options: Parameters<typeof world>[0] = {}) => {
    const made = await world(options);
    await made.post({
      currency: XXA,
      exchangeRate: '650',
      lines: [
        {
          kind: 'line.receivable',
          amount: '10',
          contactId: TEST_CONTACT_IDS.customer,
        },
        { kind: 'line.revenue', amount: '10' },
      ],
    });
    await made.ledger.postManualJournal({
      scope: SHOP,
      actor: owner,
      requestId: 'deposit-1',
      journal: {
        journalType: 'BANK',
        postingDate: '2026-03-10',
        currency: XXA,
        exchangeRate: '650',
        lines: [
          {
            accountId: TEST_FX_IDS.foreignBank,
            debit: '2600.00',
            credit: '0',
            amountTxn: '4',
            branchId: TEST_BRANCH_1,
          },
          {
            accountId: ACCOUNTS.sales,
            debit: '0',
            credit: '2600.00',
            amountTxn: '-4',
            branchId: TEST_BRANCH_1,
          },
        ],
      },
    });
    made.audit.events.length = 0;
    return made;
  };

  const revalue = (
    made: World,
    overrides: Partial<{
      actor: Actor;
      asOf: string;
      rates: unknown;
      requestId: string;
      scope: BusinessScope;
    }> = {},
  ) =>
    made.ledger.revalue({
      scope: overrides.scope ?? SHOP,
      actor: overrides.actor ?? accountant,
      asOf: overrides.asOf ?? '2026-03-31',
      rates: overrides.rates ?? { [XXA]: '660' },
      requestId: overrides.requestId ?? 'reval-march',
    });

  const nextFxNumber = (made: World) =>
    made.inShop(() => made.store.ledger.nextJournalNumber('FX'));

  /** The refusal left the books and the audit trail as they were. */
  const expectNothingRevalued = async (
    made: World,
    before: Awaited<ReturnType<typeof snapshot>>,
  ) => {
    expect(await snapshot(made)).toEqual(before);
    expect(made.audit.events).toEqual([]);
    expect(await nextFxNumber(made)).toBe('FX-000001');
  };

  it.each([
    [
      'someone with no permission',
      { actor: stranger },
      LEDGER_ERRORS.ACCESS_DENIED,
    ],
    [
      'someone who may only read the books',
      {
        actor: { ...stranger, permissions: ['journals:view', 'periods:close'] },
      },
      LEDGER_ERRORS.ACCESS_DENIED,
    ],
    [
      'someone limited to branches',
      { actor: { ...accountant, branchIds: [TEST_BRANCH_1] } },
      LEDGER_ERRORS.ACCESS_DENIED,
    ],
  ])('is refused to %s', async (_what, overrides, code) => {
    const made = await holding();
    const before = await snapshot(made);
    expect(await errorOf(() => revalue(made, overrides))).toBe(code);
    await expectNothingRevalued(made, before);
  });

  it('is refused to everyone but the owner while the business is being set up', async () => {
    const made = await world({ inSetup: true });
    expect(await errorOf(() => revalue(made))).toBe('TEST_BUSINESS_IN_SETUP');
  });

  it('is refused for a business whose pack does not say which accounts are revalued', async () => {
    const made = await holding();
    made.profiles.set({ revaluation: undefined });
    const before = await snapshot(made);
    expect(await errorOf(() => revalue(made))).toBe(
      LEDGER_ERRORS.REVALUATION_INVALID,
    );
    await expectNothingRevalued(made, before);
  });

  it.each([
    ['no request id', { requestId: ' ' }, LEDGER_ERRORS.JOURNAL_INVALID],
    [
      'a date that is not one',
      { asOf: 'month end' },
      LEDGER_ERRORS.REVALUATION_INVALID,
    ],
    [
      'a date that is not the last day of a period',
      { asOf: '2026-03-30' },
      LEDGER_ERRORS.REVALUATION_INVALID,
    ],
    [
      'no rate for a currency that is held',
      { rates: {} },
      LEDGER_ERRORS.REVALUATION_INVALID,
    ],
    [
      'a rate of zero',
      { rates: { [XXA]: '0' } },
      LEDGER_ERRORS.REVALUATION_INVALID,
    ],
    [
      'a rate given as a JavaScript number',
      { rates: { [XXA]: 660 } },
      LEDGER_ERRORS.REVALUATION_INVALID,
    ],
    [
      'a rate for the books’ own currency',
      { rates: { [XXA]: '660', XTS: '2' } },
      LEDGER_ERRORS.REVALUATION_INVALID,
    ],
    [
      'a date with no period',
      { asOf: '2027-01-31' },
      LEDGER_ERRORS.PERIOD_NOT_FOUND,
    ],
  ])(
    'is refused with %s, and nothing is posted',
    async (_what, overrides, code) => {
      const made = await holding();
      const before = await snapshot(made);
      expect(await errorOf(() => revalue(made, overrides))).toBe(code);
      await expectNothingRevalued(made, before);
    },
  );

  it('is refused in a closed period and on a locked date', async () => {
    const made = await holding();
    const before = await snapshot(made);
    made.profiles.set({ lockDate: '2026-03-31' });
    expect(await errorOf(() => revalue(made, { actor: owner }))).toBe(
      LEDGER_ERRORS.DATE_LOCKED,
    );
    made.profiles.set({ lockDate: null });
    for (const month of [1, 2, 3]) {
      await made.ledger.changePeriodStatus({
        scope: SHOP,
        actor: owner,
        periodId: (made.periods[month - 1] as Period).id,
        to: 'CLOSED',
      });
    }
    made.audit.events.length = 0;
    expect(await errorOf(() => revalue(made, { actor: owner }))).toBe(
      LEDGER_ERRORS.PERIOD_CLOSED,
    );
    await expectNothingRevalued(made, before);
  });

  it('is refused in a period being closed to someone who may not close periods', async () => {
    const made = await holding();
    for (const month of [1, 2, 3]) {
      await made.ledger.changePeriodStatus({
        scope: SHOP,
        actor: owner,
        periodId: (made.periods[month - 1] as Period).id,
        to: month === 3 ? 'SOFT_CLOSED' : 'CLOSED',
      });
    }
    made.audit.events.length = 0;
    const before = await snapshot(made);
    expect(await errorOf(() => revalue(made))).toBe(
      LEDGER_ERRORS.PERIOD_SOFT_CLOSED,
    );
    await expectNothingRevalued(made, before);
  });

  it('is refused, whole, when one of the accounts for gains and losses is missing', async () => {
    const made = await holding();
    made.chart.set(
      createTestFxChart().filter(
        (account) => account.id !== TEST_FX_IDS.gainFinancial,
      ),
    );
    const before = await snapshot(made);
    expect(await errorOf(() => revalue(made))).toBe(
      LEDGER_ERRORS.REVALUATION_INVALID,
    );
    // Not half of it: the trade gain is not posted either.
    await expectNothingRevalued(made, before);
  });

  it('brings what is held to the rate, and the books still agree with their lines', async () => {
    const made = await holding();
    const { journals, replayed } = await revalue(made);
    expect(replayed).toBe(false);
    expect(
      journals.map((journal) => [
        journal.number,
        journal.journalType,
        journal.currency,
      ]),
    ).toEqual([['FX-000001', 'FX', XXA]]);
    // 10 at 660 and 4 at 660, at the period end. (ADR 0118: what is owed
    // is reversed the next day, so the books are read at the period end.)
    const end = '2026-03-31';
    expect(await totalsOf(made, ACCOUNTS.receivables, end)).toEqual([
      [TEST_BRANCH_1, XXA, '6600', '0', '10'],
    ]);
    expect(await totalsOf(made, TEST_FX_IDS.foreignBank, end)).toEqual([
      [TEST_BRANCH_1, XXA, '2640', '0', '4'],
    ]);
    expect(await totalsOf(made, TEST_FX_IDS.gainTrade, end)).toEqual([
      [TEST_BRANCH_1, XXA, '0', '100', '0'],
    ]);
    expect(await totalsOf(made, TEST_FX_IDS.gainFinancial, end)).toEqual([
      [TEST_BRANCH_1, XXA, '0', '40', '0'],
    ]);
    expect(await made.ledger.verifyBalances({ scope: SHOP })).toEqual({
      matches: true,
      differences: [],
    });
  });

  // ⚑ ADR 0118 changed this test: the answer names reversals and what was
  // left out, and the first revaluation posts its reversal too (FX-000002).
  // Merged marked it.failing.
  it.failing(
    'asked again, posts nothing more: whether the request is the same or a new one',
    async () => {
      const made = await holding();
      await revalue(made);
      const before = await snapshot(made);
      // The same request: there is no difference left to post.
      expect(await revalue(made)).toEqual({
        journals: [],
        reversals: [],
        notRevalued: [],
        replayed: false,
      });
      // A new request at the same rate: the same.
      expect(await revalue(made, { requestId: 'reval-march-again' })).toEqual({
        journals: [],
        reversals: [],
        notRevalued: [],
        replayed: false,
      });
      expect(await snapshot(made)).toEqual(before);
      expect(await nextFxNumber(made)).toBe('FX-000003');
    },
  );

  it('never posts a second journal for one request and one currency, even at another rate', async () => {
    const made = await holding();
    const first = await revalue(made);
    const before = await snapshot(made);
    // The same request id, with a rate that would leave a difference.
    const again = await revalue(made, { rates: { [XXA]: '670' } });
    expect(again).toEqual({
      journals: first.journals,
      reversals: first.reversals,
      notRevalued: [],
      replayed: true,
    });
    expect(await snapshot(made)).toEqual(before);
  });

  it('counts only what was held through the day asked', async () => {
    const made = await holding();
    // More foreign money arrives in April: not part of March's revaluation.
    await made.post({
      eventId: id(0xe109),
      documentDate: '2026-04-10',
      currency: XXA,
      exchangeRate: '700',
      lines: [
        {
          kind: 'line.receivable',
          amount: '1000',
          contactId: TEST_CONTACT_IDS.customer,
        },
        { kind: 'line.revenue', amount: '1000' },
      ],
    });
    const { journals } = await revalue(made);
    expect(
      journals[0]?.lines.map((line) => [
        line.accountId,
        line.debit,
        line.credit,
      ]),
    ).toEqual([
      [ACCOUNTS.receivables, '100', '0'],
      [TEST_FX_IDS.foreignBank, '40', '0'],
      [TEST_FX_IDS.gainFinancial, '0', '40'],
      [TEST_FX_IDS.gainTrade, '0', '100'],
    ]);
  });

  it('leaves nothing behind when it cannot be recorded', async () => {
    const made = await holding();
    const before = await snapshot(made);
    made.audit.record = async () => {
      throw new Error('the audit log is down');
    };
    await expect(revalue(made)).rejects.toThrow('the audit log is down');
    expect(await snapshot(made)).toEqual(before);
    expect(await nextFxNumber(made)).toBe('FX-000001');
  });

  // ⚑ ADR 0118 changed this test: the reversal of what is owed is recorded
  // too. Merged marked it.failing.
  it.failing(
    'records who revalued and what, never an amount or a rate',
    async () => {
      const made = await holding();
      const { journals, reversals } = await revalue(made, {
        rates: { [XXA]: '661.37' },
      });
      expect(made.audit.events).toEqual([
        {
          scope: SHOP,
          actorUserId: accountant.userId,
          action: 'create',
          entityType: 'core.journal',
          entityId: journals[0]?.id,
          details: {
            number: 'FX-000001',
            journalType: 'FX',
            postingDate: '2026-03-31',
            currency: XXA,
            lines: 4,
            revaluation: true,
          },
        },
        {
          scope: SHOP,
          actorUserId: accountant.userId,
          action: 'create',
          entityType: 'core.journal',
          entityId: reversals[0]?.id,
          details: {
            number: 'FX-000002',
            journalType: 'FX',
            postingDate: '2026-04-01',
            currency: XXA,
            // The receivable and its gain; the bank's is realised.
            lines: 2,
            revaluation: true,
            reversal: true,
          },
        },
      ]);
      expect(JSON.stringify(made.audit.events)).not.toContain('661');
    },
  );

  it('revalues one business’s money, never another’s', async () => {
    const made = await holding();
    const before = await snapshot(made);
    // The depot has no fiscal year and holds nothing.
    expect(
      await errorOf(() => revalue(made, { scope: DEPOT, actor: owner })),
    ).toBe(LEDGER_ERRORS.PERIOD_NOT_FOUND);
    expect(await snapshot(made)).toEqual(before);
  });
});
