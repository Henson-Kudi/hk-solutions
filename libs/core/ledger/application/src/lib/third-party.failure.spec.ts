import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
  testAccount,
  type Account,
} from '@hk/core/accounts/domain';
import {
  LEDGER_ERRORS,
  TEST_CONTACT_IDS,
  TEST_FOREIGN_CURRENCY,
  TEST_REVALUATION_CLASSES,
  collectiveKey,
  createTestFxChart,
  testIntent,
  type CollectiveAccounts,
  type JournalIntent,
} from '@hk/core/ledger/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError, localizedText } from '@hk/platform/universal';
import { createAccountLedger } from './account-ledger';
import { ledgerContactBalancesConformance } from './contact-balances-conformance';
import {
  createFakeLedgerGate,
  createInMemoryLedgerStore,
  createTestChartReader,
  createTestLedgerProfiles,
} from './in-memory';
import { createLedger } from './ledger';
import type { Actor, BusinessScope, CollectiveAccountsReader } from './ports';

/**
 * FAILURE-PATH TESTS FOR CUSTOMERS' AND SUPPLIERS' ACCOUNTS (ADR 0034).
 * They were written, reviewed and merged before the implementation, marked
 * `it.failing`. When the implementation lands, `it.failing` becomes `it`
 * and nothing else in a test changes. If a test looks wrong, stop and raise
 * it. Do not edit it to make the code pass.
 *
 * Every name, amount and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const XXA = TEST_FOREIGN_CURRENCY;
const CUSTOMER = TEST_CONTACT_IDS.customer;
const OTHER = TEST_CONTACT_IDS.otherCustomer;
/** Receivables of group companies: an account of receivables like 12. */
const GROUP = id(0x1201);
/** The sub-account Receivables gains in a takeover. */
const HEIR = id(0x121);

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const accountant: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: ['journals:view', 'journals:create', 'periods:view'],
};

const chartWithGroup = (): Account[] => [
  ...createTestFxChart(),
  testAccount({
    id: GROUP,
    code: '121',
    name: localizedText('Receivables, group', 'Clients, groupe'),
    parentId: ACCOUNTS.assets,
    subtype: 'AR',
  }),
];

/** The chart after Receivables gained its first sub-account. */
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

/** A reader that gives these collective accounts and records what it was asked. */
const fixedCollectives = (
  entries: readonly [string, 'customer' | 'supplier', string][],
): CollectiveAccountsReader & { asked: string[][] } => {
  const asked: string[][] = [];
  const map: CollectiveAccounts = new Map(
    entries.map(([contactId, kind, accountId]) => [
      collectiveKey(contactId, kind),
      accountId,
    ]),
  );
  return {
    asked,
    forContacts: async (contactIds) => {
      asked.push([...contactIds]);
      return new Map(
        [...map].filter(([key]) =>
          contactIds.some((contactId) => key.startsWith(`${contactId}:`)),
        ),
      );
    },
  };
};

const world = async (
  options: { collectives?: CollectiveAccountsReader } = {},
) => {
  const store = createInMemoryLedgerStore();
  const profiles = createTestLedgerProfiles();
  profiles.set({ revaluation: TEST_REVALUATION_CLASSES });
  const chart = createTestChartReader(chartWithGroup());
  const newId = sequentialIds(0x7);
  const ledger = createLedger({
    ...store,
    chart,
    profiles,
    gate: createFakeLedgerGate(),
    newId,
    ...(options.collectives ? { collectives: options.collectives } : {}),
  });
  const forChart = createAccountLedger({
    ledger: store.ledger,
    chart,
    profiles,
    newId,
    today: () => '2026-03-20',
  });
  await ledger.openFiscalYear({
    scope: SHOP,
    actor: owner,
    startDate: '2026-01-01',
  });
  const inShop = <T>(action: () => Promise<T>): Promise<T> =>
    store.unitOfWork.tenant(SHOP, action);
  const post = (intent: Partial<JournalIntent>) =>
    ledger.postEvent({ scope: SHOP, intent: testIntent(intent) });
  /** What an account holds, contact by contact. */
  const shares = (accountId: string, through?: string) =>
    inShop(async () =>
      (
        await store.ledger.sumBalances({
          accountId,
          byContact: true,
          ...(through === undefined ? {} : { through }),
        })
      ).map((total) => [
        total.contactId ?? null,
        total.currency,
        total.debit,
        total.credit,
      ]),
    );
  return { store, chart, ledger, forChart, inShop, post, shares };
};

/** A sale of `amount` to `contactId`. */
const saleTo = (
  n: number,
  contactId: string | undefined,
  amount: string,
): Partial<JournalIntent> => ({
  eventId: id(0xe100 + n),
  documentId: id(0xe200 + n),
  lines: [
    {
      kind: 'line.receivable',
      amount,
      ...(contactId === undefined ? {} : { contactId }),
    },
    { kind: 'line.revenue', amount },
  ],
});

