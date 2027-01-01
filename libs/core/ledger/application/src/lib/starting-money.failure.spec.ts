import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  testAccount,
  type Account,
} from '@hk/core/accounts/domain';
import {
  LEDGER_ERRORS,
  STARTING_MONEY_RULES,
  createTestLedgerChart,
  startingMoneyEventId,
  startingMoneyReversalEventId,
  type StartingCapital,
  type StartingCost,
} from '@hk/core/ledger/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { Decimal, isDomainError, localizedText } from '@hk/platform/universal';
import {
  TEST_LEDGER_PROFILE,
  createFakeLedgerGate,
  createInMemoryLedgerStore,
  createRecordingLedgerAudit,
  createTestChartReader,
  createTestLedgerProfiles,
} from './in-memory';
import { createLedger } from './ledger';
import { OPENING_BALANCES_PERMISSION } from './opening-balances';
import type { Actor, BusinessScope } from './ports';
import {
  STARTING_MONEY_USE_CASES,
  createStartingMoney,
  type PostStartingMoneyInput,
} from './starting-money';

/**
 * ⚑ FAILURE-PATH TESTS FOR POSTING A NEW BUSINESS'S STARTING MONEY (ADR
 * 0142). Written, reviewed and merged before the implementation, marked
 * `it.failing`. When the implementation lands, `it.failing` becomes `it`
 * and nothing else in a test changes. If a test looks wrong, stop and
 * raise it. Do not edit it to make the code pass.
 *
 * The rules of the journal itself are tested in core/ledger/domain. These
 * tests are about who may ask, where the ownership comes from, what stands
 * in the books before and after, replacing once and no more, and that a
 * refusal leaves nothing.
 *
 * Every name, amount and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };
const SHARE_CAPITAL = id(0x3101);
const OWNER_CAPITAL = id(0x3102);
const OWNER_ACCOUNT = id(0x3103);
const SHAREHOLDERS = id(0x2401);

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const accountant: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: ['accounts:view', OPENING_BALANCES_PERMISSION],
};
/** May post journals, and not the starting money. */
const bookkeeper: Actor = {
  userId: id(0xa3),
  isOwner: false,
  permissions: ['accounts:view', 'journals:create'],
};
/** May post the starting money, in one branch only. */
const branchAccountant: Actor = { ...accountant, branchIds: [TEST_BRANCH_1] };

const chart = (): Account[] => [
  ...createTestLedgerChart(),
  testAccount({
    id: SHARE_CAPITAL,
    code: '311',
    name: localizedText('Share capital', 'Capital social'),
    type: 'EQUITY',
    parentId: IDS.equity,
    systemRole: 'equity.capital',
  }),
  testAccount({
    id: OWNER_CAPITAL,
    code: '312',
    name: localizedText('Owner’s capital', 'Capital personnel'),
    type: 'EQUITY',
    parentId: IDS.equity,
    systemRole: 'equity.owner_capital',
  }),
  testAccount({
    id: OWNER_ACCOUNT,
    code: '313',
    name: localizedText('Owner’s account', 'Compte de l’exploitant'),
    type: 'EQUITY',
    parentId: IDS.equity,
    systemRole: 'equity.owner_account',
  }),
  testAccount({
    id: SHAREHOLDERS,
    code: '24',
    name: localizedText('Shareholders’ accounts', 'Associés, comptes courants'),
    type: 'LIABILITY',
    systemRole: 'shareholders.current_account',
  }),
];

const capital = (accountId: string, amount: string): StartingCapital => ({
  accountId,
  branchId: TEST_BRANCH_1,
  amount,
});
const cost = (accountId: string, amount: string): StartingCost => ({
  accountId,
  branchId: TEST_BRANCH_1,
  amount,
  memo: 'Notary’s fees',
});

