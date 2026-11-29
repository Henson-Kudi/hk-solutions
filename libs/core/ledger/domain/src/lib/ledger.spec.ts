import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
} from '@hk/core/accounts/domain';
import { Decimal } from '@hk/platform/universal';
import { findJournalIssues, validateJournal } from './journal';
import {
  firstOpenDate,
  judgePostingDate,
  periodFor,
  planFiscalYear,
  planPeriodStatus,
} from './periods';
import { planPosting, type PostingOutcome } from './posting';
import { planReversal } from './reversal';
import {
  TEST_CONTACT_IDS,
  TEST_FOREIGN_CURRENCY,
  TEST_LEDGER_IDS,
  createTestPeriods,
  testIntent,
  testJournalDraft,
  testJournalEntry,
  testPeriodId,
  testPostingContext,
} from './test-ledger';

/**
 * What the ledger's rules allow, and exactly what they produce. The
 * refusals are in ledger.failure.spec.ts.
 *
 * Every chart, rule, event and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const context = testPostingContext;

const journalOf = (outcome: PostingOutcome) => {
  if (outcome.outcome !== 'journal') {
    throw new Error(`expected a journal, got ${outcome.exception.reason}`);
  }
  return outcome.journal;
};

describe('a journal', () => {
  it('is accepted on the first and the last day of an open period', () => {
    for (const postingDate of ['2026-03-01', '2026-03-31']) {
      expect(
        findJournalIssues(testJournalDraft({ postingDate }), context()),
      ).toEqual([]);
    }
  });

  it('is accepted the day after the lock date', () => {
    expect(
      findJournalIssues(
        testJournalDraft(),
        context({ lockDate: '2026-03-14' }),
      ),
    ).toEqual([]);
  });

  it('is accepted in a period being closed when an accountant posts it', () => {
    const periods = createTestPeriods({ 3: 'SOFT_CLOSED' });
    const draft = testJournalDraft();
    expect(
      findJournalIssues(draft, context({ periods, mayPostToSoftClosed: true })),
    ).toEqual([]);
    const result = validateJournal(
      draft,
      context({ periods, mayPostToSoftClosed: true }),
    );
    expect(result.ok && result.value).toBe(draft);
  });

  it('can be in foreign money: the books’ amounts are what must balance', () => {
    const draft = testJournalDraft({
      currency: TEST_FOREIGN_CURRENCY,
      exchangeRate: '655.957',
      lines: [
        {
          accountId: IDS.receivables,
          debit: '6559.57',
          credit: '0',
          amountTxn: '10',
          branchId: TEST_BRANCH_1,
          contactId: TEST_CONTACT_IDS.customer,
        },
        {
          accountId: IDS.sales,
          debit: '0',
          credit: '6559.57',
          amountTxn: '-10',
          branchId: TEST_BRANCH_1,
        },
      ],
    });
    expect(findJournalIssues(draft, context())).toEqual([]);
  });

  it('takes a branch’s line on an account hidden from branches', () => {
    // Hidden means not shown and not chosen, not closed to postings: a
    // branch's sale posts to accounts its staff never see.
    const draft = testJournalDraft();
    draft.lines[1] = {
      ...draft.lines[1],
      accountId: IDS.retained,
      debit: '0',
      credit: '100.00',
      amountTxn: '-100',
      branchId: TEST_BRANCH_2,
    };
    expect(findJournalIssues(draft, context())).toEqual([]);
  });

  it('may carry a document amount of zero, as a rounding line does', () => {
    const draft = testJournalDraft();
    draft.lines = [
      { ...draft.lines[0], debit: '99.99', amountTxn: '99.99' },
      {
        accountId: TEST_LEDGER_IDS.rounding,
        debit: '0.01',
        credit: '0',
        amountTxn: '0',
        branchId: TEST_BRANCH_1,
      },
      draft.lines[1],
    ] as typeof draft.lines;
    expect(findJournalIssues(draft, context())).toEqual([]);
  });
});

describe('the posting engine', () => {
  it('turns a sale into its journal: roles become accounts, kinds become sides', () => {
    expect(planPosting(testIntent(), context())).toEqual({
      outcome: 'journal',
      redirectedFrom: null,
      rounded: false,
      journal: testJournalDraft(),
    });
  });

  it('gives a journal that passes every check a journal passes', () => {
    const journal = journalOf(planPosting(testIntent(), context()));
    expect(findJournalIssues(journal, context())).toEqual([]);
  });

  it('carries each line’s own branch, tax details, allocation and memo', () => {
    const journal = journalOf(
      planPosting(
        testIntent({
          lines: [
            { kind: 'line.cash', amount: '40.00', memo: 'Paid at the till' },
            {
              kind: 'line.receivable',
              amount: '60.00',
              contactId: id(0xc1),
              paymentAllocationId: id(0xc9),
            },
            {
              kind: 'line.revenue',
              amount: '100.00',
              branchId: TEST_BRANCH_2,
              taxCode: 'T1',
              taxBase: '100.00',
              projectId: id(0xd2),
            },
          ],
        }),
        context(),
      ),
    );
    expect(journal.lines).toEqual([
      {
        accountId: IDS.mainTill,
        debit: '40.00',
        credit: '0',
        amountTxn: '40',
        branchId: TEST_BRANCH_1,
        memo: 'Paid at the till',
      },
      {
        accountId: IDS.receivables,
        debit: '60.00',
        credit: '0',
        amountTxn: '60',
        branchId: TEST_BRANCH_1,
        contactId: id(0xc1),
        paymentAllocationId: id(0xc9),
      },
      {
        accountId: IDS.sales,
        debit: '0',
        credit: '100.00',
        amountTxn: '-100',
        branchId: TEST_BRANCH_2,
        projectId: id(0xd2),
        taxCode: 'T1',
        taxBase: '100.00',
      },
    ]);
  });

  it('leaves out a line of nothing', () => {
    const journal = journalOf(
      planPosting(
        testIntent({
          lines: [
            {
              kind: 'line.receivable',
              amount: '100.00',
              contactId: TEST_CONTACT_IDS.customer,
            },
            { kind: 'line.cash', amount: '0' },
            { kind: 'line.revenue', amount: '100.00' },
            // No account holds this role, and it does not matter: the
            // line is nothing.
            { kind: 'line.tax', amount: '0.0000' },
          ],
        }),
        context(),
      ),
    );
    expect(journal.lines).toHaveLength(2);
  });

  it('posts on the posting date when the event gives one, and keeps the document’s date', () => {
    const journal = journalOf(
      planPosting(testIntent({ postingDate: '2026-04-02' }), context()),
    );
    expect(journal).toMatchObject({
      postingDate: '2026-04-02',
      documentDate: '2026-03-15',
      periodId: testPeriodId(4),
    });
  });

  it('converts foreign money at the event’s rate, line by line', () => {
    const journal = journalOf(
      planPosting(
        testIntent({
          currency: TEST_FOREIGN_CURRENCY,
          exchangeRate: '655.957',
          lines: [
            {
              kind: 'line.receivable',
              amount: '10',
              contactId: TEST_CONTACT_IDS.customer,
            },
            { kind: 'line.revenue', amount: '10' },
          ],
        }),
        context(),
      ),
    );
    expect(journal).toMatchObject({
      currency: TEST_FOREIGN_CURRENCY,
      exchangeRate: '655.957',
    });
    expect(
      journal.lines.map((line) => [line.debit, line.credit, line.amountTxn]),
    ).toEqual([
      ['6559.57', '0', '10'],
      ['0', '6559.57', '-10'],
    ]);
  });

  it('rounds to whole units in a currency that has no smaller one', () => {
    // 100.4 and 100.4 become 100 and 100; 200.8 becomes 201.
    const outcome = planPosting(
      testIntent({
        currency: 'JPY',
        lines: [
          {
            kind: 'line.receivable',
            amount: '100.4',
            contactId: TEST_CONTACT_IDS.customer,
          },
          { kind: 'line.cash', amount: '100.4' },
          { kind: 'line.revenue', amount: '200.8' },
        ],
      }),
      context({ functionalCurrency: 'JPY' }),
    );
    expect(
      journalOf(outcome).lines.map((line) => [line.debit, line.credit]),
    ).toEqual([
      ['100', '0'],
      ['100', '0'],
      ['0', '201'],
      ['1', '0'],
    ]);
  });

  it('leaves a line worth less than the smallest unit to the rounding line', () => {
    const outcome = planPosting(
      testIntent({
        lines: [
          {
            kind: 'line.receivable',
            amount: '100.004',
            contactId: TEST_CONTACT_IDS.customer,
          },
          { kind: 'line.revenue', amount: '100.00' },
          { kind: 'line.revenue', amount: '0.004' },
        ],
      }),
      context(),
    );
    expect(outcome).toMatchObject({ outcome: 'journal', rounded: false });
    expect(journalOf(outcome).lines).toHaveLength(2);
  });

  it('moves an event out of a period being closed too, when the business has chosen that', () => {
    const outcome = planPosting(
      testIntent(),
      context({
        periods: createTestPeriods({ 3: 'SOFT_CLOSED' }),
        redirectClosedPeriods: true,
      }),
    );
    expect(outcome).toMatchObject({
      outcome: 'journal',
      redirectedFrom: '2026-03-15',
      journal: { postingDate: '2026-04-01', periodId: testPeriodId(4) },
    });
  });

  it('does not move an event whose date is open', () => {
    expect(
      planPosting(testIntent(), context({ redirectClosedPeriods: true })),
    ).toMatchObject({
      redirectedFrom: null,
      journal: { postingDate: '2026-03-15' },
    });
  });
});

describe('periods', () => {
  const periods = createTestPeriods({ 1: 'CLOSED', 2: 'SOFT_CLOSED' });

  it('finds the period that holds a date, to the day', () => {
    expect(periodFor(periods, '2026-01-31')?.id).toBe(testPeriodId(1));
    expect(periodFor(periods, '2026-02-01')?.id).toBe(testPeriodId(2));
    expect(periodFor(periods, '2026-12-31')?.id).toBe(testPeriodId(12));
    expect(periodFor(periods, '2027-01-01')).toBeUndefined();
  });

  it('says a date in an open period can be posted to', () => {
    expect(
      judgePostingDate('2026-03-15', {
        periods,
        lockDate: '2026-03-14',
        mayPostToSoftClosed: false,
      }),
    ).toEqual({ period: periods[2], block: null });
  });

  it('gives the date itself as the first open one when it is open', () => {
    expect(
      firstOpenDate('2026-03-15', {
        periods,
        lockDate: null,
        mayPostToSoftClosed: false,
      }),
    ).toEqual({ date: '2026-03-15', period: periods[2] });
  });

  it('has no first open date for a date outside every fiscal year, or when nothing later is open', () => {
    const dates = { periods, lockDate: null, mayPostToSoftClosed: false };
    expect(firstOpenDate('2025-12-31', dates)).toBeNull();
    expect(firstOpenDate('2027-01-01', dates)).toBeNull();
    expect(
      firstOpenDate('2026-01-10', { ...dates, lockDate: '2026-12-31' }),
    ).toBeNull();
  });

  it('never gives a first open date before the one asked', () => {
    expect(
      firstOpenDate('2026-06-20', {
        periods,
        lockDate: null,
        mayPostToSoftClosed: false,
      })?.date,
    ).toBe('2026-06-20');
    expect(
      firstOpenDate('2026-02-20', {
        periods,
        lockDate: null,
        mayPostToSoftClosed: false,
      })?.date,
    ).toBe('2026-03-01');
  });

  it('lets an accountant’s first open date be in a period being closed', () => {
    expect(
      firstOpenDate('2026-01-10', {
        periods,
        lockDate: null,
        mayPostToSoftClosed: true,
      }),
    ).toEqual({ date: '2026-02-01', period: periods[1] });
  });

  it('opens a first fiscal year, one starting in any month, and one before the first', () => {
    let next = 0;
    const newId = () => {
      next += 1;
      return id(0x9000 + next);
    };
    const first = planFiscalYear([], { startDate: '2026-07-01', newId });
    if (!first.ok) throw first.error;
    expect(first.value.fiscalYear).toMatchObject({
      startDate: '2026-07-01',
      endDate: '2027-06-30',
    });
    expect(first.value.periods[11]).toMatchObject({
      index: 12,
      startDate: '2027-06-01',
      endDate: '2027-06-30',
      fiscalYearId: first.value.fiscalYear.id,
    });
    const before = planFiscalYear([first.value.fiscalYear], {
      startDate: '2025-07-01',
      newId,
    });
    expect(before.ok && before.value.fiscalYear.endDate).toBe('2026-06-30');
  });

  it('moves a period between open and being closed freely, and changes nothing when asked for what it is', () => {
    const softened = planPeriodStatus(periods, testPeriodId(3), 'SOFT_CLOSED');
    expect(softened.ok && softened.value.status).toBe('SOFT_CLOSED');
    const reopened = planPeriodStatus(periods, testPeriodId(2), 'OPEN');
    expect(reopened.ok && reopened.value.status).toBe('OPEN');
    const same = planPeriodStatus(periods, testPeriodId(1), 'CLOSED');
    expect(same.ok && same.value).toBe(periods[0]);
  });
});

describe('a reversal', () => {
  it('can be dated the same day as the journal it reverses', () => {
    const result = planReversal(
      testJournalEntry(),
      { postingDate: '2026-03-15', eventId: id(0xe301), reversedBy: null },
      context(),
    );
    expect(result.ok && result.value.postingDate).toBe('2026-03-15');
  });

  it('lands in the period of its own date, not of the original’s', () => {
    const result = planReversal(
      testJournalEntry(),
      { postingDate: '2026-05-02', eventId: id(0xe301), reversedBy: null },
      context(),
    );
    expect(result.ok && result.value).toMatchObject({
      periodId: testPeriodId(5),
      documentDate: '2026-03-15',
    });
  });

  it('together with its journal leaves every account as it was', () => {
    const journal = testJournalEntry();
    const result = planReversal(
      journal,
      { postingDate: '2026-03-31', eventId: id(0xe301), reversedBy: null },
      context(),
    );
    if (!result.ok) throw result.error;
    const net = new Map<string, Decimal>();
    for (const line of [...journal.lines, ...result.value.lines]) {
      net.set(
        line.accountId,
        (net.get(line.accountId) ?? Decimal.ZERO)
          .plus(line.debit)
          .minus(line.credit),
      );
    }
    expect([...net.values()].map((value) => value.isZero())).toEqual([
      true,
      true,
    ]);
  });
});
