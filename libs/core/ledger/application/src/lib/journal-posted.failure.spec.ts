import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
  testAccount,
  type Account,
} from '@hk/core/accounts/domain';
import {
  TEST_CONTACT_IDS,
  TEST_FOREIGN_CURRENCY,
  TEST_REVALUATION_CLASSES,
  createTestFxChart,
  testIntent,
  testJournalDraft,
  type JournalEntry,
  type JournalIntent,
  type OpeningBalanceLine,
} from '@hk/core/ledger/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { localizedText } from '@hk/platform/universal';
import { createAccountLedger } from './account-ledger';
import { createContactLedger } from './contact-ledger';
import {
  createFakeLedgerGate,
  createInMemoryLedgerStore,
  createRecordingLedgerAudit,
  createTestChartReader,
  createTestLedgerProfiles,
} from './in-memory';
import { createLedger, type ManualJournalInput } from './ledger';
import { createOpeningBalances } from './opening-balances';
import type { Actor, BusinessScope } from './ports';

/**
 * ⚑ FAILURE-PATH TESTS FOR ANNOUNCING JOURNALS (ADR 0113).
 *
 * Every journal the ledger posts is announced once, through the
 * `LedgerEvents` port, inside the unit of work that stores it: on the server
 * that is `core.journal.posted` on core's outbox. These tests were written
 * and merged before the code, marked `it.failing`. The implementation PR
 * turns each into `it` and changes nothing else here. If a test looks wrong,
 * stop and raise it. Do not edit it to make the code pass.
 *
 * The in-memory store keeps what is announced with the books, so a unit of
 * work that fails takes its announcements with it, as a transaction does
 * on PostgreSQL. Each test also checks that something is announced, so none
 * of them passes while nothing is.
 *
 * Every name, amount and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };
const XXA = TEST_FOREIGN_CURRENCY;
const CUSTOMER = TEST_CONTACT_IDS.customer;
const CAPITAL = id(0x32);
/** The sub-account Receivables gains in a takeover. */
const HEIR = id(0x121);

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };

const chart = (): Account[] => [
  ...createTestFxChart(),
  testAccount({
    id: CAPITAL,
    code: '32',
    name: localizedText('Owner’s capital', 'Compte de l’exploitant'),
    type: 'EQUITY',
    parentId: ACCOUNTS.equity,
  }),
];

/** The chart after Receivables gained its first sub-account. */
const afterTakeover = (): Account[] => {
  const before = chart();
  const receivables = before.find(
    (account) => account.id === ACCOUNTS.receivables,
  ) as Account;
  return [
    ...before.map((account) =>
      account.id === ACCOUNTS.receivables
        ? { ...account, isPostable: false, systemRole: null }
        : account,
    ),
    { ...receivables, id: HEIR, code: '121', parentId: ACCOUNTS.receivables },
  ];
};

const line = (
  accountId: string,
  side: 'debit' | 'credit',
  amount: string,
): OpeningBalanceLine => ({
  accountId,
  debit: side === 'debit' ? amount : '0',
  credit: side === 'credit' ? amount : '0',
  branchId: TEST_BRANCH_1,
});

/** The made-up sale, as an accountant would enter it by hand. */
const manual = (): ManualJournalInput => {
  const draft = testJournalDraft();
  return {
    journalType: 'GENERAL',
    postingDate: draft.postingDate,
    currency: draft.currency,
    exchangeRate: draft.exchangeRate,
    lines: draft.lines,
  };
};

/**
 * A shop with 2026 open, and every service of the ledger that posts a
 * journal, each given the store's events as the server gives it core's
 * outbox.
 */
const world = async () => {
  const store = createInMemoryLedgerStore();
  const audit = createRecordingLedgerAudit();
  const profiles = createTestLedgerProfiles();
  profiles.set({ revaluation: TEST_REVALUATION_CLASSES });
  const chartReader = createTestChartReader(chart());
  const newId = sequentialIds(0x7);
  const parts = {
    ...store,
    chart: chartReader,
    profiles,
    audit,
    gate: createFakeLedgerGate(),
    newId,
  };
  const ledger = createLedger(parts);
  const opening = createOpeningBalances(parts);
  const forChart = createAccountLedger({
    ledger: store.ledger,
    chart: chartReader,
    profiles,
    newId,
    today: () => '2026-03-20',
    events: store.events,
  });
  const forContacts = createContactLedger({
    ledger: store.ledger,
    chart: chartReader,
    profiles,
    newId,
    today: () => '2026-03-20',
    events: store.events,
  });
  for (const scope of [SHOP, DEPOT]) {
    await ledger.openFiscalYear({
      scope,
      actor: owner,
      startDate: '2026-01-01',
    });
  }
  audit.events.length = 0;

  const post = (intent: Partial<JournalIntent> = {}, scope = SHOP) =>
    ledger.postEvent({ scope, intent: testIntent(intent) });
  const postManual = (requestId = 'request-1') =>
    ledger.postManualJournal({
      scope: SHOP,
      actor: owner,
      requestId,
      journal: manual(),
    });
  const inShop = <T>(action: () => Promise<T>): Promise<T> =>
    store.unitOfWork.tenant(SHOP, action);
  /** Every journal the shop's books hold, in the order they were stored. */
  const stored = async (): Promise<JournalEntry[]> =>
    inShop(async () => {
      const all: JournalEntry[] = [];
      for (const announced of store.announced(SHOP)) {
        const found = await store.ledger.findJournal(announced.id);
        if (found) all.push(found);
      }
      return all;
    });
  const numbers = (scope = SHOP) =>
    store.announced(scope).map((journal) => journal.number);

  return {
    store,
    audit,
    profiles,
    chart: chartReader,
    ledger,
    opening,
    forChart,
    forContacts,
    post,
    postManual,
    inShop,
    stored,
    numbers,
  };
};

