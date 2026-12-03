import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  testAccount,
  type Account,
} from '@hk/core/accounts/domain';
import {
  LEDGER_ERRORS,
  OPENING_RULES,
  TEST_CONTACT_IDS,
  createTestLedgerChart,
  openingBalancesEventId,
  openingReversalEventId,
  testJournalDraft,
  type OpeningBalanceLine,
} from '@hk/core/ledger/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { Decimal, isDomainError, localizedText } from '@hk/platform/universal';
import {
  createFakeLedgerGate,
  createInMemoryLedgerStore,
  createRecordingLedgerAudit,
  createTestChartReader,
  createTestLedgerProfiles,
} from './in-memory';
import { createLedger } from './ledger';
import {
  OPENING_BALANCES_PERMISSION,
  OPENING_BALANCES_USE_CASES,
  createOpeningBalances,
  type PostOpeningBalancesInput,
} from './opening-balances';
import type { Actor, BusinessScope } from './ports';

/**
 * ⚑ FAILURE-PATH TESTS FOR POSTING A BUSINESS'S OPENING BALANCES (ADR 0035,
 * ADR 0058). Written, reviewed and merged before the implementation,
 * marked `it.failing`. When the implementation lands, `it.failing` becomes
 * `it` and nothing else in a test changes. If a test looks wrong, stop and
 * raise it. Do not edit it to make the code pass.
 *
 * The rules of the journal itself are tested in core/ledger/domain. These
 * tests are about who may ask, what stands in the books before and after,
 * replacing once and no more, and that a refusal leaves nothing.
 *
 * Every name, amount and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };
const CUSTOMER = TEST_CONTACT_IDS.customer;
const CAPITAL = id(0x32);

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const accountant: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: [
    'accounts:view',
    OPENING_BALANCES_PERMISSION,
    'journals:view',
    'journals:create',
    'periods:view',
    'periods:soft_close',
    'periods:close',
  ],
};
/** Sees the chart, and may not post an opening. */
const viewer: Actor = {
  userId: id(0xa3),
  isOwner: false,
  permissions: ['accounts:view', 'journals:create'],
};
const stranger: Actor = { userId: id(0xa4), isOwner: false, permissions: [] };

const chart = (): Account[] => [
  ...createTestLedgerChart(),
  testAccount({
    id: CAPITAL,
    code: '32',
    name: localizedText('Owner’s capital', 'Compte de l’exploitant'),
    type: 'EQUITY',
    parentId: IDS.equity,
  }),
];

const line = (
  accountId: string,
  side: 'debit' | 'credit',
  amount: string,
  contactId?: string,
): OpeningBalanceLine => ({
  accountId,
  debit: side === 'debit' ? amount : '0',
  credit: side === 'credit' ? amount : '0',
  branchId: TEST_BRANCH_1,
  ...(contactId === undefined ? {} : { contactId }),
});

/** 500 in the bank, 300 of stock, 200 owed by a customer; 1,000 of capital. */
const FIRST: OpeningBalanceLine[] = [
  line(IDS.bank, 'debit', '500.00'),
  line(IDS.stock, 'debit', '300.00'),
  line(IDS.receivables, 'debit', '200.00', CUSTOMER),
  line(CAPITAL, 'credit', '1000.00'),
];

/** The accountant's final figures: 650 in the bank, and capital to match. */
const CORRECTED: OpeningBalanceLine[] = [
  line(IDS.bank, 'debit', '650.00'),
  line(IDS.stock, 'debit', '300.00'),
  line(IDS.receivables, 'debit', '200.00', CUSTOMER),
  line(CAPITAL, 'credit', '1150.00'),
];

