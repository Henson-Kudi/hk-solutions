import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
  testChartWith,
} from '@hk/core/accounts/domain';
import {
  LEDGER_ERRORS,
  TEST_LEDGER_IDS,
  createTestLedgerChart,
  testIntent,
  testJournalDraft,
  type JournalIntent,
  type Period,
} from '@hk/core/ledger/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import { ledgerRepositoryFailureConformance } from './conformance';
import {
  createFakeLedgerGate,
  createInMemoryLedgerStore,
  createRecordingLedgerAudit,
  createTestChartReader,
  createTestLedgerProfiles,
} from './in-memory';
import {
  createLedger,
  type LedgerService,
  type ManualJournalInput,
} from './ledger';
import type { AccountBalance, Actor, BusinessScope } from './ports';

/**
 * FAILURE-PATH TESTS FOR THE LEDGER (plan row 3.6). They are written and
 * reviewed before the implementation. Each is marked `it.failing`: Jest
 * reports it as passing only while its body fails, and fails the run if it
 * ever passes by accident. When the implementation lands, `it.failing`
 * becomes `it` and nothing else in a test changes. If a test looks wrong,
 * stop and raise it. Do not edit it to make the code pass.
 *
 * What the ledger's use cases refuse, and what a refusal leaves behind:
 * nothing. The rules themselves are tested in core/ledger/domain; these
 * tests are about who may ask, where the facts come from, that an event is
 * posted once, and that a journal, its number and its balances are stored
 * together or not at all.
 *
 * Every name, amount and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const accountant: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: [
    'journals:view',
    'journals:create',
    'journals:reverse',
    'periods:view',
    'periods:soft_close',
  ],
};
/** May enter journals, and nothing about periods. */
const bookkeeper: Actor = {
  userId: id(0xa3),
  isOwner: false,
  permissions: ['journals:view', 'journals:create'],
};
const stranger: Actor = { userId: id(0xa4), isOwner: false, permissions: [] };
const branchTwoBookkeeper: Actor = {
  ...accountant,
  branchIds: [TEST_BRANCH_2],
};

const world = (options: { inSetup?: boolean; openYear?: boolean } = {}) => {
  const store = createInMemoryLedgerStore();
  const audit = createRecordingLedgerAudit();
  const profiles = createTestLedgerProfiles();
  const chart = createTestChartReader();
  const ledger = createLedger({
    ...store,
    chart,
    profiles,
    audit,
    gate: createFakeLedgerGate({ inSetup: options.inSetup }),
    newId: sequentialIds(0x7),
  });
  const read = <T>(
    action: (repository: typeof store.ledger) => Promise<T>,
    scope: BusinessScope = SHOP,
  ): Promise<T> => store.unitOfWork.tenant(scope, () => action(store.ledger));
  return { store, audit, profiles, chart, ledger, read };
};

type World = ReturnType<typeof world>;

