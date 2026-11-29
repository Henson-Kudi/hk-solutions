import {
  TEST_ACCOUNT_IDS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
  testAccount,
  type Account,
} from '@hk/core/accounts/domain';
import { Decimal, localizedText } from '@hk/platform/universal';
import { findJournalIssues, type JournalDraft } from './journal';
import { planPosting, type PostingRule } from './posting';
import { planReclass } from './reclass';
import { planRevaluation } from './revaluation';
import {
  TEST_CONTACT_IDS,
  TEST_EVENT_TYPE,
  TEST_FOREIGN_CURRENCY,
  TEST_FX_IDS,
  TEST_POSTING_RULES,
  TEST_REVALUATION_CLASSES,
  createTestFxChart,
  testIntent,
  testJournalDraft,
  testPostingContext,
} from './test-ledger';
import {
  collectiveKey,
  partyKindOf,
  type CollectiveAccounts,
} from './third-party';
import type { AccountTotal } from './totals';

/**
 * Customers' and suppliers' accounts (ADR 0034).
 *
 * Every line on one names the contact it belongs to, so each contact's own
 * account always adds up to the collective account; a receivable or a
 * payable goes to the collective account the contact has chosen, or to its
 * role's; and moving or revaluing such an account keeps each contact's
 * share under their own name.
 *
 * These are failure-path tests for a money-path change: they were written,
 * reviewed and merged before the implementation.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const IDS = TEST_ACCOUNT_IDS;
const XTS = 'XTS';
const XXA = TEST_FOREIGN_CURRENCY;
const CUSTOMER = TEST_CONTACT_IDS.customer;
const OTHER = TEST_CONTACT_IDS.otherCustomer;
const SUPPLIER = TEST_CONTACT_IDS.supplier;

/** Receivables of group companies: an account of receivables like 12. */
const GROUP = id(0x1201);
const CUSTOMER_ADVANCES = id(0x1901);
const SUPPLIER_ADVANCES = id(0x1902);

/**
 * The made-up chart, with payables, both kinds of advance, and a second
 * account of receivables that holds no role.
 */
const thirdPartyChart = (): Account[] => [
  ...createTestFxChart(),
  testAccount({
    id: GROUP,
    code: '121',
    name: localizedText('Receivables, group', 'Clients, groupe'),
    parentId: IDS.assets,
    subtype: 'AR',
  }),
  testAccount({
    id: CUSTOMER_ADVANCES,
    code: '191',
    name: localizedText('Customer advances', 'Clients, avances reçues'),
    type: 'LIABILITY',
    subtype: 'CUSTOMER_ADVANCES',
    systemRole: 'customer_advances',
  }),
  testAccount({
    id: SUPPLIER_ADVANCES,
    code: '192',
    name: localizedText('Supplier advances', 'Fournisseurs, avances versées'),
    subtype: 'SUPPLIER_ADVANCES',
    systemRole: 'supplier_advances',
  }),
];

const accountOf = (accountId: string): Account => {
  const account = thirdPartyChart().find((each) => each.id === accountId);
  if (!account) throw new Error('not in the made-up chart');
  return account;
};

/** The made-up sale's journal, its receivable on `accountId`. */
const draftOn = (
  accountId: string,
  contactId: string | undefined,
): JournalDraft => {
  const base = testJournalDraft();
  const [receivable, sale] = base.lines;
  if (!receivable || !sale) throw new Error('the made-up journal changed');
  const rest = { ...receivable };
  delete rest.contactId;
  return {
    ...base,
    lines: [
      {
        ...rest,
        accountId,
        ...(contactId === undefined ? {} : { contactId }),
      },
      sale,
    ],
  };
};

const issuesOf = (draft: JournalDraft) =>
  findJournalIssues(draft, testPostingContext({ chart: thirdPartyChart() }));

const collectives = (
  entries: readonly [string, 'customer' | 'supplier', string][],
): CollectiveAccounts =>
  new Map(
    entries.map(([contactId, kind, accountId]) => [
      collectiveKey(contactId, kind),
      accountId,
    ]),
  );

/** Posts the made-up sale through the engine. */
const post = (
  overrides: {
    lines?: ReturnType<typeof testIntent>['lines'];
    collectiveAccounts?: CollectiveAccounts;
    rules?: readonly PostingRule[];
    chart?: Account[];
  } = {},
) =>
  planPosting(
    testIntent(overrides.lines ? { lines: overrides.lines } : {}),
    testPostingContext({
      chart: overrides.chart ?? thirdPartyChart(),
      ...(overrides.rules ? { rules: overrides.rules } : {}),
      ...(overrides.collectiveAccounts
        ? { collectiveAccounts: overrides.collectiveAccounts }
        : {}),
    }),
  );

const total = (
  accountId: string,
  contactId: string | undefined,
  debit: string,
  credit: string,
  overrides: Partial<AccountTotal> = {},
): AccountTotal => ({
  accountId,
  branchId: TEST_BRANCH_1,
  currency: XTS,
  ...(contactId === undefined ? {} : { contactId }),
  debit,
  credit,
  amountTxn: Decimal.from(debit).minus(credit).toString(),
  ...overrides,
});