const world = (options: { inSetup?: boolean } = {}) => {
  const store = createInMemoryLedgerStore();
  const audit = createRecordingLedgerAudit();
  const parts = {
    ...store,
    chart: createTestChartReader(chart()),
    profiles: createTestLedgerProfiles(),
    gate: createFakeLedgerGate({ inSetup: options.inSetup }),
    audit,
    newId: sequentialIds(0x7),
  };
  const ledger = createLedger(parts);
  const opening = createOpeningBalances(parts);
  const read = <T>(
    action: (repository: typeof store.ledger) => Promise<T>,
    scope: BusinessScope = SHOP,
  ): Promise<T> => store.unitOfWork.tenant(scope, () => action(store.ledger));

  const post = (overrides: Partial<PostOpeningBalancesInput> = {}) =>
    opening.postOpeningBalances({
      scope: SHOP,
      actor: owner,
      asOf: '2026-03-10',
      lines: FIRST,
      difference: null,
      replaces: null,
      ...overrides,
    });

  /** What each account holds, debit less credit, from the journal lines. */
  const held = async (scope: BusinessScope = SHOP) => {
    const totals = new Map<string, Decimal>();
    for (const balance of await read((r) => r.computeBalances(), scope)) {
      totals.set(
        balance.accountId,
        (totals.get(balance.accountId) ?? Decimal.from('0'))
          .plus(balance.debit)
          .minus(balance.credit),
      );
    }
    return Object.fromEntries(
      [...totals]
        .filter(([, total]) => !total.isZero())
        .map(([accountId, total]) => [accountId, total.toFixed(2)]),
    );
  };

  /** How many journals of openings and of their undoing are stored. */
  const stored = async () =>
    read(async (repository) => {
      const found: string[] = [];
      for (let n = 1; n <= OPENING_RULES.replacements + 2; n += 1) {
        for (const eventId of [
          openingBalancesEventId(n),
          openingReversalEventId(n),
        ]) {
          if (await repository.findEvent(eventId)) found.push(eventId);
        }
      }
      return found;
    });

  return { store, audit, ledger, opening, read, post, held, stored };
};

type World = ReturnType<typeof world>;

/** A world whose shop has 2026 open. */
const opened = async (options: Parameters<typeof world>[0] = {}) => {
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
    if (!isDomainError(error)) return `not a domain error: ${error}`;
    const reason = error.details?.['reason'];
    return reason === undefined ? error.code : `${error.code} ${reason}`;
  }
  return 'nothing was thrown';
};

/** Closes January, February and March: a period closes after those before it. */
const closeThroughMarch = async (
  made: World & { periods: { id: string }[] },
) => {
  for (const period of made.periods.slice(0, 3)) {
    for (const to of ['SOFT_CLOSED', 'CLOSED']) {
      await made.ledger.changePeriodStatus({
        scope: SHOP,
        actor: owner,
        periodId: period.id,
        to,
      });
    }
  }
  made.audit.events.length = 0;
};

/** A sale entered by hand on a day of March 2026. */
const postSale = (made: World, postingDate: string) => {
  const draft = testJournalDraft();
  return made.ledger.postManualJournal({
    scope: SHOP,
    actor: owner,
    requestId: `sale-${postingDate}`,
    journal: {
      journalType: 'GENERAL',
      postingDate,
      currency: draft.currency,
      exchangeRate: draft.exchangeRate,
      lines: draft.lines,
    },
  });
};

const FIRST_HELD = {
  [IDS.bank]: '500.00',
  [IDS.stock]: '300.00',
  [IDS.receivables]: '200.00',
  [CAPITAL]: '-1000.00',
};

describe('the use cases of opening balances', () => {
  it('declare that none runs offline', () => {
    for (const useCase of Object.values(OPENING_BALANCES_USE_CASES)) {
      expect(useCase.offline).toBe(false);
    }
  });
});

