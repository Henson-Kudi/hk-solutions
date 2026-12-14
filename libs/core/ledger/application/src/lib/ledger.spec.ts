import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
} from '@hk/core/accounts/domain';
import {
  LEDGER_ERRORS,
  testIntent,
  testJournalDraft,
  type Period,
} from '@hk/core/ledger/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { ledgerRepositoryConformance } from './conformance';
import {
  createFakeLedgerGate,
  createInMemoryLedgerStore,
  createRecordingLedgerAudit,
  createTestChartReader,
  createTestLedgerProfiles,
} from './in-memory';
import {
  LEDGER_USE_CASES,
  createLedger,
  type ManualJournalInput,
} from './ledger';
import type { Actor, BusinessScope } from './ports';

/**
 * What the ledger's use cases do when asked for something allowed. The
 * refusals are in ledger.failure.spec.ts.
 *
 * Every name, amount and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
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

const opened = async () => {
  const store = createInMemoryLedgerStore();
  const audit = createRecordingLedgerAudit();
  const profiles = createTestLedgerProfiles();
  const ledger = createLedger({
    ...store,
    chart: createTestChartReader(),
    profiles,
    audit,
    gate: createFakeLedgerGate(),
    newId: sequentialIds(0x7),
  });
  const { fiscalYear, periods } = await ledger.openFiscalYear({
    scope: SHOP,
    actor: owner,
    startDate: '2026-01-01',
  });
  return { store, audit, profiles, ledger, fiscalYear, periods };
};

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

describe('the in-memory storage', () => {
  for (const testCase of ledgerRepositoryConformance) {
    it(testCase.name, () => testCase.run(createInMemoryLedgerStore()));
  }
});

describe('the use cases', () => {
  it('each say whether they run offline, and none does: the books are kept on the server', () => {
    for (const useCase of Object.values(LEDGER_USE_CASES)) {
      expect(useCase.offline).toBe(false);
      expect(useCase.name).toMatch(/^core\.ledger\.[a-z_]+$/);
    }
  });
});

describe('opening a fiscal year', () => {
  it('stores the year and twelve open months, and records it', async () => {
    const made = await opened();
    expect(made.fiscalYear).toMatchObject({
      startDate: '2026-01-01',
      endDate: '2026-12-31',
    });
    expect(
      await made.ledger.listPeriods({ scope: SHOP, actor: accountant }),
    ).toEqual(made.periods);
    expect(made.periods).toHaveLength(12);
    expect(made.audit.events).toEqual([
      {
        scope: SHOP,
        actorUserId: owner.userId,
        action: 'create',
        entityType: 'core.fiscal_year',
        entityId: made.fiscalYear.id,
        details: { startDate: '2026-01-01', endDate: '2026-12-31' },
      },
    ]);
  });

  it('opens the next year after it', async () => {
    const made = await opened();
    const next = await made.ledger.openFiscalYear({
      scope: SHOP,
      actor: owner,
      startDate: '2027-01-01',
    });
    expect(next.fiscalYear.endDate).toBe('2027-12-31');
    expect(
      await made.ledger.listPeriods({ scope: SHOP, actor: owner }),
    ).toHaveLength(24);
  });
});

describe('posting an event', () => {
  it('stores its journal with the next number, and its balances', async () => {
    const made = await opened();
    const result = await made.ledger.postEvent({
      scope: SHOP,
      intent: testIntent(),
    });
    if (result.outcome !== 'posted') throw new Error('not posted');
    expect(result.redirectedFrom).toBeNull();
    expect(result.journal).toMatchObject({
      number: 'SALES-000001',
      status: 'POSTED',
      journalType: 'SALES',
      postingDate: '2026-03-15',
      periodId: (made.periods[2] as Period).id,
      source: {
        product: 'test',
        documentType: 'test.sale',
        eventId: testIntent().eventId,
      },
    });
    // As every storage gives it back: amounts in their shortest form.
    expect(
      result.journal.lines.map((line) => [line.debit, line.credit]),
    ).toEqual([
      ['100', '0'],
      ['0', '100'],
    ]);
    expect(
      await made.ledger.getJournal({
        scope: SHOP,
        actor: accountant,
        journalId: result.journal.id,
      }),
    ).toEqual(result.journal);
    expect(
      (await made.ledger.listBalances({ scope: SHOP, actor: accountant })).map(
        (balance) => [balance.accountId, balance.debit, balance.credit],
      ),
    ).toEqual(
      expect.arrayContaining([
        [ACCOUNTS.receivables, '100', '0'],
        [ACCOUNTS.sales, '0', '100'],
      ]),
    );
    // An event is posted by the system: no person is recorded for it.
    expect(made.audit.events).toHaveLength(1);
  });

  it('numbers each journal type on its own', async () => {
    const made = await opened();
    const post = async (eventId: string, journalType: 'SALES' | 'CASH') => {
      const result = await made.ledger.postEvent({
        scope: SHOP,
        intent: testIntent({ eventId, journalType }),
      });
      return result.outcome === 'posted' ? result.journal.number : null;
    };
    expect([
      await post(id(0xe101), 'SALES'),
      await post(id(0xe102), 'CASH'),
      await post(id(0xe103), 'SALES'),
    ]).toEqual(['SALES-000001', 'CASH-000001', 'SALES-000002']);
  });
});

describe('a journal entered by hand', () => {
  it('is posted, numbered and recorded', async () => {
    const made = await opened();
    const { journal, replayed } = await made.ledger.postManualJournal({
      scope: SHOP,
      actor: accountant,
      requestId: 'request-1',
      journal: manual({ documentDate: '2026-03-10' }),
    });
    expect(replayed).toBe(false);
    expect(journal).toMatchObject({
      number: 'GENERAL-000001',
      postingDate: '2026-03-15',
      documentDate: '2026-03-10',
      source: {
        product: 'core',
        documentType: 'journal.manual',
        documentId: 'request-1',
        eventId: 'request-1',
      },
    });
    expect(made.audit.events.at(-1)).toMatchObject({
      actorUserId: accountant.userId,
      action: 'create',
      entityType: 'core.journal',
      entityId: journal.id,
    });
  });

  it('goes into a period being closed when the person may close periods', async () => {
    const made = await opened();
    for (const month of [1, 2, 3]) {
      await made.ledger.changePeriodStatus({
        scope: SHOP,
        actor: owner,
        periodId: (made.periods[month - 1] as Period).id,
        to: month === 3 ? 'SOFT_CLOSED' : 'CLOSED',
      });
    }
    const { journal } = await made.ledger.postManualJournal({
      scope: SHOP,
      actor: accountant,
      requestId: 'request-1',
      journal: manual(),
    });
    expect(journal.periodId).toBe((made.periods[2] as Period).id);
  });

  it('can be entered, and read, by someone limited to branches when every line is theirs', async () => {
    const made = await opened();
    const bookkeeper: Actor = { ...accountant, branchIds: [TEST_BRANCH_2] };
    const journal = manual();
    journal.lines = journal.lines.map((line) => ({
      ...line,
      branchId: TEST_BRANCH_2,
    }));
    const posted = await made.ledger.postManualJournal({
      scope: SHOP,
      actor: bookkeeper,
      requestId: 'request-1',
      journal,
    });
    expect(
      await made.ledger.getJournal({
        scope: SHOP,
        actor: bookkeeper,
        journalId: posted.journal.id,
      }),
    ).toEqual(posted.journal);
  });
});

describe('reversing a journal', () => {
  it('posts the mirror journal, linked to the one it reverses', async () => {
    const made = await opened();
    const sale = await made.ledger.postEvent({
      scope: SHOP,
      intent: testIntent(),
    });
    if (sale.outcome !== 'posted') throw new Error('not posted');
    const { journal } = await made.ledger.reverseJournal({
      scope: SHOP,
      actor: accountant,
      journalId: sale.journal.id,
      postingDate: '2026-04-02',
      requestId: 'reversal-1',
    });
    expect(journal).toMatchObject({
      number: 'SALES-000002',
      reversalOf: sale.journal.id,
      postingDate: '2026-04-02',
      periodId: (made.periods[3] as Period).id,
      source: { product: 'core', documentType: 'journal.reversal' },
    });
    expect(journal.lines.map((line) => [line.debit, line.credit])).toEqual([
      ['0', '100'],
      ['100', '0'],
    ]);
    expect(made.audit.events.at(-1)?.details).toEqual({
      number: 'SALES-000002',
      journalType: 'SALES',
      postingDate: '2026-04-02',
      reverses: 'SALES-000001',
    });
  });
});

describe('closing and reopening periods', () => {
  it('moves a period through its states, and records each change', async () => {
    const made = await opened();
    const january = (made.periods[0] as Period).id;
    made.audit.events.length = 0;
    const steps: string[] = [];
    for (const to of ['SOFT_CLOSED', 'CLOSED', 'OPEN']) {
      const period = await made.ledger.changePeriodStatus({
        scope: SHOP,
        actor: owner,
        periodId: january,
        to,
      });
      steps.push(period.status);
    }
    expect(steps).toEqual(['SOFT_CLOSED', 'CLOSED', 'OPEN']);
    expect(made.audit.events.map((event) => event.details)).toEqual([
      { startDate: '2026-01-01', from: 'OPEN', to: 'SOFT_CLOSED' },
      { startDate: '2026-01-01', from: 'SOFT_CLOSED', to: 'CLOSED' },
      { startDate: '2026-01-01', from: 'CLOSED', to: 'OPEN' },
    ]);
    expect(
      (await made.ledger.listPeriods({ scope: SHOP, actor: owner }))[0]?.status,
    ).toBe('OPEN');
  });
});

describe('the balances', () => {
  it('agree with the lines from the first journal on', async () => {
    const made = await opened();
    expect(await made.ledger.verifyBalances({ scope: SHOP })).toEqual({
      matches: true,
      differences: [],
    });
    await made.ledger.postEvent({ scope: SHOP, intent: testIntent() });
    expect(await made.ledger.verifyBalances({ scope: SHOP })).toEqual({
      matches: true,
      differences: [],
    });
    expect(await made.ledger.rebuildBalances({ scope: SHOP })).toEqual({
      balances: 2,
    });
  });
});

describe('a closed period, and the step-up that reopens it (ADR 0105)', () => {
  const change = async (
    from: 'OPEN' | 'CLOSED',
    to: string,
    options: { keepClosed?: boolean; stepUpId?: string },
  ) => {
    const made = await opened();
    const asked = {
      scope: SHOP,
      actor: owner,
      periodId: (made.periods[0] as Period).id,
    };
    if (from === 'CLOSED') {
      await made.ledger.changePeriodStatus({ ...asked, to: 'CLOSED' });
    }
    const result = await made.ledger
      .changePeriodStatus({ ...asked, to, ...options })
      .then(
        ({ status }) => status,
        (error) => `${error.kind} ${error.details?.reason}`,
      );
    return { result, details: made.audit.events.at(-1)?.details };
  };

  it('stays closed when it is asked to, whatever it would become', async () => {
    for (const to of ['OPEN', 'SOFT_CLOSED']) {
      const { result, details } = await change('CLOSED', to, {
        keepClosed: true,
      });
      expect(result).toBe('conflict is_closed');
      expect(details).toMatchObject({ to: 'CLOSED' });
    }
  });

  it('does not hold back what reopens nothing', async () => {
    const options = { keepClosed: true };
    expect((await change('CLOSED', 'CLOSED', options)).result).toBe('CLOSED');
    expect((await change('OPEN', 'SOFT_CLOSED', options)).result).toBe(
      'SOFT_CLOSED',
    );
  });

  it('is reopened with the step-up in the trail', async () => {
    const { result, details } = await change('CLOSED', 'OPEN', {
      stepUpId: 'step-up-1',
    });
    expect(result).toBe('OPEN');
    expect(details).toMatchObject({ from: 'CLOSED', stepUpId: 'step-up-1' });
  });
});

describe('listing journals (ADR 0106)', () => {
  const year = { from: '2026-01-01', to: '2026-12-31', limit: 10 };
  const listing = async (actor: Actor, asked: object) => {
    const made = await opened();
    for (const n of [1, 2, 3]) {
      await made.ledger.postManualJournal({
        scope: SHOP,
        actor: owner,
        requestId: `request-${n}`,
        journal: manual(),
      });
    }
    return made.ledger
      .listJournals({ scope: SHOP, actor, ...year, ...asked })
      .then(
        ({ journals, next }) => ({
          numbers: journals.map(({ number }) => Number(number.slice(-6))),
          next,
          last: journals.at(-1),
        }),
        (error) => `${error.code} ${error.details?.reason ?? ''}`.trim(),
      );
  };

  it('says where the next page starts, and when there is none', async () => {
    const first = await listing(accountant, { limit: 2 });
    if (typeof first === 'string') throw new Error(first);
    expect(first.numbers).toEqual([3, 2]);
    expect(first.next).toEqual({
      postingDate: first.last?.postingDate,
      id: first.last?.id,
    });
    expect(
      await listing(accountant, { limit: 2, after: first.next }),
    ).toMatchObject({ numbers: [1], next: null });
    expect(await listing(accountant, { limit: 3 })).toMatchObject({
      numbers: [3, 2, 1],
      next: null,
    });
  });

  it('keeps someone limited to branches to the journals of theirs', async () => {
    const limited = { ...accountant, branchIds: [TEST_BRANCH_2] };
    expect(await listing(limited, {})).toMatchObject({ numbers: [] });
    expect(await listing(limited, { branchId: TEST_BRANCH_1 })).toBe(
      LEDGER_ERRORS.ACCESS_DENIED,
    );
    const theirs = { ...accountant, branchIds: [TEST_BRANCH_1] };
    expect(await listing(theirs, {})).toMatchObject({ numbers: [3, 2, 1] });
  });

  it('is refused without the permission to see journals', async () => {
    const stranger = { ...accountant, permissions: ['reports:view'] };
    expect(await listing(stranger, {})).toBe(LEDGER_ERRORS.ACCESS_DENIED);
  });

  it('refuses what cannot be listed', async () => {
    for (const [asked, reason] of [
      [{ from: '2026-02-30' }, 'date_invalid'],
      [{ after: { postingDate: 'x', id: 'y' } }, 'date_invalid'],
      [{ from: '2026-12-31', to: '2026-01-01' }, 'range_invalid'],
      [{ limit: 0 }, 'limit_invalid'],
      [{ limit: 101 }, 'limit_invalid'],
    ] as const) {
      expect(await listing(owner, asked)).toBe(
        `${LEDGER_ERRORS.REPORT_INVALID} ${reason}`,
      );
    }
  });
});