describe('a journal is announced with core.journal.posted (ADR 0113)', () => {
  it.failing(
    'from a product’s event, once, however often the event is delivered',
    async () => {
      const made = await world();
      const first = await made.post();
      if (first.outcome !== 'posted') throw new Error('not posted');
      for (let delivery = 0; delivery < 3; delivery += 1) {
        expect(await made.post()).toMatchObject({ outcome: 'duplicate' });
      }
      // What is announced is the journal as the books hold it.
      expect(made.store.announced(SHOP)).toEqual([first.journal]);
      expect(await made.stored()).toEqual([first.journal]);
    },
  );

  it.failing(
    'not while the event is a posting exception, and once when it is tried again and posted',
    async () => {
      const made = await world();
      made.profiles.set({ lockDate: '2026-12-31' });
      const failed = await made.post();
      if (failed.outcome !== 'exception') throw new Error('not an exception');
      expect(made.store.announced(SHOP)).toEqual([]);
      // Tried again while the cause remains: still nothing.
      await made.ledger.retryException({
        scope: SHOP,
        actor: owner,
        exceptionId: failed.exceptionId,
      });
      expect(made.store.announced(SHOP)).toEqual([]);

      made.profiles.set({ lockDate: null });
      const retried = await made.ledger.retryException({
        scope: SHOP,
        actor: owner,
        exceptionId: failed.exceptionId,
      });
      if (retried.outcome !== 'posted') throw new Error('not posted');
      expect(made.store.announced(SHOP)).toEqual([retried.journal]);
    },
  );

  it.failing(
    'entered by hand, once though it is sent twice, with where it came from',
    async () => {
      const made = await world();
      const { journal } = await made.postManual();
      expect((await made.postManual()).replayed).toBe(true);
      expect(made.store.announced(SHOP)).toEqual([journal]);
      expect(journal.source).toEqual({
        product: 'core',
        documentType: 'journal.manual',
        documentId: 'request-1',
        eventId: 'request-1',
      });
    },
  );

  it.failing(
    'not when the journal cannot be kept: it goes with the journal, and the next one is announced',
    async () => {
      const made = await world();
      made.audit.record = async () => {
        throw new Error('the audit log is down');
      };
      await expect(made.postManual()).rejects.toThrow('the audit log is down');
      expect(made.store.announced(SHOP)).toEqual([]);

      made.audit.record = async () => undefined;
      const { journal } = await made.postManual();
      expect(journal.number).toBe('GENERAL-000001');
      expect(made.store.announced(SHOP)).toEqual([journal]);
    },
  );

  it.failing(
    'not when the unit of work it was announced in fails after it',
    async () => {
      const made = await world();
      // An account's balance is moved inside the chart's unit of work. When
      // the chart's own change then fails, nothing of it is kept.
      await made.post();
      made.chart.set(afterTakeover());
      await expect(
        made.inShop(async () => {
          await made.forChart.reclassBalance({
            fromAccountId: ACCOUNTS.receivables,
            toAccountId: HEIR,
            actorUserId: owner.userId,
            idempotencyKey: `core:account:${HEIR}:takeover`,
          });
          throw new Error('the chart could not be saved');
        }),
      ).rejects.toThrow('the chart could not be saved');
      expect(made.numbers()).toEqual(['SALES-000001']);

      await made.inShop(() =>
        made.forChart.reclassBalance({
          fromAccountId: ACCOUNTS.receivables,
          toAccountId: HEIR,
          actorUserId: owner.userId,
          idempotencyKey: `core:account:${HEIR}:takeover`,
        }),
      );
      expect(made.store.announced(SHOP)).toHaveLength(2);
      expect(
        made.store.announced(SHOP)[1]?.lines.map((l) => l.accountId),
      ).toEqual(expect.arrayContaining([ACCOUNTS.receivables, HEIR]));
    },
  );

  it.failing(
    'for a reversal, carrying the journal it reverses, once though it is sent twice',
    async () => {
      const made = await world();
      const { journal } = await made.postManual();
      const reverse = () =>
        made.ledger.reverseJournal({
          scope: SHOP,
          actor: owner,
          journalId: journal.id,
          postingDate: '2026-03-31',
          requestId: 'reversal-1',
        });
      const { journal: reversal } = await reverse();
      expect((await reverse()).replayed).toBe(true);
      expect(made.store.announced(SHOP)).toEqual([journal, reversal]);
      expect(reversal.reversalOf).toBe(journal.id);
    },
  );

  it.failing(
    'for each journal of a revaluation, once though it is sent twice',
    async () => {
      const made = await world();
      await made.post({
        currency: XXA,
        exchangeRate: '650',
        lines: [
          { kind: 'line.receivable', amount: '10', contactId: CUSTOMER },
          { kind: 'line.revenue', amount: '10' },
        ],
      });
      const revalue = () =>
        made.ledger.revalue({
          scope: SHOP,
          actor: owner,
          asOf: '2026-03-31',
          rates: { [XXA]: '660' },
          requestId: 'reval-march',
        });
      const { journals } = await revalue();
      expect(journals.length).toBeGreaterThan(0);
      // Sent again, there is nothing left to revalue: nothing more is posted.
      await revalue();
      expect(made.store.announced(SHOP).slice(1)).toEqual(journals);
    },
  );

  it.failing(
    'for opening balances, and for the reversal and journal that replace them',
    async () => {
      const made = await world();
      const post = (amount: string, replaces: string | null) =>
        made.opening.postOpeningBalances({
          scope: SHOP,
          actor: owner,
          asOf: '2026-01-01',
          lines: [
            line(ACCOUNTS.bank, 'debit', amount),
            line(CAPITAL, 'credit', amount),
          ],
          difference: null,
          replaces,
        });
      const first = await post('500.00', null);
      expect(made.store.announced(SHOP)).toEqual([first.journal]);

      const second = await post('650.00', first.journal.id);
      const announced = made.store.announced(SHOP);
      expect(announced).toHaveLength(3);
      expect(announced[1]?.reversalOf).toBe(first.journal.id);
      expect(announced[2]?.id).toBe(second.journal.id);
      expect(
        announced.every((journal) => journal.journalType === 'OPENING'),
      ).toBe(true);
    },
  );

  it.failing('for a contact’s opening balance', async () => {
    const made = await world();
    const posted = await made.inShop(() =>
      made.forContacts.postOpeningBalance({
        contactId: CUSTOMER,
        kind: 'customer',
        collectiveAccountId: null,
        amount: '150.00',
        side: 'owed_to_us',
        offsetAccountId: CAPITAL,
        branchId: TEST_BRANCH_1,
      }),
    );
    const announced = made.store.announced(SHOP);
    expect(announced).toHaveLength(1);
    expect(announced[0]).toMatchObject({
      journalType: 'OPENING',
      id: posted.journalId,
      number: posted.journalNumber,
    });
    // Asked again, it is posted and announced once.
    expect(
      (
        await made.inShop(() =>
          made.forContacts.postOpeningBalance({
            contactId: CUSTOMER,
            kind: 'customer',
            collectiveAccountId: null,
            amount: '150.00',
            side: 'owed_to_us',
            offsetAccountId: CAPITAL,
            branchId: TEST_BRANCH_1,
          }),
        )
      ).replayed,
    ).toBe(true);
    expect(made.store.announced(SHOP)).toHaveLength(1);
  });

  it.failing('in the business that posted it, and no other', async () => {
    const made = await world();
    await made.post();
    await made.post({ eventId: id(0xe102) });
    await made.post({ eventId: id(0xe103) }, DEPOT);
    expect(made.numbers(SHOP)).toEqual(['SALES-000001', 'SALES-000002']);
    expect(made.numbers(DEPOT)).toEqual(['SALES-000001']);
  });

  it.failing('for every journal the books hold, and only those', async () => {
    const made = await world();
    await made.post();
    const { journal } = await made.postManual();
    await made.ledger.reverseJournal({
      scope: SHOP,
      actor: owner,
      journalId: journal.id,
      postingDate: '2026-03-31',
      requestId: 'reversal-1',
    });
    made.profiles.set({ lockDate: '2026-12-31' });
    await made.post({ eventId: id(0xe104) });
    const held = await made.inShop(async () =>
      (
        await made.store.ledger.listJournals({
          from: '2026-01-01',
          to: '2026-12-31',
          limit: 100,
        })
      ).map((summary) => summary.id),
    );
    expect(held).toHaveLength(3);
    expect(
      made.store
        .announced(SHOP)
        .map((entry) => entry.id)
        .sort(),
    ).toEqual([...held].sort());
  });
});