describe('posting opening balances', () => {
  it.failing(
    'posts one OPENING journal, and the books hold what was given',
    async () => {
      const made = await opened();
      expect(
        await made.opening.getOpeningBalances({ scope: SHOP, actor: owner }),
      ).toBe(null);

      const posted = await made.post();
      expect(posted).toMatchObject({
        journal: { journalType: 'OPENING', postingDate: '2026-03-10' },
        replacements: 0,
        mayReplace: true,
        difference: null,
        reversal: null,
        replayed: false,
      });
      expect(posted.journal.lines).toHaveLength(4);
      expect(await made.held()).toEqual(FIRST_HELD);
      expect(await made.stored()).toEqual([openingBalancesEventId(1)]);
      expect(await made.ledger.verifyBalances({ scope: SHOP })).toMatchObject({
        matches: true,
      });

      const state = await made.opening.getOpeningBalances({
        scope: SHOP,
        actor: owner,
      });
      expect(state).toMatchObject({
        journal: { id: posted.journal.id },
        replacements: 0,
        mayReplace: true,
      });
      // Another business has none of it.
      expect(await made.held(DEPOT)).toEqual({});
    },
  );

  it.failing(
    'records who posted which journal, and never an amount',
    async () => {
      const made = await opened();
      const posted = await made.post({ actor: accountant });
      expect(made.audit.events).toHaveLength(1);
      expect(made.audit.events[0]).toMatchObject({
        scope: SHOP,
        actorUserId: accountant.userId,
        action: 'create',
        entityType: 'core.opening_balances',
        entityId: posted.journal.id,
      });
      expect(JSON.stringify(made.audit.events)).not.toMatch(/500|1000|650/);
    },
  );

  it.failing(
    'takes a difference to the account the business names, and says how much',
    async () => {
      const made = await opened();
      const posted = await made.post({
        lines: [...FIRST.slice(0, 3), line(CAPITAL, 'credit', '900.00')],
        difference: { accountId: IDS.retained, branchId: TEST_BRANCH_1 },
      });
      expect(posted.difference).toEqual({ amount: '100.00', side: 'credit' });
      expect(await made.held()).toEqual({
        ...FIRST_HELD,
        [CAPITAL]: '-900.00',
        [IDS.retained]: '-100.00',
      });
    },
  );

  it.failing(
    'posts nothing more when the same balances are sent again',
    async () => {
      const made = await opened();
      const first = await made.post();
      made.audit.events.length = 0;
      const again = await made.post();
      expect(again).toMatchObject({
        journal: { id: first.journal.id },
        replayed: true,
        replacements: 0,
        reversal: null,
      });
      // Also when the request names the journal it saw: sent twice is safe.
      const named = await made.post({ replaces: first.journal.id });
      expect(named).toMatchObject({
        journal: { id: first.journal.id },
        replayed: true,
      });
      expect(await made.stored()).toEqual([openingBalancesEventId(1)]);
      expect(await made.held()).toEqual(FIRST_HELD);
      expect(made.audit.events).toEqual([]);
    },
  );

  describe('who may', () => {
    it.failing(
      'lets the owner and the holder of the permission, and nobody else',
      async () => {
        const made = await opened();
        for (const actor of [viewer, stranger]) {
          expect(await errorOf(() => made.post({ actor }))).toBe(
            LEDGER_ERRORS.ACCESS_DENIED,
          );
        }
        expect(await made.stored()).toEqual([]);
        expect((await made.post({ actor: accountant })).replayed).toBe(false);
      },
    );

    it.failing(
      'refuses someone limited to some branches: an opening is the whole business’s',
      async () => {
        const made = await opened();
        expect(
          await errorOf(() =>
            made.post({ actor: { ...accountant, branchIds: [TEST_BRANCH_1] } }),
          ),
        ).toBe(LEDGER_ERRORS.ACCESS_DENIED);
        expect(await made.stored()).toEqual([]);
      },
    );

    it.failing(
      'lets only the owner in while the business is being set up',
      async () => {
        const made = await opened({ inSetup: true });
        expect(await errorOf(() => made.post({ actor: accountant }))).toBe(
          'TEST_BUSINESS_IN_SETUP',
        );
        expect((await made.post()).replayed).toBe(false);
      },
    );

    it.failing('shows the opening to whoever may see the chart', async () => {
      const made = await opened();
      await made.post();
      const ask = (actor: Actor) => () =>
        made.opening.getOpeningBalances({ scope: SHOP, actor });
      expect(await errorOf(ask(stranger))).toBe(LEDGER_ERRORS.ACCESS_DENIED);
      expect((await ask(viewer)())?.journal.journalType).toBe('OPENING');
    });
  });

  describe('what a refusal leaves', () => {
    it.failing(
      'is nothing: no journal, no number used, no audit record',
      async () => {
        const made = await opened();
        const refused = [
          // Does not balance, and names no account for the difference.
          () => made.post({ lines: FIRST.slice(0, 3) }),
          // A customers' account with no customer.
          () =>
            made.post({
              lines: [
                line(IDS.receivables, 'debit', '200.00'),
                line(CAPITAL, 'credit', '200.00'),
              ],
            }),
          // A day no fiscal year holds.
          () => made.post({ asOf: '2031-01-01' }),
        ];
        expect(await errorOf(refused[0] as () => Promise<unknown>)).toBe(
          `${LEDGER_ERRORS.OPENING_INVALID} unbalanced`,
        );
        expect(await errorOf(refused[1] as () => Promise<unknown>)).toBe(
          LEDGER_ERRORS.JOURNAL_INVALID,
        );
        expect(await errorOf(refused[2] as () => Promise<unknown>)).toBe(
          LEDGER_ERRORS.PERIOD_NOT_FOUND,
        );
        expect(await made.stored()).toEqual([]);
        expect(await made.held()).toEqual({});
        expect(made.audit.events).toEqual([]);
        // The first opening still gets the first number.
        expect((await made.post()).journal.number).toMatch(/0*1$/);
      },
    );
  });

  describe('what the books already hold', () => {
    it.failing(
      'refuses when a journal is dated before the day given',
      async () => {
        const made = await opened();
        await postSale(made, '2026-03-05');
        const before = await made.held();
        expect(await errorOf(() => made.post())).toBe(
          `${LEDGER_ERRORS.OPENING_INVALID} held_before`,
        );
        expect(await made.held()).toEqual(before);
        expect(await made.stored()).toEqual([]);
      },
    );

    it.failing(
      'takes an opening after the business has started recording, on or after that day',
      async () => {
        const made = await opened();
        await postSale(made, '2026-03-10');
        await postSale(made, '2026-03-20');
        expect((await made.post()).replayed).toBe(false);
      },
    );
  });

  describe('replacing', () => {
    it.failing(
      'refuses other balances that do not say what they replace',
      async () => {
        const made = await opened();
        const first = await made.post();
        made.audit.events.length = 0;
        try {
          await made.post({ lines: CORRECTED });
          throw new Error('nothing was thrown');
        } catch (error) {
          if (!isDomainError(error)) throw error;
          expect(error.code).toBe(LEDGER_ERRORS.OPENING_BALANCES_EXIST);
          expect(error.details).toMatchObject({ journalId: first.journal.id });
        }
        expect(
          await errorOf(() =>
            made.post({ lines: CORRECTED, replaces: id(0xdead) }),
          ),
        ).toBe(LEDGER_ERRORS.OPENING_BALANCES_EXIST);
        expect(await made.held()).toEqual(FIRST_HELD);
        expect(await made.stored()).toEqual([openingBalancesEventId(1)]);
        expect(made.audit.events).toEqual([]);
      },
    );

    it.failing(
      'treats another day, or other amounts on the same accounts, as other balances',
      async () => {
        const made = await opened();
        await made.post();
        // The same lines, a day later.
        expect(await errorOf(() => made.post({ asOf: '2026-03-11' }))).toBe(
          LEDGER_ERRORS.OPENING_BALANCES_EXIST,
        );
        // The same accounts and the same total, split differently.
        expect(
          await errorOf(() =>
            made.post({
              lines: [
                line(IDS.bank, 'debit', '600.00'),
                line(IDS.stock, 'debit', '200.00'),
                line(IDS.receivables, 'debit', '200.00', CUSTOMER),
                line(CAPITAL, 'credit', '1000.00'),
              ],
            }),
          ),
        ).toBe(LEDGER_ERRORS.OPENING_BALANCES_EXIST);
        // The same amounts, the two debits on each other's side of the books.
        expect(
          await errorOf(() =>
            made.post({
              lines: [
                line(IDS.bank, 'debit', '500.00'),
                line(IDS.stock, 'debit', '300.00'),
                line(IDS.receivables, 'debit', '200.00', CUSTOMER),
                line(CAPITAL, 'credit', '900.00'),
              ],
              difference: { accountId: IDS.retained, branchId: TEST_BRANCH_1 },
            }),
          ),
        ).toBe(LEDGER_ERRORS.OPENING_BALANCES_EXIST);
        // The same lines, and two more that balance each other.
        expect(
          await errorOf(() =>
            made.post({
              lines: [
                ...FIRST,
                line(IDS.rent, 'debit', '50.00'),
                line(IDS.sales, 'credit', '50.00'),
              ],
            }),
          ),
        ).toBe(LEDGER_ERRORS.OPENING_BALANCES_EXIST);
        expect(await made.held()).toEqual(FIRST_HELD);
        expect(await made.stored()).toEqual([openingBalancesEventId(1)]);
      },
    );

    it.failing(
      'treats two credits that changed places as other balances',
      async () => {
        const made = await opened();
        const split = (capital: string, retained: string) => [
          line(IDS.bank, 'debit', '1000.00'),
          line(CAPITAL, 'credit', capital),
          line(IDS.retained, 'credit', retained),
        ];
        await made.post({ lines: split('600.00', '400.00') });
        expect(
          await errorOf(() => made.post({ lines: split('400.00', '600.00') })),
        ).toBe(LEDGER_ERRORS.OPENING_BALANCES_EXIST);
        expect(
          (await made.post({ lines: split('600.00', '400.00') })).replayed,
        ).toBe(true);
      },
    );

    it.failing('refuses to replace what a business does not have', async () => {
      const made = await opened();
      expect(await errorOf(() => made.post({ replaces: id(0xdead) }))).toBe(
        LEDGER_ERRORS.JOURNAL_NOT_FOUND,
      );
      expect(await made.stored()).toEqual([]);
    });

    it.failing(
      'undoes the old opening on its own date and posts the new one',
      async () => {
        const made = await opened();
        const first = await made.post();
        made.audit.events.length = 0;

        const second = await made.post({
          lines: CORRECTED,
          replaces: first.journal.id,
        });
        expect(second).toMatchObject({
          journal: { journalType: 'OPENING', postingDate: '2026-03-10' },
          replacements: 1,
          mayReplace: false,
          replayed: false,
          reversal: { reversalOf: first.journal.id, postingDate: '2026-03-10' },
        });
        expect(second.journal.id).not.toBe(first.journal.id);
        // Only the new balances stand.
        expect(await made.held()).toEqual({
          ...FIRST_HELD,
          [IDS.bank]: '650.00',
          [CAPITAL]: '-1150.00',
        });
        expect(await made.stored()).toEqual([
          openingBalancesEventId(1),
          openingReversalEventId(1),
          openingBalancesEventId(2),
        ]);
        expect(await made.ledger.verifyBalances({ scope: SHOP })).toMatchObject(
          {
            matches: true,
          },
        );
        expect(
          await made.opening.getOpeningBalances({ scope: SHOP, actor: owner }),
        ).toMatchObject({
          journal: { id: second.journal.id },
          replacements: 1,
          mayReplace: false,
        });
        expect(made.audit.events).toHaveLength(1);
        expect(made.audit.events[0]).toMatchObject({
          action: 'update',
          entityType: 'core.opening_balances',
          entityId: second.journal.id,
          details: { replaces: first.journal.id },
        });
      },
    );

    it.failing('may move the opening to another day', async () => {
      const made = await opened();
      const first = await made.post();
      const second = await made.post({
        asOf: '2026-03-15',
        lines: CORRECTED,
        replaces: first.journal.id,
      });
      // The opening it replaces does not count as held before.
      expect(second.journal.postingDate).toBe('2026-03-15');
      expect(second.reversal?.postingDate).toBe('2026-03-10');
    });

    it.failing(
      'refuses to move the opening past journals already in the books',
      async () => {
        const made = await opened();
        const first = await made.post();
        await postSale(made, '2026-03-12');
        made.audit.events.length = 0;
        const before = await made.held();
        // The sale of the 12th would be in the balances of the 15th as well.
        expect(
          await errorOf(() =>
            made.post({
              asOf: '2026-03-15',
              lines: CORRECTED,
              replaces: first.journal.id,
            }),
          ),
        ).toBe(`${LEDGER_ERRORS.OPENING_INVALID} held_before`);
        // The old opening was not undone.
        expect(await made.held()).toEqual(before);
        expect(await made.stored()).toEqual([openingBalancesEventId(1)]);
        expect(made.audit.events).toEqual([]);
      },
    );

    it.failing('replaces as often as HK allows, and no more', async () => {
      const made = await opened();
      const first = await made.post();
      const second = await made.post({
        lines: CORRECTED,
        replaces: first.journal.id,
      });
      made.audit.events.length = 0;
      const before = await made.held();
      expect(
        await errorOf(() =>
          made.post({ lines: FIRST, replaces: second.journal.id }),
        ),
      ).toBe(LEDGER_ERRORS.OPENING_NOT_REPLACEABLE);
      expect(await made.held()).toEqual(before);
      expect(await made.stored()).toHaveLength(3);
      expect(made.audit.events).toEqual([]);
      // The same balances again are still safe to send.
      expect(
        (await made.post({ lines: CORRECTED, replaces: first.journal.id }))
          .replayed,
      ).toBe(true);
    });

    it.failing(
      'leaves the old opening standing when the new one is refused',
      async () => {
        const made = await opened();
        const first = await made.post();
        made.audit.events.length = 0;
        expect(
          await errorOf(() =>
            made.post({
              lines: CORRECTED.slice(0, 3),
              replaces: first.journal.id,
            }),
          ),
        ).toBe(`${LEDGER_ERRORS.OPENING_INVALID} unbalanced`);
        expect(await made.held()).toEqual(FIRST_HELD);
        expect(await made.stored()).toEqual([openingBalancesEventId(1)]);
        expect(made.audit.events).toEqual([]);
      },
    );

    it.failing(
      'refuses once the period of the old opening is closed',
      async () => {
        const made = await opened();
        const first = await made.post();
        await closeThroughMarch(made);
        expect(
          await made.opening.getOpeningBalances({ scope: SHOP, actor: owner }),
        ).toMatchObject({ replacements: 0, mayReplace: false });
        expect(
          await errorOf(() =>
            made.post({
              asOf: '2026-04-01',
              lines: CORRECTED,
              replaces: first.journal.id,
            }),
          ),
        ).toBe(LEDGER_ERRORS.PERIOD_CLOSED);
        expect(await made.held()).toEqual(FIRST_HELD);
        expect(await made.stored()).toEqual([openingBalancesEventId(1)]);
        expect(made.audit.events).toEqual([]);
      },
    );
  });
});
