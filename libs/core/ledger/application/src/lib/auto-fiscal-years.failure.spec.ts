import {
  LEDGER_ERRORS,
  TEST_CONTACT_IDS,
  testIntent,
  testJournalDraft,
  type JournalIntent,
} from '@hk/core/ledger/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import {
  createFakeLedgerGate,
  createInMemoryLedgerStore,
  createRecordingLedgerAudit,
  createTestChartReader,
  createTestLedgerProfiles,
} from './in-memory';
import { createLedger, type ManualJournalInput } from './ledger';
import type { Actor, BusinessScope } from './ports';

/**
 * ⚑ The ledger: a posting opens the fiscal year it is dated in, when that
 * year follows the last one (ADR 0053). The tests of that were written
 * before the code, against the contract on `LedgerOptions.today`. Each is
 * marked `it.failing` until the implementation PR, which turns it into
 * `it` and changes nothing else here.
 *
 * The tests at the end are not: they say what stays as it was, and pass
 * already.
 *
 * The shop's books are the calendar year 2026, and today is 28 December
 * 2026 unless a test says otherwise. Every name, amount and id is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const accountant: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: ['journals:view', 'journals:create', 'journals:reverse'],
};
/** May enter journals, and nothing about periods. */
const bookkeeper: Actor = {
  userId: id(0xa3),
  isOwner: false,
  permissions: ['journals:view', 'journals:create'],
};