describe('whose account an account is', () => {
  it.failing.each([
    ['receivables, which hold ar.trade', IDS.receivables, 'customer'],
    ['payables, which hold ap.trade', TEST_FX_IDS.payables, 'supplier'],
    ['customer advances', CUSTOMER_ADVANCES, 'customer'],
    ['supplier advances', SUPPLIER_ADVANCES, 'supplier'],
    ['another account of receivables, which holds no role', GROUP, 'customer'],
  ])('%s: a customer’s or a supplier’s', (_what, accountId, kind) => {
    expect(partyKindOf(thirdPartyChart(), accountOf(accountId))).toBe(kind);
  });

  it.failing('no one’s for an account of another kind', () => {
    for (const accountId of [IDS.sales, IDS.bank, TEST_FX_IDS.foreignBank]) {
      expect(partyKindOf(thirdPartyChart(), accountOf(accountId))).toBeNull();
    }
  });
});

describe('a line on a customers’ or suppliers’ account', () => {
  it.failing.each([
    ['receivables', IDS.receivables],
    ['another account of receivables', GROUP],
    ['payables', TEST_FX_IDS.payables],
    ['customer advances', CUSTOMER_ADVANCES],
    ['supplier advances', SUPPLIER_ADVANCES],
  ])('on %s is refused when it names no contact', (_what, accountId) => {
    expect(issuesOf(draftOn(accountId, undefined))).toEqual([
      { kind: 'contact_missing', line: 1 },
    ]);
  });

  it.failing('is refused when its contact is empty', () => {
    expect(issuesOf(draftOn(IDS.receivables, ''))).toEqual([
      { kind: 'contact_missing', line: 1 },
    ]);
  });

  it('is accepted when it names one', () => {
    for (const accountId of [IDS.receivables, GROUP, TEST_FX_IDS.payables]) {
      expect(issuesOf(draftOn(accountId, CUSTOMER))).toEqual([]);
    }
  });
});

describe('the posting engine, for a customer’s or a supplier’s line', () => {
  it.failing(
    'makes a receivable that names no contact a posting exception that names the line',
    () => {
      expect(
        post({
          lines: [
            { kind: 'line.receivable', amount: '100.00' },
            { kind: 'line.revenue', amount: '100.00' },
          ],
        }),
      ).toEqual({
        outcome: 'exception',
        exception: {
          eventId: testIntent().eventId,
          eventType: TEST_EVENT_TYPE,
          reason: 'contact_missing',
          line: 1,
          subject: 'line.receivable',
        },
      });
    },
  );

  it.failing(
    'keeps the contact on the line even when the rule does not copy it',
    () => {
      const rules = TEST_POSTING_RULES.map((rule) =>
        rule.lineKind === 'line.receivable'
          ? { ...rule, dimensions: [] }
          : rule,
      );
      const outcome = post({ rules });
      if (outcome.outcome !== 'journal') throw new Error(outcome.outcome);
      expect(outcome.journal.lines[0]).toMatchObject({
        accountId: IDS.receivables,
        contactId: CUSTOMER,
      });
    },
  );

  it.failing(
    'posts a receivable to the collective account its customer has chosen',
    () => {
      const outcome = post({
        collectiveAccounts: collectives([[CUSTOMER, 'customer', GROUP]]),
      });
      if (outcome.outcome !== 'journal') throw new Error(outcome.outcome);
      expect(outcome.journal.lines[0]).toMatchObject({
        accountId: GROUP,
        contactId: CUSTOMER,
        debit: '100.00',
      });
      expect(
        findJournalIssues(
          outcome.journal,
          testPostingContext({ chart: thirdPartyChart() }),
        ),
      ).toEqual([]);
    },
  );

  it('posts to the role’s account for a customer who has chosen none', () => {
    const outcome = post({
      collectiveAccounts: collectives([[OTHER, 'customer', GROUP]]),
    });
    if (outcome.outcome !== 'journal') throw new Error(outcome.outcome);
    expect(outcome.journal.lines[0]).toMatchObject({
      accountId: IDS.receivables,
      contactId: CUSTOMER,
    });
  });

  it('keeps an advance on the advances account, whatever collective account the customer has chosen', () => {
    const rules: readonly PostingRule[] = [
      ...TEST_POSTING_RULES,
      {
        eventType: TEST_EVENT_TYPE,
        lineKind: 'line.advance',
        role: 'customer_advances',
        side: 'credit',
        dimensions: ['contact'],
      },
    ];
    const outcome = post({
      rules,
      lines: [
        { kind: 'line.cash', amount: '50.00' },
        { kind: 'line.advance', amount: '50.00', contactId: CUSTOMER },
      ],
      collectiveAccounts: collectives([[CUSTOMER, 'customer', GROUP]]),
    });
    if (outcome.outcome !== 'journal') throw new Error(outcome.outcome);
    expect(outcome.journal.lines[1]).toMatchObject({
      accountId: CUSTOMER_ADVANCES,
      contactId: CUSTOMER,
    });
  });

  it('does not use a contact’s supplier account for their receivable', () => {
    const outcome = post({
      collectiveAccounts: collectives([[CUSTOMER, 'supplier', GROUP]]),
    });
    if (outcome.outcome !== 'journal') throw new Error(outcome.outcome);
    expect(outcome.journal.lines[0]?.accountId).toBe(IDS.receivables);
  });

  it.failing(
    'makes a collective account that is not in the chart a posting exception',
    () => {
      const outcome = post({
        collectiveAccounts: collectives([[CUSTOMER, 'customer', id(0x9999)]]),
      });
      expect(outcome).toMatchObject({
        outcome: 'exception',
        exception: { reason: 'account_not_found', line: 1 },
      });
    },
  );

  it.failing(
    'makes an archived collective account a posting exception, as any account would be',
    () => {
      const chart = thirdPartyChart().map((account) =>
        account.id === GROUP
          ? { ...account, status: 'ARCHIVED' as const }
          : account,
      );
      const outcome = post({
        chart,
        collectiveAccounts: collectives([[CUSTOMER, 'customer', GROUP]]),
      });
      expect(outcome).toMatchObject({
        outcome: 'exception',
        exception: { reason: 'account_archived' },
      });
    },
  );
});