/** 1,000 paid into the bank; 150 of fees a shareholder paid. */
const FIRST = {
  capital: [capital(IDS.bank, '1000.00')],
  costs: [cost(IDS.rent, '150.00')],
};
/** The real figures: 1,200 paid in, the same fees. */
const CORRECTED = {
  capital: [capital(IDS.bank, '1200.00')],
  costs: [cost(IDS.rent, '150.00')],
};

const world = (
  options: {
    inSetup?: boolean;
    ownership?: 'sole' | 'company' | null;
    today?: string;
  } = {},
) => {
  const store = createInMemoryLedgerStore();
  const audit = createRecordingLedgerAudit();
  const profiles = createTestLedgerProfiles(
    options.ownership === null
      ? TEST_LEDGER_PROFILE
      : { ...TEST_LEDGER_PROFILE, ownership: options.ownership ?? 'company' },
  );
  const parts = {
    ...store,
    chart: createTestChartReader(chart()),
    profiles,
    gate: createFakeLedgerGate({ inSetup: options.inSetup }),
    audit,
    newId: sequentialIds(0x7),
    today: () => options.today ?? '2026-03-20',
  };
  const ledger = createLedger(parts);
  const starting = createStartingMoney(parts);
  const read = <T>(
    action: (repository: typeof store.ledger) => Promise<T>,
    scope: BusinessScope = SHOP,
  ): Promise<T> => store.unitOfWork.tenant(scope, () => action(store.ledger));

  const post = (overrides: Partial<PostStartingMoneyInput> = {}) =>
    starting.postStartingMoney({
      scope: SHOP,
      actor: owner,
      date: '2026-03-10',
      ...FIRST,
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

  /** Which events of starting money and of their undoing are stored. */
  const stored = async (scope: BusinessScope = SHOP) =>
    read(async (repository) => {
      const found: string[] = [];
      for (let n = 1; n <= STARTING_MONEY_RULES.replacements + 2; n += 1) {
        for (const eventId of [
          startingMoneyEventId(n),
          startingMoneyReversalEventId(n),
        ]) {
          if (await repository.findEvent(eventId)) found.push(eventId);
        }
      }
      return found;
    }, scope);

  return { store, audit, ledger, starting, profiles, read, post, held, stored };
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

const FIRST_HELD = {
  [IDS.bank]: '1000.00',
  [SHARE_CAPITAL]: '-1000.00',
  [IDS.rent]: '150.00',
  [SHAREHOLDERS]: '-150.00',
};

describe('the use cases of starting money', () => {
  it('declare that none runs offline', () => {
    for (const useCase of Object.values(STARTING_MONEY_USE_CASES)) {
      expect(useCase.offline).toBe(false);
    }
  });
});

describe('posting the starting money', () => {
  it.failing(
    'posts one journal, and the books hold what was given',
    async () => {
      const made = await opened();
      const posted = await made.post();
      expect(posted).toMatchObject({
        replacements: 0,
        mayReplace: true,
        reversal: null,
        replayed: false,
      });
      expect(posted.journal.journalType).toBe('GENERAL');
      expect(posted.journal.postingDate).toBe('2026-03-10');
      expect(await made.held()).toEqual(FIRST_HELD);
      expect(await made.stored()).toEqual([startingMoneyEventId(1)]);
    },
  );

  it.failing(
    'sends a sole trader’s money to their capital and their own account',
    async () => {
      const made = await opened({ ownership: 'sole' });
      await made.post();
      expect(await made.held()).toEqual({
        [IDS.bank]: '1000.00',
        [OWNER_CAPITAL]: '-1000.00',
        [IDS.rent]: '150.00',
        [OWNER_ACCOUNT]: '-150.00',
      });
    },
  );

  it.failing('reads the ownership as it is when posting', async () => {
    const made = await opened({ ownership: 'sole' });
    made.profiles.set({ ownership: 'company' });
    await made.post();
    expect(await made.held()).toEqual(FIRST_HELD);
  });

  it.failing(
    'announces the journal, as every journal is (ADR 0113)',
    async () => {
      const made = await opened();
      const posted = await made.post();
      expect(made.store.announced(SHOP).map((journal) => journal.id)).toContain(
        posted.journal.id,
      );
    },
  );

  it.failing(
    'records which journal in the audit trail, never an amount',
    async () => {
      const made = await opened();
      const posted = await made.post();
      expect(made.audit.events).toHaveLength(1);
      const [event] = made.audit.events;
      expect(event).toMatchObject({
        actorUserId: owner.userId,
        action: 'create',
        entityType: 'core.starting_money',
        entityId: posted.journal.id,
      });
      const recorded = JSON.stringify(event?.details ?? {});
      for (const amount of ['1000', '150']) {
        expect(recorded).not.toContain(amount);
      }
    },
  );

  it.failing(
    'lets the owner post while the business is still being set up',
    async () => {
      const made = await opened({ inSetup: true });
      await made.post();
      expect(await made.held()).toEqual(FIRST_HELD);
    },
  );

  it.failing(
    'lets someone holding accounts:opening_balances post it',
    async () => {
      const made = await opened();
      await made.post({ actor: accountant });
      expect(await made.held()).toEqual(FIRST_HELD);
    },
  );

  it.failing(
    'opens the fiscal year the date falls in, when the books have none yet',
    async () => {
      const made = await opened({ today: '2027-01-20' });
      const posted = await made.post({ date: '2027-01-05' });
      expect(posted.journal.postingDate).toBe('2027-01-05');
      expect(await made.held()).toEqual(FIRST_HELD);
    },
  );

  it.failing('keeps each business’s starting money to itself', async () => {
    const made = await opened();
    await made.post();
    expect(await made.stored(DEPOT)).toEqual([]);
    expect(await made.held(DEPOT)).toEqual({});
  });

  it('starts from a shop with 2026 open and nothing in its books', async () => {
    const made = await opened();
    expect(made.periods).toHaveLength(12);
    expect(await made.held()).toEqual({});
    expect(await made.stored()).toEqual([]);
    expect(made.audit.events).toEqual([]);
  });

  it('has none before it is posted', async () => {
    const made = await opened();
    expect(
      await made.starting.getStartingMoney({ scope: SHOP, actor: owner }),
    ).toBeNull();
  });

  it.failing('shows the one that stands', async () => {
    const made = await opened();
    const posted = await made.post();
    expect(
      await made.starting.getStartingMoney({ scope: SHOP, actor: accountant }),
    ).toEqual({ journal: posted.journal, replacements: 0, mayReplace: true });
  });
});

describe('asking twice, and replacing', () => {
  it.failing(
    'posts nothing for the same figures again, whatever replaces says',
    async () => {
      const made = await opened();
      const first = await made.post();
      const again = await made.post();
      const named = await made.post({ replaces: first.journal.id });
      expect(again.replayed).toBe(true);
      expect(named.replayed).toBe(true);
      expect(again.journal.id).toBe(first.journal.id);
      expect(await made.stored()).toEqual([startingMoneyEventId(1)]);
      expect(made.audit.events).toHaveLength(1);
    },
  );

  it.failing(
    'refuses other figures that do not name the journal that stands, with its id',
    async () => {
      const made = await opened();
      const first = await made.post();
      let details: Record<string, unknown> | undefined;
      try {
        await made.post({ ...CORRECTED });
      } catch (error) {
        if (isDomainError(error)) details = error.details;
        expect(isDomainError(error) && error.code).toBe(
          LEDGER_ERRORS.STARTING_MONEY_EXISTS,
        );
      }
      expect(details).toEqual({ journalId: first.journal.id });
      expect(await made.held()).toEqual(FIRST_HELD);
    },
  );

  it.failing('refuses to replace what a business does not have', async () => {
    const made = await opened();
    expect(await errorOf(() => made.post({ replaces: id(0xe999) }))).toBe(
      LEDGER_ERRORS.JOURNAL_NOT_FOUND,
    );
    expect(await made.stored()).toEqual([]);
  });

  it.failing(
    'replaces it once: undone on its own date, the new one posted',
    async () => {
      const made = await opened();
      const first = await made.post();
      const second = await made.post({
        ...CORRECTED,
        date: '2026-03-12',
        replaces: first.journal.id,
      });
      expect(second).toMatchObject({ replacements: 1, mayReplace: false });
      expect(second.reversal?.postingDate).toBe('2026-03-10');
      expect(second.reversal?.reversalOf).toBe(first.journal.id);
      expect(await made.held()).toEqual({
        [IDS.bank]: '1200.00',
        [SHARE_CAPITAL]: '-1200.00',
        [IDS.rent]: '150.00',
        [SHAREHOLDERS]: '-150.00',
      });
      expect(await made.stored()).toEqual([
        startingMoneyEventId(1),
        startingMoneyReversalEventId(1),
        startingMoneyEventId(2),
      ]);
      expect(made.audit.events.map((event) => event.action)).toEqual([
        'create',
        'update',
      ]);
    },
  );

  it.failing(
    'refuses a second replacement, and leaves the books as they were',
    async () => {
      const made = await opened();
      const first = await made.post();
      const second = await made.post({
        ...CORRECTED,
        replaces: first.journal.id,
      });
      expect(
        await errorOf(() =>
          made.post({ ...FIRST, replaces: second.journal.id }),
        ),
      ).toBe(LEDGER_ERRORS.STARTING_MONEY_NOT_REPLACEABLE);
      expect(await made.stored()).toHaveLength(3);
    },
  );

  it.failing('refuses to replace it once its period is closed', async () => {
    const made = await opened();
    const first = await made.post();
    await closeThroughMarch(made);
    expect(
      await errorOf(() =>
        made.post({
          ...CORRECTED,
          date: '2026-04-02',
          replaces: first.journal.id,
        }),
      ),
    ).toBe(LEDGER_ERRORS.PERIOD_CLOSED);
    expect(await made.stored()).toEqual([startingMoneyEventId(1)]);
    expect(made.audit.events).toEqual([]);
  });
});

describe('refusing', () => {
  it.failing(
    'someone who may post journals but not the starting money',
    async () => {
      const made = await opened();
      expect(await errorOf(() => made.post({ actor: bookkeeper }))).toBe(
        LEDGER_ERRORS.ACCESS_DENIED,
      );
      expect(await made.stored()).toEqual([]);
    },
  );

  it.failing(
    'someone limited to some branches: the starting money is the whole business’s',
    async () => {
      const made = await opened();
      expect(await errorOf(() => made.post({ actor: branchAccountant }))).toBe(
        LEDGER_ERRORS.ACCESS_DENIED,
      );
    },
  );

  it.failing(
    'a business whose legal form does not say who owns it',
    async () => {
      const made = await opened({ ownership: null });
      expect(await errorOf(() => made.post())).toBe(
        `${LEDGER_ERRORS.STARTING_MONEY_INVALID} ownership_unknown`,
      );
      expect(await made.stored()).toEqual([]);
    },
  );

  it.failing(
    'a date after the business’s today, by its own clock',
    async () => {
      const made = await opened({ today: '2026-03-09' });
      expect(await errorOf(() => made.post())).toBe(
        `${LEDGER_ERRORS.STARTING_MONEY_INVALID} date_in_future`,
      );
    },
  );

  it.failing(
    'figures the journal rules refuse, leaving nothing behind',
    async () => {
      const made = await opened();
      expect(
        await errorOf(() =>
          made.post({ capital: [capital(IDS.rent, '10.00')], costs: [] }),
        ),
      ).toBe(`${LEDGER_ERRORS.STARTING_MONEY_INVALID} not_a_money_account`);
      expect(await made.stored()).toEqual([]);
      expect(made.audit.events).toEqual([]);
      expect(made.store.announced(SHOP)).toEqual([]);
    },
  );
});