/** A world whose shop has 2026 open. */
const opened = async (
  options: Parameters<typeof world>[0] = {},
): Promise<World & { periods: Period[] }> => {
  const made = world(options);
  const { periods } = await made.ledger.openFiscalYear({
    scope: SHOP,
    actor: owner,
    startDate: '2026-01-01',
  });
  made.audit.events.length = 0;
  return { ...made, periods };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

/** What the books hold: for checking that a refusal changed none of it. */
const snapshot = async (made: World) =>
  made.read(async (repository) => ({
    balances: await repository.listBalances(),
    lines: await repository.computeBalances(),
    exceptions: await repository.listOpenExceptions(),
    periods: await repository.listPeriods(),
    // The number the next journal would get: a refusal must not use one.
    events: [
      await repository.findEvent(testIntent().eventId),
      await repository.findEvent('request-1'),
    ],
  }));

/** Nothing was stored, and the next sales journal is still number one. */
const expectNothingPosted = async (made: World): Promise<void> => {
  const books = await snapshot(made);
  expect(books.balances).toEqual([]);
  expect(books.lines).toEqual([]);
  expect(made.audit.events).toEqual([]);
  const next = await made.ledger.postEvent({
    scope: SHOP,
    intent: testIntent({ eventId: id(0xfeed) }),
  });
  expect(next).toMatchObject({
    outcome: 'posted',
    journal: { number: 'SALES-000001' },
  });
};

/** The made-up sale, as an accountant would enter it by hand. */
const manual = (
  overrides: Partial<ManualJournalInput> = {},
): ManualJournalInput => {
  const draft = testJournalDraft();
  return {
    journalType: 'GENERAL',
    postingDate: draft.postingDate,
    currency: draft.currency,
    exchangeRate: draft.exchangeRate,
    lines: draft.lines,
    ...overrides,
  };
};

const postManual = (
  made: World,
  journal: ManualJournalInput = manual(),
  actor: Actor = accountant,
  requestId = 'request-1',
) => made.ledger.postManualJournal({ scope: SHOP, actor, requestId, journal });

const postEvent = (made: World, intent: Partial<JournalIntent> = {}) =>
  made.ledger.postEvent({ scope: SHOP, intent: testIntent(intent) });

/** Every use case a person runs, asked by `actor`. */
const everyUseCase = (
  ledger: LedgerService,
  actor: Actor,
  ids: { journalId: string; exceptionId: string; periodId: string },
): [string, () => Promise<unknown>][] => [
  [
    'postManualJournal',
    () =>
      ledger.postManualJournal({
        scope: SHOP,
        actor,
        requestId: 'request-9',
        journal: manual(),
      }),
  ],
  [
    'reverseJournal',
    () =>
      ledger.reverseJournal({
        scope: SHOP,
        actor,
        journalId: ids.journalId,
        postingDate: '2026-03-31',
        requestId: 'reversal-9',
      }),
  ],
  [
    'retryException',
    () =>
      ledger.retryException({
        scope: SHOP,
        actor,
        exceptionId: ids.exceptionId,
      }),
  ],
  [
    'openFiscalYear',
    () =>
      ledger.openFiscalYear({ scope: SHOP, actor, startDate: '2027-01-01' }),
  ],
  [
    'changePeriodStatus',
    () =>
      ledger.changePeriodStatus({
        scope: SHOP,
        actor,
        periodId: ids.periodId,
        to: 'SOFT_CLOSED',
      }),
  ],
  [
    'getJournal',
    () => ledger.getJournal({ scope: SHOP, actor, journalId: ids.journalId }),
  ],
  ['listPeriods', () => ledger.listPeriods({ scope: SHOP, actor })],
  [
    'listOpenExceptions',
    () => ledger.listOpenExceptions({ scope: SHOP, actor }),
  ],
  ['listBalances', () => ledger.listBalances({ scope: SHOP, actor })],
];

const USE_CASES = [
  'postManualJournal',
  'reverseJournal',
  'retryException',
  'openFiscalYear',
  'changePeriodStatus',
  'getJournal',
  'listPeriods',
  'listOpenExceptions',
  'listBalances',
];

/** A shop with one posted sale and one event that ended in an exception. */
const busy = async (options: Parameters<typeof world>[0] = {}) => {
  const made = await opened(options);
  const sale = await postEvent(made);
  const failed = await postEvent(made, {
    eventId: id(0xe102),
    lines: [
      { kind: 'line.receivable', amount: '50.00' },
      { kind: 'line.tax', amount: '50.00' },
    ],
  });
  if (sale.outcome !== 'posted' || failed.outcome !== 'exception') {
    throw new Error('the scene could not be set');
  }
  made.audit.events.length = 0;
  return {
    ...made,
    journalId: sale.journal.id,
    exceptionId: failed.exceptionId,
    ids: {
      journalId: sale.journal.id,
      exceptionId: failed.exceptionId,
      periodId: (made.periods[5] as Period).id,
    },
  };
};

describe('the in-memory storage refuses what every storage refuses', () => {
  for (const testCase of ledgerRepositoryFailureConformance) {
    it.failing(testCase.name, () => testCase.run(createInMemoryLedgerStore()));
  }
});

describe('who may touch the books', () => {
  it.failing.each(USE_CASES)(
    '%s is refused to someone with no permission',
    async (name) => {
      const made = await busy();
      const before = await snapshot(made);
      const action = everyUseCase(made.ledger, stranger, made.ids).find(
        ([which]) => which === name,
      )?.[1] as () => Promise<unknown>;
      expect(await errorOf(action)).toBe(LEDGER_ERRORS.ACCESS_DENIED);
      expect(await snapshot(made)).toEqual(before);
      expect(made.audit.events).toEqual([]);
    },
  );

  it.failing.each([
    [
      'journals:view',
      [
        'postManualJournal',
        'reverseJournal',
        'retryException',
        'openFiscalYear',
        'changePeriodStatus',
        'listPeriods',
      ],
    ],
    [
      'journals:create',
      [
        'reverseJournal',
        'openFiscalYear',
        'changePeriodStatus',
        'getJournal',
        'listBalances',
      ],
    ],
    [
      'journals:reverse',
      [
        'postManualJournal',
        'retryException',
        'openFiscalYear',
        'changePeriodStatus',
        'getJournal',
      ],
    ],
    [
      'periods:view',
      [
        'postManualJournal',
        'reverseJournal',
        'openFiscalYear',
        'changePeriodStatus',
        'getJournal',
      ],
    ],
    [
      'periods:soft_close',
      [
        'postManualJournal',
        'reverseJournal',
        'openFiscalYear',
        'getJournal',
        'listPeriods',
      ],
    ],
    [
      'periods:close',
      [
        'postManualJournal',
        'reverseJournal',
        'retryException',
        'getJournal',
        'listPeriods',
      ],
    ],
  ] as const)(
    'the permission %s does not stretch to the others',
    async (permission, refused) => {
      const actor: Actor = { ...stranger, permissions: [permission] };
      for (const name of refused) {
        const made = await busy();
        const action = everyUseCase(made.ledger, actor, made.ids).find(
          ([which]) => which === name,
        )?.[1] as () => Promise<unknown>;
        expect([name, await errorOf(action)]).toEqual([
          name,
          LEDGER_ERRORS.ACCESS_DENIED,
        ]);
      }
    },
  );

  it.failing.each(USE_CASES)(
    '%s is refused to everyone but the owner while the business is being set up',
    async (name) => {
      const made = await busy({ inSetup: true });
      const action = everyUseCase(made.ledger, accountant, made.ids).find(
        ([which]) => which === name,
      )?.[1] as () => Promise<unknown>;
      expect(await errorOf(action)).toBe('TEST_BUSINESS_IN_SETUP');
    },
  );

  it.failing(
    'closing a period, easing one and reopening one each take their own permission',
    async () => {
      const may = (...permissions: string[]): Actor => ({
        ...stranger,
        permissions,
      });
      const change = (
        made: World & { periods: Period[] },
        actor: Actor,
        month: number,
        to: string,
      ) =>
        errorOf(() =>
          made.ledger.changePeriodStatus({
            scope: SHOP,
            actor,
            periodId: (made.periods[month - 1] as Period).id,
            to,
          }),
        );
      const made = await opened();
      // Being closed: periods:soft_close. Closed: periods:close.
      expect(
        await change(
          made,
          may('periods:close', 'periods:reopen'),
          1,
          'SOFT_CLOSED',
        ),
      ).toBe(LEDGER_ERRORS.ACCESS_DENIED);
      expect(
        await change(
          made,
          may('periods:soft_close', 'periods:reopen'),
          1,
          'CLOSED',
        ),
      ).toBe(LEDGER_ERRORS.ACCESS_DENIED);
      expect(await change(made, may('periods:close'), 1, 'CLOSED')).toBe(
        'nothing was thrown',
      );
      // Reopening a closed period: periods:reopen, and nothing less.
      for (const to of ['OPEN', 'SOFT_CLOSED']) {
        expect(
          await change(made, may('periods:close', 'periods:soft_close'), 1, to),
        ).toBe(LEDGER_ERRORS.ACCESS_DENIED);
      }
      expect(await change(made, may('periods:reopen'), 1, 'OPEN')).toBe(
        'nothing was thrown',
      );
    },
  );

  it.failing(
    'one business’s books cannot be reached through another business',
    async () => {
      const made = await busy();
      const before = await snapshot(made);
      expect(
        await errorOf(() =>
          made.ledger.getJournal({
            scope: DEPOT,
            actor: owner,
            journalId: made.journalId,
          }),
        ),
      ).toBe(LEDGER_ERRORS.JOURNAL_NOT_FOUND);
      expect(
        await errorOf(() =>
          made.ledger.reverseJournal({
            scope: DEPOT,
            actor: owner,
            journalId: made.journalId,
            postingDate: '2026-03-31',
            requestId: 'reversal-1',
          }),
        ),
      ).toBe(LEDGER_ERRORS.JOURNAL_NOT_FOUND);
      expect(
        await errorOf(() =>
          made.ledger.retryException({
            scope: DEPOT,
            actor: owner,
            exceptionId: made.exceptionId,
          }),
        ),
      ).toBe(LEDGER_ERRORS.EXCEPTION_NOT_FOUND);
      expect(
        await errorOf(() =>
          made.ledger.changePeriodStatus({
            scope: DEPOT,
            actor: owner,
            periodId: made.ids.periodId,
            to: 'SOFT_CLOSED',
          }),
        ),
      ).toBe(LEDGER_ERRORS.PERIOD_NOT_FOUND);
      expect(
        await made.ledger.listPeriods({ scope: DEPOT, actor: owner }),
      ).toEqual([]);
      expect(
        await made.ledger.listBalances({ scope: DEPOT, actor: owner }),
      ).toEqual([]);
      // The depot has no fiscal year: the same event there is an exception of its own.
      expect(
        await made.ledger.postEvent({ scope: DEPOT, intent: testIntent() }),
      ).toMatchObject({ outcome: 'exception', reason: 'period_missing' });
      expect(await snapshot(made)).toEqual(before);
    },
  );
});

describe('someone limited to branches', () => {
  it.failing(
    'cannot enter a journal with a line of a branch that is not theirs',
    async () => {
      const made = await opened();
      // The made-up journal's lines are branch 1's.
      expect(
        await errorOf(() => postManual(made, manual(), branchTwoBookkeeper)),
      ).toBe(LEDGER_ERRORS.ACCESS_DENIED);
      const mixed = manual();
      mixed.lines = [
        { ...mixed.lines[0], branchId: TEST_BRANCH_2 },
        mixed.lines[1],
      ] as ManualJournalInput['lines'];
      expect(
        await errorOf(() => postManual(made, mixed, branchTwoBookkeeper)),
      ).toBe(LEDGER_ERRORS.ACCESS_DENIED);
      await expectNothingPosted(made);
    },
  );

  it.failing(
    'cannot reverse, or be shown, a journal that touches another branch',
    async () => {
      const made = await busy();
      expect(
        await errorOf(() =>
          made.ledger.reverseJournal({
            scope: SHOP,
            actor: branchTwoBookkeeper,
            journalId: made.journalId,
            postingDate: '2026-03-31',
            requestId: 'reversal-1',
          }),
        ),
      ).toBe(LEDGER_ERRORS.ACCESS_DENIED);
      // Not even that it exists.
      expect(
        await errorOf(() =>
          made.ledger.getJournal({
            scope: SHOP,
            actor: branchTwoBookkeeper,
            journalId: made.journalId,
          }),
        ),
      ).toBe(LEDGER_ERRORS.JOURNAL_NOT_FOUND);
      expect(
        await made.read((repository) =>
          repository.findReversalOf(made.journalId),
        ),
      ).toBeNull();
    },
  );

  it.failing(
    'is not given the whole business’s balances or its posting exceptions',
    async () => {
      const made = await busy();
      for (const action of [
        () =>
          made.ledger.listBalances({ scope: SHOP, actor: branchTwoBookkeeper }),
        () =>
          made.ledger.listOpenExceptions({
            scope: SHOP,
            actor: branchTwoBookkeeper,
          }),
      ]) {
        expect(await errorOf(action)).toBe(LEDGER_ERRORS.ACCESS_DENIED);
      }
    },
  );
});

describe('an event', () => {
  it.failing(
    'is posted once: the second delivery gives the first one’s journal and changes nothing',
    async () => {
      const made = await opened();
      const first = await postEvent(made);
      if (first.outcome !== 'posted') throw new Error('not posted');
      const before = await snapshot(made);

      for (let delivery = 0; delivery < 3; delivery += 1) {
        expect(await postEvent(made)).toEqual({
          outcome: 'duplicate',
          journalId: first.journal.id,
        });
      }
      expect(await snapshot(made)).toEqual(before);
      // No number was used by the deliveries that posted nothing.
      expect(await postEvent(made, { eventId: id(0xe102) })).toMatchObject({
        outcome: 'posted',
        journal: { number: 'SALES-000002' },
      });
    },
  );

  it.failing(
    'delivered again with other contents is still not posted again',
    async () => {
      // The event id is what counts: an event is a fact, and facts do not change.
      const made = await opened();
      const first = await postEvent(made);
      if (first.outcome !== 'posted') throw new Error('not posted');
      expect(
        await postEvent(made, {
          lines: [
            { kind: 'line.receivable', amount: '999.00' },
            { kind: 'line.revenue', amount: '999.00' },
          ],
        }),
      ).toEqual({ outcome: 'duplicate', journalId: first.journal.id });
      const balances = (
        await made.read((repository) => repository.listBalances())
      ).map((balance) => [balance.accountId, balance.debit, balance.credit]);
      expect(balances).toHaveLength(2);
      expect(balances).toEqual(
        expect.arrayContaining([
          [ACCOUNTS.receivables, '100', '0'],
          [ACCOUNTS.sales, '0', '100'],
        ]),
      );
    },
  );

  it.failing(
    'with no id is refused outright: there is nothing to keep it under',
    async () => {
      const made = await opened();
      for (const eventId of ['', '  ', undefined as unknown as string]) {
        expect(await errorOf(() => postEvent(made, { eventId }))).toBe(
          LEDGER_ERRORS.JOURNAL_INVALID,
        );
      }
      expect(
        await made.read((repository) => repository.listOpenExceptions()),
      ).toEqual([]);
      await expectNothingPosted(made);
    },
  );

  it.failing.each([
    [
      'an unbalanced journal',
      {
        lines: [
          { kind: 'line.receivable', amount: '100.00' },
          { kind: 'line.revenue', amount: '90.00' },
        ],
      },
      'unbalanced',
    ],
    [
      'a kind of line no rule covers',
      {
        lines: [
          { kind: 'line.receivable', amount: '100.00' },
          { kind: 'line.unknown', amount: '100.00' },
        ],
      },
      'rule_missing',
    ],
    [
      'a role no account holds',
      {
        lines: [
          { kind: 'line.receivable', amount: '100.00' },
          { kind: 'line.tax', amount: '100.00' },
        ],
      },
      'role_unheld',
    ],
    ['a date with no period', { documentDate: '2027-03-15' }, 'period_missing'],
    [
      'a malformed amount',
      {
        lines: [
          { kind: 'line.receivable', amount: '-1' },
          { kind: 'line.revenue', amount: '-1' },
        ],
      },
      'amount_invalid',
    ],
  ] as const)(
    'that asks for %s is kept as a posting exception, and nothing is posted',
    async (_what, intent, reason) => {
      const made = await opened();
      const result = await postEvent(made, intent as Partial<JournalIntent>);
      expect(result).toMatchObject({ outcome: 'exception', reason });
      if (result.outcome !== 'exception') return;

      const [exception] = await made.read((repository) =>
        repository.listOpenExceptions(),
      );
      expect(exception).toMatchObject({
        id: result.exceptionId,
        eventId: testIntent().eventId,
        eventType: testIntent().eventType,
        reason,
        status: 'OPEN',
        journalId: null,
        attempts: 1,
        // What it asked for is kept, so it can be tried again.
        intent: testIntent(intent as Partial<JournalIntent>),
      });
      await expectNothingPosted(made);
    },
  );

  it.failing(
    'for a non-leaf account is an exception: the chart is read where it is kept, not from the event',
    async () => {
      const made = await opened();
      made.chart.set(testChartWith(ACCOUNTS.sales, { isPostable: false }));
      expect(await postEvent(made)).toMatchObject({
        outcome: 'exception',
        reason: 'account_not_postable',
      });
      await made.chart.set(createTestLedgerChart());
      await expectNothingPosted(made);
    },
  );

  it.failing(
    'of a branch that may not use the account is an exception',
    async () => {
      const made = await opened();
      made.chart.set([
        ...testChartWith(ACCOUNTS.sales, {
          branchPolicy: 'BRANCH_RESTRICTED',
          allowedBranchIds: [TEST_BRANCH_1],
        }),
        ...createTestLedgerChart().filter(
          (account) => account.id === TEST_LEDGER_IDS.rounding,
        ),
      ]);
      expect(await postEvent(made, { branchId: TEST_BRANCH_2 })).toMatchObject({
        outcome: 'exception',
        reason: 'branch_not_allowed',
      });
      expect(await postEvent(made, { eventId: id(0xe102) })).toMatchObject({
        outcome: 'posted',
      });
    },
  );

  it.failing.each([
    ['closed', 'CLOSED', 'period_closed'],
    ['being closed', 'SOFT_CLOSED', 'period_soft_closed'],
  ])(
    'dated in a period that is %s is an exception: an event is never an accountant',
    async (_what, to, reason) => {
      const made = await opened();
      for (const month of [1, 2, 3]) {
        await made.ledger.changePeriodStatus({
          scope: SHOP,
          actor: owner,
          periodId: (made.periods[month - 1] as Period).id,
          to: month === 3 ? to : 'CLOSED',
        });
      }
      expect(await postEvent(made)).toMatchObject({
        outcome: 'exception',
        reason,
      });
      expect(
        await made.read((repository) => repository.listBalances()),
      ).toEqual([]);
    },
  );

  it.failing(
    'on or before the business’s lock date is an exception, though its period is open',
    async () => {
      const made = await opened();
      made.profiles.set({ lockDate: '2026-03-15' });
      expect(await postEvent(made)).toMatchObject({
        outcome: 'exception',
        reason: 'date_locked',
      });
    },
  );

  it.failing(
    'is moved out of a closed period only when the business’s settings say so',
    async () => {
      const made = await opened();
      made.profiles.set({
        lockDate: '2026-03-31',
        redirectClosedPeriods: true,
      });
      const moved = await postEvent(made);
      expect(moved).toMatchObject({
        outcome: 'posted',
        redirectedFrom: '2026-03-15',
        journal: { postingDate: '2026-04-01', documentDate: '2026-03-15' },
      });
      // Its balances are April's.
      expect(
        new Set(
          (await made.read((repository) => repository.listBalances())).map(
            (balance) => balance.periodId,
          ),
        ),
      ).toEqual(new Set([(made.periods[3] as Period).id]));
    },
  );

  it.failing(
    'that needs rounding gives a journal whose balances still agree to the smallest unit',
    async () => {
      const made = await opened();
      const result = await postEvent(made, {
        lines: [
          { kind: 'line.receivable', amount: '100.00' },
          { kind: 'line.revenue', amount: '99.99' },
        ],
      });
      expect(result).toMatchObject({ outcome: 'posted' });
      const balances = await made.read((repository) =>
        repository.listBalances(),
      );
      expect(
        balances.map((balance) => [
          balance.accountId,
          balance.debit,
          balance.credit,
        ]),
      ).toEqual(
        expect.arrayContaining([
          [ACCOUNTS.receivables, '100', '0'],
          [ACCOUNTS.sales, '0', '99.99'],
          [TEST_LEDGER_IDS.rounding, '0', '0.01'],
        ]),
      );
      expect((await made.ledger.verifyBalances({ scope: SHOP })).matches).toBe(
        true,
      );
    },
  );

  it.failing(
    'delivered again while its exception is open is not retried by the delivery',
    async () => {
      const made = await busy();
      // The cause is fixed: an account now holds the role.
      made.chart.set(
        testChartWith(ACCOUNTS.stock, { systemRole: 'vat.output' }).concat(
          createTestLedgerChart().filter(
            (account) => account.id === TEST_LEDGER_IDS.rounding,
          ),
        ),
      );
      const before = await snapshot(made);
      expect(
        await postEvent(made, {
          eventId: id(0xe102),
          lines: [
            { kind: 'line.receivable', amount: '50.00' },
            { kind: 'line.tax', amount: '50.00' },
          ],
        }),
      ).toEqual({
        outcome: 'exception',
        exceptionId: made.exceptionId,
        reason: 'role_unheld',
      });
      // An accountant retries it; a redelivery does not.
      expect(await snapshot(made)).toEqual(before);
    },
  );
});

describe('retrying a posting exception', () => {
  const fix = (made: World) =>
    made.chart.set(
      testChartWith(ACCOUNTS.stock, { systemRole: 'vat.output' }).concat(
        createTestLedgerChart().filter(
          (account) => account.id === TEST_LEDGER_IDS.rounding,
        ),
      ),
    );

  const retry = (
    made: World & { exceptionId: string },
    actor: Actor = accountant,
  ) =>
    made.ledger.retryException({
      scope: SHOP,
      actor,
      exceptionId: made.exceptionId,
    });

  it.failing('is refused for an exception that does not exist', async () => {
    const made = await busy();
    expect(
      await errorOf(() =>
        made.ledger.retryException({
          scope: SHOP,
          actor: accountant,
          exceptionId: id(0xdead),
        }),
      ),
    ).toBe(LEDGER_ERRORS.EXCEPTION_NOT_FOUND);
  });

  it.failing(
    'leaves it open, counts the attempt and posts nothing while the cause remains',
    async () => {
      const made = await busy();
      const balances = await made.read((repository) =>
        repository.listBalances(),
      );
      expect(await retry(made)).toEqual({
        outcome: 'exception',
        exceptionId: made.exceptionId,
        reason: 'role_unheld',
      });
      expect(
        await made.read((repository) =>
          repository.findException(made.exceptionId),
        ),
      ).toMatchObject({ status: 'OPEN', attempts: 2, journalId: null });
      expect(
        await made.read((repository) => repository.listBalances()),
      ).toEqual(balances);
    },
  );

  it.failing('records the new reason when the cause has changed', async () => {
    const made = await busy();
    fix(made);
    made.profiles.set({ lockDate: '2026-12-31' });
    expect(await retry(made)).toMatchObject({
      outcome: 'exception',
      reason: 'date_locked',
    });
    expect(
      await made.read((repository) =>
        repository.findException(made.exceptionId),
      ),
    ).toMatchObject({
      reason: 'date_locked',
      line: null,
      subject: null,
      attempts: 2,
    });
  });

  it.failing(
    'posts once the cause is fixed, and is then refused: the event is posted',
    async () => {
      const made = await busy();
      fix(made);
      const result = await retry(made);
      expect(result).toMatchObject({
        outcome: 'posted',
        journal: { number: 'SALES-000002' },
      });
      if (result.outcome !== 'posted') return;
      expect(
        await made.read((repository) =>
          repository.findException(made.exceptionId),
        ),
      ).toMatchObject({
        status: 'RESOLVED',
        journalId: result.journal.id,
        attempts: 2,
      });
      expect(
        await made.read((repository) => repository.listOpenExceptions()),
      ).toEqual([]);

      const before = await snapshot(made);
      expect(await errorOf(() => retry(made))).toBe(
        LEDGER_ERRORS.EXCEPTION_RESOLVED,
      );
      // And the event, delivered again, is a duplicate of that journal.
      expect(await postEvent(made, { eventId: id(0xe102) })).toEqual({
        outcome: 'duplicate',
        journalId: result.journal.id,
      });
      expect(await snapshot(made)).toEqual(before);
    },
  );

  it.failing('never records an amount in the audit trail', async () => {
    const made = await busy();
    await retry(made);
    expect(made.audit.events).toEqual([
      {
        scope: SHOP,
        actorUserId: accountant.userId,
        action: 'update',
        entityType: 'core.posting_exception',
        entityId: made.exceptionId,
        details: { outcome: 'exception', reason: 'role_unheld' },
      },
    ]);
  });
});

describe('a journal entered by hand', () => {
  const closing = async (made: World & { periods: Period[] }, to: string) => {
    for (const month of [1, 2, 3]) {
      await made.ledger.changePeriodStatus({
        scope: SHOP,
        actor: owner,
        periodId: (made.periods[month - 1] as Period).id,
        to: month === 3 ? to : 'CLOSED',
      });
    }
    made.audit.events.length = 0;
  };

  const withLine = (index: number, patch: Record<string, unknown>) => {
    const journal = manual();
    journal.lines = journal.lines.map((line, at) =>
      at === index ? { ...line, ...patch } : line,
    );
    return journal;
  };

  it.failing.each([
    [
      'unbalanced',
      () => withLine(1, { credit: '99.99' }),
      LEDGER_ERRORS.JOURNAL_INVALID,
    ],
    [
      'with a line on an account that has sub-accounts',
      () => withLine(1, { accountId: ACCOUNTS.expenses }),
      LEDGER_ERRORS.JOURNAL_INVALID,
    ],
    [
      'with a line of a branch that may not use the account',
      () => withLine(0, { accountId: ACCOUNTS.rent, branchId: TEST_BRANCH_2 }),
      LEDGER_ERRORS.JOURNAL_INVALID,
    ],
    [
      'with one line',
      () => ({ ...manual(), lines: manual().lines.slice(0, 1) }),
      LEDGER_ERRORS.JOURNAL_INVALID,
    ],
    [
      'with lines that are not a list',
      () => ({ ...manual(), lines: 'none' as never }),
      LEDGER_ERRORS.JOURNAL_INVALID,
    ],
    [
      'of a type that does not exist',
      () => manual({ journalType: 'MISC' as never }),
      LEDGER_ERRORS.JOURNAL_INVALID,
    ],
    [
      'dated where there is no period',
      () => manual({ postingDate: '2027-02-01' }),
      LEDGER_ERRORS.PERIOD_NOT_FOUND,
    ],
    [
      'with a date that is not one',
      () => manual({ postingDate: 'today' }),
      LEDGER_ERRORS.JOURNAL_INVALID,
    ],
  ])(
    'is refused when %s, and nothing is stored',
    async (_what, journal, code) => {
      const made = await opened();
      expect(await errorOf(() => postManual(made, journal()))).toBe(code);
      await expectNothingPosted(made);
    },
  );

  it.failing('is refused in a closed period, whoever enters it', async () => {
    const made = await opened();
    await closing(made, 'CLOSED');
    for (const actor of [accountant, owner]) {
      expect(await errorOf(() => postManual(made, manual(), actor))).toBe(
        LEDGER_ERRORS.PERIOD_CLOSED,
      );
    }
    expect(await made.read((repository) => repository.listBalances())).toEqual(
      [],
    );
  });

  it.failing(
    'is refused in a period being closed to someone who may not close periods',
    async () => {
      const made = await opened();
      await closing(made, 'SOFT_CLOSED');
      expect(await errorOf(() => postManual(made, manual(), bookkeeper))).toBe(
        LEDGER_ERRORS.PERIOD_SOFT_CLOSED,
      );
      expect(
        await made.read((repository) => repository.listBalances()),
      ).toEqual([]);
    },
  );

  it.failing('is refused on or before the lock date to everyone', async () => {
    const made = await opened();
    made.profiles.set({ lockDate: '2026-03-15' });
    for (const actor of [accountant, owner]) {
      expect(await errorOf(() => postManual(made, manual(), actor))).toBe(
        LEDGER_ERRORS.DATE_LOCKED,
      );
    }
    await made.profiles.set({ lockDate: null });
    await expectNothingPosted(made);
  });

  it.failing.each([
    ['no request id', ''],
    ['a blank request id', '   '],
  ])('is refused with %s', async (_what, requestId) => {
    const made = await opened();
    expect(
      await errorOf(() => postManual(made, manual(), accountant, requestId)),
    ).toBe(LEDGER_ERRORS.JOURNAL_INVALID);
    await expectNothingPosted(made);
  });

  it.failing(
    'sent twice is posted once: the second answer is the first journal',
    async () => {
      const made = await opened();
      const first = await postManual(made);
      expect(first.replayed).toBe(false);
      const before = await snapshot(made);
      const audited = made.audit.events.length;

      const again = await postManual(
        made,
        manual({ postingDate: '2026-05-05' }),
      );
      expect(again).toEqual({ journal: first.journal, replayed: true });
      expect(await snapshot(made)).toEqual(before);
      expect(made.audit.events).toHaveLength(audited);
    },
  );

  it.failing(
    'cannot borrow the id of an event or of a reversal as its request id',
    async () => {
      const made = await busy();
      const before = await snapshot(made);
      expect(
        await errorOf(() =>
          postManual(made, manual(), accountant, testIntent().eventId),
        ),
      ).toBe(LEDGER_ERRORS.EVENT_DUPLICATE);
      expect(await snapshot(made)).toEqual(before);
    },
  );

  it.failing(
    'leaves nothing behind when it cannot be recorded: no journal, no balance, no number used',
    async () => {
      const made = await opened();
      made.audit.record = async () => {
        throw new Error('the audit log is down');
      };
      await expect(postManual(made)).rejects.toThrow('the audit log is down');
      made.audit.record = async () => undefined;
      expect(
        await made.read((repository) => repository.listBalances()),
      ).toEqual([]);
      expect(
        await made.read((repository) => repository.findEvent('request-1')),
      ).toBeNull();
      expect((await postManual(made)).journal.number).toBe('GENERAL-000001');
    },
  );

  it.failing('never records an amount in the audit trail', async () => {
    const made = await opened();
    const journal = manual();
    journal.lines = [
      { ...journal.lines[0], debit: '73519.46', amountTxn: '73519.46' },
      { ...journal.lines[1], credit: '73519.46', amountTxn: '-73519.46' },
    ] as ManualJournalInput['lines'];
    await postManual(made, journal);
    expect(JSON.stringify(made.audit.events)).not.toContain('73519');
    expect(made.audit.events[0]?.details).toEqual({
      number: 'GENERAL-000001',
      journalType: 'GENERAL',
      postingDate: '2026-03-15',
      lines: 2,
      manual: true,
    });
  });
});

describe('reversing a journal', () => {
  const reverse = (
    made: World & { journalId: string },
    options: {
      postingDate?: string;
      requestId?: string;
      journalId?: string;
      actor?: Actor;
    } = {},
  ) =>
    made.ledger.reverseJournal({
      scope: SHOP,
      actor: options.actor ?? accountant,
      journalId: options.journalId ?? made.journalId,
      postingDate: options.postingDate ?? '2026-03-31',
      requestId: options.requestId ?? 'reversal-1',
    });

  it.failing('is refused for a journal that does not exist', async () => {
    const made = await busy();
    expect(await errorOf(() => reverse(made, { journalId: id(0xdead) }))).toBe(
      LEDGER_ERRORS.JOURNAL_NOT_FOUND,
    );
  });

  it.failing(
    'is done once: a second request to reverse the same journal is refused',
    async () => {
      const made = await busy();
      const first = await reverse(made);
      const before = await snapshot(made);
      expect(
        await errorOf(() => reverse(made, { requestId: 'reversal-2' })),
      ).toBe(LEDGER_ERRORS.ALREADY_REVERSED);
      expect(await snapshot(made)).toEqual(before);
      expect(
        await made.read((repository) =>
          repository.findReversalOf(made.journalId),
        ),
      ).toBe(first.journal.id);
    },
  );

  it.failing(
    'sent twice is posted once: the second answer is the first reversal',
    async () => {
      const made = await busy();
      const first = await reverse(made);
      const before = await snapshot(made);
      expect(await reverse(made, { postingDate: '2026-06-30' })).toEqual({
        journal: first.journal,
        replayed: true,
      });
      expect(await snapshot(made)).toEqual(before);
    },
  );

  it.failing(
    'cannot use a request id that was used for something else',
    async () => {
      const made = await busy();
      const other = await postEvent(made, { eventId: id(0xe103) });
      if (other.outcome !== 'posted') throw new Error('not posted');
      await reverse(made);
      const before = await snapshot(made);
      // The id that reversed the first journal, used for another.
      expect(
        await errorOf(() => reverse(made, { journalId: other.journal.id })),
      ).toBe(LEDGER_ERRORS.EVENT_DUPLICATE);
      expect(await snapshot(made)).toEqual(before);
    },
  );

  it.failing.each([
    [
      'a date before the journal’s own',
      { postingDate: '2026-03-14' },
      LEDGER_ERRORS.REVERSAL_INVALID,
    ],
    [
      'a date that is not one',
      { postingDate: 'soon' },
      LEDGER_ERRORS.REVERSAL_INVALID,
    ],
    [
      'a date with no period',
      { postingDate: '2027-01-10' },
      LEDGER_ERRORS.PERIOD_NOT_FOUND,
    ],
    ['no request id', { requestId: ' ' }, LEDGER_ERRORS.JOURNAL_INVALID],
  ])(
    'is refused for %s, and nothing is posted',
    async (_what, options, code) => {
      const made = await busy();
      const before = await snapshot(made);
      expect(await errorOf(() => reverse(made, options))).toBe(code);
      expect(await snapshot(made)).toEqual(before);
      expect(made.audit.events).toEqual([]);
    },
  );

  it.failing('is refused for a journal that is itself a reversal', async () => {
    const made = await busy();
    const reversal = await reverse(made);
    expect(
      await errorOf(() =>
        reverse(made, {
          journalId: reversal.journal.id,
          requestId: 'reversal-2',
        }),
      ),
    ).toBe(LEDGER_ERRORS.REVERSAL_INVALID);
  });

  it.failing(
    'is refused when dated in a closed period or on a locked date',
    async () => {
      const made = await busy();
      made.profiles.set({ lockDate: '2026-03-31' });
      expect(await errorOf(() => reverse(made))).toBe(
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
      expect(await errorOf(() => reverse(made))).toBe(
        LEDGER_ERRORS.PERIOD_CLOSED,
      );
      expect(
        await made.read((repository) =>
          repository.findReversalOf(made.journalId),
        ),
      ).toBeNull();
    },
  );

  it.failing(
    'with its journal leaves every balance at nothing net, and the stored balances still agree with the lines',
    async () => {
      const made = await busy();
      await reverse(made);
      const balances = await made.read((repository) =>
        repository.listBalances(),
      );
      expect(
        balances.map((balance) => [
          balance.debit,
          balance.credit,
          balance.amountTxn,
        ]),
      ).toEqual([
        ['100', '100', '0'],
        ['100', '100', '0'],
      ]);
      expect(await made.ledger.verifyBalances({ scope: SHOP })).toEqual({
        matches: true,
        differences: [],
      });
    },
  );
});

describe('fiscal years and periods', () => {
  it.failing.each([
    ['in the middle of a month', '2027-01-15'],
    ['overlapping the year that is open', '2026-06-01'],
    ['leaving a gap', '2027-03-01'],
    ['on something that is not a date', 'next year'],
  ])('a fiscal year is not opened %s', async (_what, startDate) => {
    const made = await opened();
    expect(
      await errorOf(() =>
        made.ledger.openFiscalYear({ scope: SHOP, actor: owner, startDate }),
      ),
    ).toBe(LEDGER_ERRORS.FISCAL_YEAR_INVALID);
    expect(
      await made.read((repository) => repository.listPeriods()),
    ).toHaveLength(12);
    expect(made.audit.events).toEqual([]);
  });

  it.failing('the same fiscal year is not opened twice', async () => {
    const made = await opened();
    expect(
      await errorOf(() =>
        made.ledger.openFiscalYear({
          scope: SHOP,
          actor: owner,
          startDate: '2026-01-01',
        }),
      ),
    ).toBe(LEDGER_ERRORS.FISCAL_YEAR_INVALID);
    expect(
      await made.read((repository) => repository.listFiscalYears()),
    ).toHaveLength(1);
  });

  it.failing.each([
    [
      'closing a period while an earlier one is open',
      3,
      'CLOSED',
      LEDGER_ERRORS.PERIOD_CHANGE_INVALID,
    ],
    [
      'a status that does not exist',
      1,
      'LOCKED',
      LEDGER_ERRORS.PERIOD_CHANGE_INVALID,
    ],
  ])('refuses %s', async (_what, month, to, code) => {
    const made = await opened();
    expect(
      await errorOf(() =>
        made.ledger.changePeriodStatus({
          scope: SHOP,
          actor: owner,
          periodId: (made.periods[month - 1] as Period).id,
          to,
        }),
      ),
    ).toBe(code);
    expect(
      (await made.read((repository) => repository.listPeriods())).every(
        (period) => period.status === 'OPEN',
      ),
    ).toBe(true);
    expect(made.audit.events).toEqual([]);
  });

  it.failing('refuses a period that does not exist', async () => {
    const made = await opened();
    expect(
      await errorOf(() =>
        made.ledger.changePeriodStatus({
          scope: SHOP,
          actor: owner,
          periodId: id(0xdead),
          to: 'CLOSED',
        }),
      ),
    ).toBe(LEDGER_ERRORS.PERIOD_NOT_FOUND);
  });

  it.failing(
    'refuses reopening a period while a later one is closed',
    async () => {
      const made = await opened();
      for (const month of [1, 2]) {
        await made.ledger.changePeriodStatus({
          scope: SHOP,
          actor: owner,
          periodId: (made.periods[month - 1] as Period).id,
          to: 'CLOSED',
        });
      }
      expect(
        await errorOf(() =>
          made.ledger.changePeriodStatus({
            scope: SHOP,
            actor: owner,
            periodId: (made.periods[0] as Period).id,
            to: 'OPEN',
          }),
        ),
      ).toBe(LEDGER_ERRORS.PERIOD_CHANGE_INVALID);
    },
  );

  it.failing(
    'writes and records nothing when a period is asked to be what it is',
    async () => {
      const made = await opened();
      const same = await made.ledger.changePeriodStatus({
        scope: SHOP,
        actor: owner,
        periodId: (made.periods[0] as Period).id,
        to: 'OPEN',
      });
      expect(same.status).toBe('OPEN');
      expect(made.audit.events).toEqual([]);
    },
  );
});

describe('the balances', () => {
  it.failing(
    'are found to disagree with the lines when they have been tampered with, and say where',
    async () => {
      const made = await busy();
      const right = await made.read((repository) => repository.listBalances());
      const [first, second] = right as [AccountBalance, AccountBalance];
      await made.read((repository) =>
        repository.replaceBalances([
          { ...first, debit: '1' },
          // right[1] is missing; and one balance has no lines behind it.
          {
            ...second,
            accountId: ACCOUNTS.bank,
            debit: '5',
            credit: '0',
            amountTxn: '5',
          },
        ]),
      );
      const { matches, differences } = await made.ledger.verifyBalances({
        scope: SHOP,
      });
      expect(matches).toBe(false);
      expect(
        differences.map((difference) => [
          difference.accountId,
          difference.stored?.debit ?? null,
          difference.computed?.debit ?? null,
        ]),
      ).toEqual(
        expect.arrayContaining([
          [first.accountId, '1', first.debit],
          [second.accountId, null, second.debit],
          [ACCOUNTS.bank, '5', null],
        ]),
      );
      expect(differences).toHaveLength(3);
    },
  );

  it.failing('are put right by a rebuild, from the lines alone', async () => {
    const made = await busy();
    const right = await made.read((repository) => repository.listBalances());
    await made.read((repository) => repository.replaceBalances([]));
    expect((await made.ledger.verifyBalances({ scope: SHOP })).matches).toBe(
      false,
    );
    expect(await made.ledger.rebuildBalances({ scope: SHOP })).toEqual({
      balances: right.length,
    });
    expect(await made.read((repository) => repository.listBalances())).toEqual(
      right,
    );
    expect(await made.ledger.verifyBalances({ scope: SHOP })).toEqual({
      matches: true,
      differences: [],
    });
  });

  it.failing(
    'agree with the lines after everything the ledger can do',
    async () => {
      const made = await busy();
      await postManual(made);
      await made.ledger.reverseJournal({
        scope: SHOP,
        actor: accountant,
        journalId: made.journalId,
        postingDate: '2026-04-10',
        requestId: 'reversal-1',
      });
      await postEvent(made, {
        eventId: id(0xe104),
        lines: [
          { kind: 'line.receivable', amount: '10.00', branchId: TEST_BRANCH_2 },
          { kind: 'line.revenue', amount: '9.99' },
        ],
      });
      expect(await made.ledger.verifyBalances({ scope: SHOP })).toEqual({
        matches: true,
        differences: [],
      });
    },
  );
});