describe('moving a customers’ account to another', () => {
  const move = (totals: readonly AccountTotal[]) =>
    planReclass(
      totals,
      {
        fromAccountId: IDS.receivables,
        toAccountId: GROUP,
        postingDate: '2026-03-20',
        requestId: 'takeover-1',
      },
      testPostingContext({ chart: thirdPartyChart() }),
    );

  it.failing(
    'moves each customer’s share under their own name, by branch then contact',
    () => {
      const result = move([
        total(IDS.receivables, OTHER, '30.00', '0'),
        total(IDS.receivables, CUSTOMER, '200.00', '50.00'),
        total(IDS.receivables, CUSTOMER, '10.00', '0', {
          branchId: TEST_BRANCH_2,
        }),
      ]);
      if (!result.ok) throw result.error;
      const journal = result.value[0];
      expect(
        journal?.lines.map((line) => [
          line.accountId === GROUP ? 'group' : 'receivables',
          line.branchId === TEST_BRANCH_1 ? 1 : 2,
          line.contactId === CUSTOMER ? 'customer' : 'other',
          line.debit,
          line.credit,
        ]),
      ).toEqual([
        ['receivables', 1, 'customer', '0', '150.00'],
        ['group', 1, 'customer', '150.00', '0'],
        ['receivables', 1, 'other', '0', '30.00'],
        ['group', 1, 'other', '30.00', '0'],
        ['receivables', 2, 'customer', '0', '10.00'],
        ['group', 2, 'customer', '10.00', '0'],
      ]);
      expect(
        findJournalIssues(
          journal as JournalDraft,
          testPostingContext({ chart: thirdPartyChart() }),
        ),
      ).toEqual([]);
    },
  );
});

describe('revaluing customers’ and suppliers’ accounts', () => {
  const revalue = (totals: readonly AccountTotal[]) =>
    planRevaluation(
      totals,
      {
        asOf: '2026-03-31',
        rates: { [XXA]: '660' },
        requestId: 'reval-march',
        classes: TEST_REVALUATION_CLASSES,
      },
      testPostingContext({ chart: thirdPartyChart() }),
    );

  it.failing(
    'books each contact’s difference under their own name, and the gain once',
    () => {
      const result = revalue([
        // 10 at 660 is 6600, booked 6500: 100 more.
        total(IDS.receivables, CUSTOMER, '6500.00', '0', {
          currency: XXA,
          amountTxn: '10',
        }),
        // 5 at 660 is 3300, booked 3200: 100 more.
        total(IDS.receivables, OTHER, '3200.00', '0', {
          currency: XXA,
          amountTxn: '5',
        }),
        // Owed 3 at 660 is 1980, booked 1950: 30 more owed.
        total(TEST_FX_IDS.payables, SUPPLIER, '0', '1950.00', {
          currency: XXA,
          amountTxn: '-3',
        }),
      ]);
      if (!result.ok) throw result.error;
      const journal = result.value[0];
      expect(
        journal?.lines.map((line) => [
          line.accountId,
          line.contactId ?? null,
          line.debit,
          line.credit,
        ]),
      ).toEqual([
        // By account, then branch, then contact.
        [TEST_FX_IDS.payables, SUPPLIER, '0', '30.00'],
        [IDS.receivables, CUSTOMER, '100.00', '0'],
        [IDS.receivables, OTHER, '100.00', '0'],
        [TEST_FX_IDS.gainTrade, null, '0', '200.00'],
        [TEST_FX_IDS.lossTrade, null, '30.00', '0'],
      ]);
      expect(
        findJournalIssues(
          journal as JournalDraft,
          testPostingContext({ chart: thirdPartyChart() }),
        ),
      ).toEqual([]);
    },
  );
});