const world = async (
  options: { today?: string | null; openYear?: boolean } = {},
) => {
  const store = createInMemoryLedgerStore();
  const audit = createRecordingLedgerAudit();
  let today = options.today === undefined ? '2026-12-28' : options.today;
  const profiles = createTestLedgerProfiles();
  const ledger = createLedger({
    ...store,
    chart: createTestChartReader(),
    profiles,
    audit,
    gate: createFakeLedgerGate(),
    newId: sequentialIds(0x7),
    // With no date today, the ledger is as it was before ADR 0053.
    ...(today === null ? {} : { today: () => today as string }),
  });
  if (options.openYear !== false) {
    await ledger.openFiscalYear({
      scope: SHOP,
      actor: owner,
      startDate: '2026-01-01',
    });
  }
  audit.events.length = 0;
  const years = () =>
    store.unitOfWork.tenant(SHOP, async () =>
      (await store.ledger.listFiscalYears())
        .map((year) => `${year.startDate} to ${year.endDate}`)
        .sort(),
    );
  const periods = () => ledger.listPeriods({ scope: SHOP, actor: owner });
  const postEvent = (intent: Partial<JournalIntent> = {}) =>
    ledger.postEvent({ scope: SHOP, intent: testIntent(intent) });
  const postManual = (
    journal: Partial<ManualJournalInput>,
    actor: Actor = bookkeeper,
    requestId = 'request-1',
  ) => {
    const draft = testJournalDraft();
    return ledger.postManualJournal({
      scope: SHOP,
      actor,
      requestId,
      journal: {
        journalType: 'GENERAL',
        postingDate: draft.postingDate,
        currency: draft.currency,
        exchangeRate: draft.exchangeRate,
        lines: draft.lines,
        ...journal,
      },
    });
  };
  return {
    store,
    audit,
    profiles,
    ledger,
    years,
    periods,
    postEvent,
    postManual,
    setToday: (date: string) => {
      today = date;
    },
  };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

const Y2026 = '2026-01-01 to 2026-12-31';
const Y2027 = '2027-01-01 to 2027-12-31';

describe('an event dated in the year after the last one', () => {
  it.failing('opens the year and is posted into it', async () => {
    const made = await world();
    const posted = await made.postEvent({ documentDate: '2027-01-05' });
    expect(posted).toMatchObject({
      outcome: 'posted',
      journal: { postingDate: '2027-01-05', number: 'SALES-000001' },
      redirectedFrom: null,
    });
    expect(await made.years()).toEqual([Y2026, Y2027]);
    const periods = await made.periods();
    expect(periods).toHaveLength(24);
    const january = periods.find((period) => period.startDate === '2027-01-01');
    expect(january).toMatchObject({
      index: 1,
      endDate: '2027-01-31',
      status: 'OPEN',
    });
    if (posted.outcome !== 'posted') throw new Error('not posted');
    expect(posted.journal.periodId).toBe(january?.id);
    expect(await made.ledger.verifyBalances({ scope: SHOP })).toEqual({
      matches: true,
      differences: [],
    });
    // Nobody did it: the audit trail records what people do.
    expect(made.audit.events).toEqual([]);
  });

  it.failing(
    'goes by the day the event is posted on, when that is not its document’s',
    async () => {
      const made = await world();
      // An invoice of 30 December, posted on 2 January.
      expect(
        await made.postEvent({
          documentDate: '2026-12-30',
          postingDate: '2027-01-02',
        }),
      ).toMatchObject({
        outcome: 'posted',
        journal: { postingDate: '2027-01-02', documentDate: '2026-12-30' },
      });
      expect(await made.years()).toEqual([Y2026, Y2027]);
    },
  );

  it.failing(
    'holds the calendar for writing only to open a year, and before reading it',
    async () => {
      const made = await world();
      const modes: string[] = [];
      const lockCalendar = made.store.ledger.lockCalendar.bind(
        made.store.ledger,
      );
      made.store.ledger.lockCalendar = async (mode) => {
        modes.push(mode);
        return lockCalendar(mode);
      };
      // A date with its period: many may post at once.
      await made.postEvent({ eventId: id(0xe100) });
      expect(modes).toEqual(['read']);
      modes.length = 0;
      // The first posting of 2027 opens it, then posts like any other.
      await made.postEvent({ documentDate: '2027-01-05' });
      expect(modes).toEqual(['write', 'read']);
      modes.length = 0;
      // The next finds the year there.
      await made.postEvent({ eventId: id(0xe102), documentDate: '2027-01-06' });
      expect(modes).toEqual(['read']);
      modes.length = 0;
      // A date nothing is opened for does not hold up the others either.
      await made.postEvent({ eventId: id(0xe103), documentDate: '2030-01-06' });
      expect(modes).toEqual(['read']);
    },
  );

  it.failing('opens it once, however many postings follow', async () => {
    const made = await world();
    await made.postEvent({ documentDate: '2027-01-05' });
    // The same event again, and another one.
    expect(await made.postEvent({ documentDate: '2027-01-05' })).toMatchObject({
      outcome: 'duplicate',
    });
    expect(
      await made.postEvent({ eventId: id(0xe102), documentDate: '2027-06-30' }),
    ).toMatchObject({ outcome: 'posted' });
    expect(await made.years()).toEqual([Y2026, Y2027]);
    expect(await made.periods()).toHaveLength(24);
  });

  it.failing(
    'keeps the year when the event becomes an exception for another reason',
    async () => {
      const made = await world();
      // Nothing says where a tax line goes.
      const failed = await made.postEvent({
        documentDate: '2027-01-05',
        lines: [
          {
            kind: 'line.receivable',
            amount: '50.00',
            contactId: TEST_CONTACT_IDS.customer,
          },
          { kind: 'line.tax', amount: '50.00' },
        ],
      });
      expect(failed.outcome).toBe('exception');
      if (failed.outcome !== 'exception') throw new Error('no exception');
      expect(failed.reason).not.toBe('period_missing');
      expect(await made.years()).toEqual([Y2026, Y2027]);
    },
  );
});

describe('a journal entered by hand, dated in the next year', () => {
  it.failing(
    'opens the year, whoever enters it: no permission about periods is needed',
    async () => {
      const made = await world();
      const { journal } = await made.postManual({ postingDate: '2027-02-10' });
      expect(journal.postingDate).toBe('2027-02-10');
      expect(await made.years()).toEqual([Y2026, Y2027]);
      // The journal is recorded as the bookkeeper's; the year is nobody's.
      expect(
        made.audit.events.map((event) => [event.entityType, event.actorUserId]),
      ).toEqual([['core.journal', bookkeeper.userId]]);
    },
  );

  it.failing('leaves no year behind when the journal is refused', async () => {
    const made = await world();
    // The year can be opened, and the day is still not one to post on:
    // the business has locked its books through June 2027.
    made.profiles.set({ lockDate: '2027-06-30' });
    expect(
      await errorOf(() => made.postManual({ postingDate: '2027-02-10' })),
    ).toBe(LEDGER_ERRORS.DATE_LOCKED);
    expect(await made.years()).toEqual([Y2026]);
    expect(await made.periods()).toHaveLength(12);
    expect(made.audit.events).toEqual([]);
  });
});

describe('a reversal dated in the next year', () => {
  it.failing('opens the year', async () => {
    const made = await world();
    const sale = await made.postEvent();
    if (sale.outcome !== 'posted') throw new Error('not posted');
    const { journal } = await made.ledger.reverseJournal({
      scope: SHOP,
      actor: accountant,
      journalId: sale.journal.id,
      postingDate: '2027-01-03',
      requestId: 'reversal-1',
    });
    expect(journal).toMatchObject({
      postingDate: '2027-01-03',
      reversalOf: sale.journal.id,
    });
    expect(await made.years()).toEqual([Y2026, Y2027]);
  });
});

describe('no further than the fiscal year after today’s', () => {
  it.failing(
    'a date beyond it opens nothing, and is refused as it always was',
    async () => {
      const made = await world();
      // Something in 2027 first, so that the next lines are not true by default.
      await made.postEvent({ eventId: id(0xe100), documentDate: '2027-01-05' });
      expect(
        await made.postEvent({ documentDate: '2028-01-01' }),
      ).toMatchObject({ outcome: 'exception', reason: 'period_missing' });
      expect(
        await errorOf(() => made.postManual({ postingDate: '2062-03-15' })),
      ).toBe(LEDGER_ERRORS.PERIOD_NOT_FOUND);
      expect(await made.years()).toEqual([Y2026, Y2027]);
    },
  );

  it.failing(
    'an exception tried again once today has moved on is posted',
    async () => {
      const made = await world();
      const waiting = await made.postEvent({ documentDate: '2028-01-10' });
      if (waiting.outcome !== 'exception') throw new Error('no exception');
      expect(waiting.reason).toBe('period_missing');
      made.setToday('2027-01-02');
      expect(
        await made.ledger.retryException({
          scope: SHOP,
          actor: owner,
          exceptionId: waiting.exceptionId,
        }),
      ).toMatchObject({
        outcome: 'posted',
        journal: { postingDate: '2028-01-10' },
      });
      expect(await made.years()).toEqual([
        Y2026,
        Y2027,
        '2028-01-01 to 2028-12-31',
      ]);
    },
  );
});

describe('a business that posted nothing for years', () => {
  it.failing('gets every year in between, with no gap', async () => {
    const made = await world({ today: '2029-03-10' });
    expect(await made.postEvent({ documentDate: '2029-03-10' })).toMatchObject({
      outcome: 'posted',
    });
    expect(await made.years()).toEqual([
      Y2026,
      Y2027,
      '2028-01-01 to 2028-12-31',
      '2029-01-01 to 2029-12-31',
    ]);
    expect(await made.periods()).toHaveLength(48);
  });
});

describe('what a posting never opens', () => {
  it.failing('a year before the books began', async () => {
    const made = await world();
    await made.postEvent({ eventId: id(0xe100), documentDate: '2027-01-05' });
    expect(await made.postEvent({ documentDate: '2025-12-31' })).toMatchObject({
      outcome: 'exception',
      reason: 'period_missing',
    });
    expect(await made.years()).toEqual([Y2026, Y2027]);
  });

  it.failing('the first year of a business', async () => {
    const made = await world({ openYear: false });
    expect(await made.postEvent()).toMatchObject({
      outcome: 'exception',
      reason: 'period_missing',
    });
    expect(await made.years()).toEqual([]);
    // Opened by hand, the next one then follows by itself.
    await made.ledger.openFiscalYear({
      scope: SHOP,
      actor: owner,
      startDate: '2026-01-01',
    });
    expect(
      await made.postEvent({ eventId: id(0xe102), documentDate: '2027-01-05' }),
    ).toMatchObject({ outcome: 'posted' });
    expect(await made.years()).toEqual([Y2026, Y2027]);
  });
});

describe('what stays as it was', () => {
  it('a ledger that is not told today’s date opens no year', async () => {
    const made = await world({ today: null });
    expect(await made.postEvent({ documentDate: '2027-01-05' })).toMatchObject({
      outcome: 'exception',
      reason: 'period_missing',
    });
    expect(
      await errorOf(() => made.postManual({ postingDate: '2027-02-10' })),
    ).toBe(LEDGER_ERRORS.PERIOD_NOT_FOUND);
    expect(await made.years()).toEqual([Y2026]);
  });

  it('adding a year by hand still takes the permission', async () => {
    const made = await world();
    expect(
      await errorOf(() =>
        made.ledger.openFiscalYear({
          scope: SHOP,
          actor: bookkeeper,
          startDate: '2027-01-01',
        }),
      ),
    ).toBe(LEDGER_ERRORS.ACCESS_DENIED);
    expect(await made.years()).toEqual([Y2026]);
  });
});