describe('the in-memory storage keeps each contact’s share apart', () => {
  for (const testCase of ledgerContactBalancesConformance) {
    it(testCase.name, () => testCase.run(createInMemoryLedgerStore()));
  }
});

describe('an event with a customer’s receivable', () => {
  it('posts it to the collective account the customer has chosen', async () => {
    const collectives = fixedCollectives([[CUSTOMER, 'customer', GROUP]]);
    const made = await world({ collectives });
    expect(await made.post(saleTo(1, CUSTOMER, '100.00'))).toMatchObject({
      outcome: 'posted',
    });
    expect(await made.shares(GROUP)).toEqual([[CUSTOMER, 'XTS', '100', '0']]);
    expect(await made.shares(ACCOUNTS.receivables)).toEqual([]);
    expect(collectives.asked).toEqual([[CUSTOMER]]);
  });

  it('posts it to the role’s account when no contact has chosen another', async () => {
    const made = await world({ collectives: fixedCollectives([]) });
    await made.post(saleTo(1, CUSTOMER, '100.00'));
    expect(await made.shares(GROUP)).toEqual([]);
  });

  it('posts it to the role’s account when the ledger is given no collective accounts', async () => {
    const made = await world();
    await made.post(saleTo(1, CUSTOMER, '100.00'));
    expect(await made.shares(GROUP)).toEqual([]);
  });

  it('that names no contact is kept as a posting exception, and nothing is posted', async () => {
    const made = await world();
    expect(await made.post(saleTo(1, undefined, '100.00'))).toMatchObject({
      outcome: 'exception',
      reason: 'contact_missing',
    });
    expect(await made.inShop(() => made.store.ledger.listBalances())).toEqual(
      [],
    );
  });
});

describe('a journal entered by hand on a customers’ account', () => {
  it('is refused when its line names no contact', async () => {
    const made = await world();
    let code = 'nothing was thrown';
    try {
      await made.ledger.postManualJournal({
        scope: SHOP,
        actor: accountant,
        requestId: 'manual-1',
        journal: {
          journalType: 'GENERAL',
          postingDate: '2026-03-10',
          currency: 'XTS',
          exchangeRate: '1',
          lines: [
            {
              accountId: ACCOUNTS.receivables,
              debit: '10.00',
              credit: '0',
              amountTxn: '10',
              branchId: TEST_BRANCH_1,
            },
            {
              accountId: ACCOUNTS.sales,
              debit: '0',
              credit: '10.00',
              amountTxn: '-10',
              branchId: TEST_BRANCH_1,
            },
          ],
        },
      });
    } catch (error) {
      code = isDomainError(error) ? error.code : 'not a domain error';
    }
    expect(code).toBe(LEDGER_ERRORS.JOURNAL_INVALID);
    expect(await made.inShop(() => made.store.ledger.listBalances())).toEqual(
      [],
    );
  });
});

describe('moving a customers’ account to its sub-account', () => {
  it('moves each customer’s share under their own name', async () => {
    const made = await world();
    await made.post(saleTo(1, CUSTOMER, '100.00'));
    await made.post(saleTo(2, OTHER, '40.00'));
    made.chart.set(afterTakeover());
    await made.inShop(() =>
      made.forChart.reclassBalance({
        fromAccountId: ACCOUNTS.receivables,
        toAccountId: HEIR,
        actorUserId: owner.userId,
        idempotencyKey: `core:account:${HEIR}:takeover`,
      }),
    );
    expect(await made.shares(HEIR)).toEqual([
      [CUSTOMER, 'XTS', '100', '0'],
      [OTHER, 'XTS', '40', '0'],
    ]);
    expect(await made.shares(ACCOUNTS.receivables)).toEqual([
      [CUSTOMER, 'XTS', '100', '100'],
      [OTHER, 'XTS', '40', '40'],
    ]);
    expect(await made.ledger.verifyBalances({ scope: SHOP })).toEqual({
      matches: true,
      differences: [],
    });
  });
});

describe('revaluing what customers owe in foreign money', () => {
  it('revalues each customer’s share on its own', async () => {
    const made = await world();
    for (const [n, contactId, amount] of [
      [1, CUSTOMER, '10'],
      [2, OTHER, '5'],
    ] as const) {
      await made.post({
        ...saleTo(n, contactId, amount),
        currency: XXA,
        exchangeRate: '650',
      });
    }
    await made.ledger.revalue({
      scope: SHOP,
      actor: accountant,
      asOf: '2026-03-31',
      rates: { [XXA]: '660' },
      requestId: 'reval-march',
    });
    // 10 at 660 is 6600, booked 6500; 5 at 660 is 3300, booked 3250. At
    // the period end: the next day puts them back at cost (ADR 0118).
    expect(await made.shares(ACCOUNTS.receivables, '2026-03-31')).toEqual([
      [CUSTOMER, XXA, '6600', '0'],
      [OTHER, XXA, '3300', '0'],
    ]);
    expect(await made.ledger.verifyBalances({ scope: SHOP })).toEqual({
      matches: true,
      differences: [],
    });
  });
});
