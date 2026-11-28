import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
  testChartWith,
} from '@hk/core/accounts/domain';
import { LEDGER_ERRORS } from './errors';
import {
  findJournalIssues,
  validateJournal,
  type JournalDraft,
  type JournalLine,
} from './journal';
import { planFiscalYear, planPeriodStatus } from './periods';
import {
  judgeEvent,
  planPosting,
  type IntentLine,
  type PostingContext,
  type PostingOutcome,
} from './posting';
import { planReversal } from './reversal';
import {
  TEST_FOREIGN_CURRENCY,
  TEST_LEDGER_IDS,
  createTestLedgerChart,
  createTestPeriods,
  testIntent,
  testJournalDraft,
  testJournalEntry,
  testPeriodId,
  testPostingContext,
} from './test-ledger';

/**
 * FAILURE-PATH TESTS FOR THE LEDGER (plan row 3.5). They are written and
 * reviewed before the implementation. Each is marked `it.failing`: Jest
 * reports it as passing only while its body fails, and fails the run if it
 * ever passes by accident. When the implementation lands (row 3.6),
 * `it.failing` becomes `it` and nothing else in a test changes. If a test
 * looks wrong, stop and raise it. Do not edit it to make the code pass.
 *
 * The six failures the plan names are here, each under its own heading: an
 * unbalanced journal, a non-leaf account, a closed period, a branch policy
 * breach, a duplicate event, and rounding. Around them, the other ways a
 * journal, a posting, a period or a reversal can be wrong.
 *
 * Every chart, rule, event and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const context = testPostingContext;

/** The made-up journal with its lines replaced or changed. */
const withLines = (
  change: (lines: JournalLine[]) => JournalLine[],
): JournalDraft => {
  const draft = testJournalDraft();
  return { ...draft, lines: change(draft.lines) };
};

const withLine = (index: number, patch: Partial<JournalLine>): JournalDraft =>
  withLines((lines) =>
    lines.map((line, at) => (at === index ? { ...line, ...patch } : line)),
  );

const kindsOf = (draft: JournalDraft, overrides?: Partial<PostingContext>) =>
  findJournalIssues(draft, context(overrides)).map((issue) => issue.kind);

const codeOf = (
  result: { ok: true } | { ok: false; error: { code: string } },
): string => (result.ok ? 'ok' : result.error.code);

const reasonOf = (result: {
  ok: boolean;
  error?: { details?: Readonly<Record<string, unknown>> };
}): unknown => (result.ok ? 'ok' : result.error?.details?.['reason']);

/** The reason an event was not posted, or "journal" when it was. */
const exceptionOf = (outcome: PostingOutcome): string =>
  outcome.outcome === 'exception' ? outcome.exception.reason : 'journal';

const post = (
  lines: IntentLine[],
  intent: Parameters<typeof testIntent>[0] = {},
  overrides?: Partial<PostingContext>,
): PostingOutcome =>
  planPosting(testIntent({ ...intent, lines }), context(overrides));

describe('the made-up journal', () => {
  it.failing('breaks no rule, so each test below breaks exactly one', () => {
    expect(findJournalIssues(testJournalDraft(), context())).toEqual([]);
    expect(planPosting(testIntent(), context()).outcome).toBe('journal');
  });
});

describe('an unbalanced journal', () => {
  it.failing.each([
    ['debits above credits by the smallest unit', { debit: '100.01' }, 0],
    ['credits above debits by the smallest unit', { credit: '100.01' }, 1],
    ['debits far above credits', { debit: '1000.00' }, 0],
  ])('is refused: %s', (_what, patch, index) => {
    const draft = withLine(index, patch);
    expect(findJournalIssues(draft, context())).toEqual([
      { kind: 'unbalanced', line: null },
    ]);
    const result = validateJournal(draft, context());
    expect(codeOf(result)).toBe(LEDGER_ERRORS.JOURNAL_INVALID);
  });

  it.failing(
    'is refused when it balances in the document’s currency but not in the books',
    () => {
      // The document amounts agree; the amounts that count do not.
      const draft = withLine(1, { credit: '99.00', amountTxn: '-100' });
      expect(kindsOf(draft)).toEqual(['unbalanced']);
    },
  );

  it.failing('is refused when three lines do not add up', () => {
    const draft = withLines(([debit, credit]) => [
      debit as JournalLine,
      { ...(credit as JournalLine), credit: '60.00', amountTxn: '-60' },
      { ...(credit as JournalLine), credit: '39.99', amountTxn: '-39.99' },
    ]);
    expect(kindsOf(draft)).toEqual(['unbalanced']);
  });

  it.failing.each([
    ['no lines', 0],
    ['one line', 1],
  ])('a journal of %s is refused', (_what, count) => {
    const draft = withLines((lines) => lines.slice(0, count));
    expect(kindsOf(draft)).toEqual(['too_few_lines']);
  });

  it.failing.each([
    ['a debit and a credit on one line', { debit: '100.00', credit: '100.00' }],
    ['neither a debit nor a credit', { debit: '0', credit: '0' }],
  ])('a line with %s is refused', (_what, patch) => {
    expect(findJournalIssues(withLine(0, patch), context())).toContainEqual({
      kind: 'one_side_only',
      line: 1,
    });
  });

  it.failing.each([
    ['a negative debit', { debit: '-100.00' }],
    ['a negative credit', { credit: '-5.00' }],
    ['an amount that is not a number', { debit: 'a lot' }],
    ['an amount in exponent form', { debit: '1e2' }],
    ['an empty amount', { debit: '' }],
    ['more decimals than the currency has', { debit: '100.001' }],
    ['a JavaScript number', { debit: 100 as unknown as string }],
    ['a document amount that is not a number', { amountTxn: 'x' }],
    [
      'a document amount of more than four decimals',
      { amountTxn: '100.00001' },
    ],
  ])('a line with %s is refused', (_what, patch) => {
    expect(findJournalIssues(withLine(0, patch), context())).toContainEqual({
      kind: 'amount_invalid',
      line: 1,
    });
  });

  it.failing(
    'a document amount whose sign contradicts the line’s side is refused',
    () => {
      expect(
        findJournalIssues(withLine(0, { amountTxn: '-100' }), context()),
      ).toEqual([{ kind: 'txn_sign', line: 1 }]);
      expect(
        findJournalIssues(withLine(1, { amountTxn: '100' }), context()),
      ).toEqual([{ kind: 'txn_sign', line: 2 }]);
    },
  );
});

describe('a non-leaf account', () => {
  it.failing(
    'takes no journal line: an account with sub-accounts is not posted to',
    () => {
      expect(
        findJournalIssues(withLine(1, { accountId: IDS.expenses }), context()),
      ).toEqual([{ kind: 'account_not_postable', line: 2 }]);
      expect(
        findJournalIssues(withLine(0, { accountId: IDS.assets }), context()),
      ).toEqual([{ kind: 'account_not_postable', line: 1 }]);
    },
  );

  it.failing.each([
    ['an archived account', IDS.oldCosts, 'account_archived'],
    ['an account that is not in the chart', id(0xdead), 'account_not_found'],
    ['an empty account id', '', 'account_not_found'],
  ])('nor does %s', (_what, accountId, kind) => {
    expect(findJournalIssues(withLine(1, { accountId }), context())).toEqual([
      { kind, line: 2 },
    ]);
  });

  it.failing(
    'an account kept in one currency takes no line of a journal in another',
    () => {
      const draft: JournalDraft = {
        ...withLine(0, { accountId: IDS.bank }),
        currency: TEST_FOREIGN_CURRENCY,
        exchangeRate: '1',
      };
      expect(findJournalIssues(draft, context())).toEqual([
        { kind: 'currency_mismatch', line: 1 },
      ]);
    },
  );

  it.failing(
    'the posting engine does not post to a role’s account that has gained sub-accounts',
    () => {
      // The role was left on an account that is now a parent: a chart the
      // rules of core/accounts would never produce, and the engine must still
      // not post to it.
      const chart = testChartWith(IDS.sales, { isPostable: false });
      expect(exceptionOf(planPosting(testIntent(), context({ chart })))).toBe(
        'account_not_postable',
      );
    },
  );
});

describe('a closed period', () => {
  const closing = () =>
    createTestPeriods({ 1: 'CLOSED', 2: 'CLOSED', 3: 'SOFT_CLOSED' });

  it.failing.each([
    [
      'a closed period',
      '2026-02-10',
      2,
      'period_closed',
      LEDGER_ERRORS.PERIOD_CLOSED,
    ],
    [
      'the last day of a closed period',
      '2026-02-28',
      2,
      'period_closed',
      LEDGER_ERRORS.PERIOD_CLOSED,
    ],
    [
      'a period being closed',
      '2026-03-15',
      3,
      'period_soft_closed',
      LEDGER_ERRORS.PERIOD_SOFT_CLOSED,
    ],
  ])(
    'a journal dated in %s is refused',
    (_what, postingDate, month, kind, code) => {
      const draft = testJournalDraft({
        postingDate,
        periodId: testPeriodId(month),
      });
      const periods = closing();
      expect(kindsOf(draft, { periods })).toEqual([kind]);
      expect(codeOf(validateJournal(draft, context({ periods })))).toBe(code);
    },
  );

  it.failing('a closed period refuses an accountant too', () => {
    const draft = testJournalDraft({
      postingDate: '2026-02-10',
      periodId: testPeriodId(2),
    });
    expect(
      kindsOf(draft, { periods: closing(), mayPostToSoftClosed: true }),
    ).toEqual(['period_closed']);
  });

  it.failing.each([
    ['before the first fiscal year', '2025-12-31'],
    ['after the last one', '2027-01-01'],
  ])(
    'a journal dated %s has no period and is refused',
    (_what, postingDate) => {
      const draft = testJournalDraft({ postingDate });
      expect(kindsOf(draft)).toEqual(['period_missing']);
      expect(codeOf(validateJournal(draft, context()))).toBe(
        LEDGER_ERRORS.PERIOD_NOT_FOUND,
      );
    },
  );

  it.failing(
    'a journal naming another period than the one that holds its date is refused',
    () => {
      const draft = testJournalDraft({ periodId: testPeriodId(4) });
      expect(kindsOf(draft)).toEqual(['period_mismatch']);
    },
  );

  it.failing.each([
    ['on the lock date', '2026-03-15'],
    ['after the journal’s date', '2026-03-20'],
  ])(
    'a journal is refused when the lock date is %s, though its period is open',
    (_what, lockDate) => {
      const draft = testJournalDraft();
      expect(kindsOf(draft, { lockDate })).toEqual(['date_locked']);
      expect(codeOf(validateJournal(draft, context({ lockDate })))).toBe(
        LEDGER_ERRORS.DATE_LOCKED,
      );
      // An accountant is held by it as well.
      expect(kindsOf(draft, { lockDate, mayPostToSoftClosed: true })).toEqual([
        'date_locked',
      ]);
    },
  );

  it.failing.each([
    ['not a date', 'soon'],
    ['a day that does not exist', '2026-02-30'],
    ['a date and a time', '2026-03-15T10:00:00Z'],
  ])('a journal whose date is %s is refused', (_what, postingDate) => {
    expect(kindsOf(testJournalDraft({ postingDate }))).toEqual([
      'date_invalid',
    ]);
  });

  describe('for an event', () => {
    it.failing.each([
      ['a closed period', '2026-02-10', 'period_closed'],
      ['a period being closed', '2026-03-15', 'period_soft_closed'],
      ['a date with no period', '2025-12-31', 'period_missing'],
    ])(
      'dated in %s, it becomes a posting exception and no journal',
      (_what, documentDate, reason) => {
        const outcome = planPosting(
          testIntent({ documentDate }),
          context({ periods: closing() }),
        );
        expect(outcome).toEqual({
          outcome: 'exception',
          exception: {
            eventId: testIntent().eventId,
            eventType: testIntent().eventType,
            reason,
            line: null,
            subject: null,
          },
        });
      },
    );

    it.failing(
      'on or before the lock date, it becomes a posting exception',
      () => {
        expect(
          exceptionOf(
            planPosting(testIntent(), context({ lockDate: '2026-03-15' })),
          ),
        ).toBe('date_locked');
      },
    );

    it.failing(
      'is moved to the first open date only when the business has chosen that',
      () => {
        const periods = closing();
        const intent = testIntent({ documentDate: '2026-02-10' });
        expect(
          exceptionOf(
            planPosting(
              intent,
              context({ periods, redirectClosedPeriods: false }),
            ),
          ),
        ).toBe('period_closed');

        const moved = planPosting(
          intent,
          context({ periods, redirectClosedPeriods: true }),
        );
        // February is closed and March is being closed: April is the first
        // period the engine may post into.
        expect(moved).toMatchObject({
          outcome: 'journal',
          redirectedFrom: '2026-02-10',
          journal: {
            postingDate: '2026-04-01',
            periodId: testPeriodId(4),
            // The document keeps its own date.
            documentDate: '2026-02-10',
          },
        });
      },
    );

    it.failing('is never moved before or onto the lock date', () => {
      const moved = planPosting(
        testIntent({ documentDate: '2026-03-10' }),
        context({ lockDate: '2026-03-20', redirectClosedPeriods: true }),
      );
      expect(moved).toMatchObject({
        outcome: 'journal',
        redirectedFrom: '2026-03-10',
        journal: { postingDate: '2026-03-21', periodId: testPeriodId(3) },
      });
    });

    it.failing(
      'stays an exception when no later date is open, or its date has no period',
      () => {
        const allClosed = createTestPeriods(
          Object.fromEntries(
            Array.from({ length: 12 }, (_, month) => [month + 1, 'CLOSED']),
          ),
        );
        expect(
          exceptionOf(
            planPosting(
              testIntent({ documentDate: '2026-02-10' }),
              context({ periods: allClosed, redirectClosedPeriods: true }),
            ),
          ),
        ).toBe('period_closed');
        // A date outside every fiscal year is not moved into one.
        expect(
          exceptionOf(
            planPosting(
              testIntent({ documentDate: '2025-12-31' }),
              context({ redirectClosedPeriods: true }),
            ),
          ),
        ).toBe('period_missing');
      },
    );
  });
});

describe('a branch policy breach', () => {
  it.failing.each([
    ['an account restricted to another branch', IDS.rent],
    ['another branch’s own account', IDS.akwaTill],
  ])('a line of branch 2 on %s is refused', (_what, accountId) => {
    const draft = withLine(0, { accountId, branchId: TEST_BRANCH_2 });
    expect(findJournalIssues(draft, context())).toEqual([
      { kind: 'branch_not_allowed', line: 1 },
    ]);
    expect(codeOf(validateJournal(draft, context()))).toBe(
      LEDGER_ERRORS.JOURNAL_INVALID,
    );
  });

  it.failing(
    'a restriction is judged line by line: one journal can serve two branches',
    () => {
      // Branch 1 may use Rent; the line of branch 2 beside it may not.
      const draft = withLines(([debit, credit]) => [
        {
          ...(debit as JournalLine),
          accountId: IDS.rent,
          debit: '50.00',
          amountTxn: '50',
        },
        {
          ...(debit as JournalLine),
          accountId: IDS.rent,
          debit: '50.00',
          amountTxn: '50',
          branchId: TEST_BRANCH_2,
        },
        credit as JournalLine,
      ]);
      expect(findJournalIssues(draft, context())).toEqual([
        { kind: 'branch_not_allowed', line: 2 },
      ]);
    },
  );

  it.failing.each([
    ['no branch', undefined],
    ['an empty branch', ''],
    ['a blank branch', '  '],
  ])(
    'a line with %s is refused: every line belongs to a branch',
    (_what, branchId) => {
      const draft = withLine(1, { branchId: branchId as unknown as string });
      expect(findJournalIssues(draft, context())).toEqual([
        { kind: 'branch_missing', line: 2 },
      ]);
    },
  );

  it.failing(
    'an event of a branch that may not use the role’s account becomes a posting exception',
    () => {
      const chart = [
        ...testChartWith(IDS.sales, {
          branchPolicy: 'BRANCH_RESTRICTED',
          allowedBranchIds: [TEST_BRANCH_1],
        }),
        ...createTestLedgerChart().filter(
          (account) => account.id === TEST_LEDGER_IDS.rounding,
        ),
      ];
      expect(planPosting(testIntent(), context({ chart })).outcome).toBe(
        'journal',
      );
      expect(
        exceptionOf(
          planPosting(
            testIntent({ branchId: TEST_BRANCH_2 }),
            context({ chart }),
          ),
        ),
      ).toBe('branch_not_allowed');
      // One line of another branch is enough.
      expect(
        exceptionOf(
          planPosting(
            testIntent({
              lines: [
                { kind: 'line.receivable', amount: '100.00' },
                {
                  kind: 'line.revenue',
                  amount: '100.00',
                  branchId: TEST_BRANCH_2,
                },
              ],
            }),
            context({ chart }),
          ),
        ),
      ).toBe('branch_not_allowed');
    },
  );
});

describe('a duplicate event', () => {
  it.failing(
    'is not posted again: the journal it already gave is the answer',
    () => {
      expect(judgeEvent({ status: 'posted', journalId: id(0xe001) })).toEqual({
        action: 'skip',
        journalId: id(0xe001),
      });
    },
  );

  it.failing('is posted when the ledger holds nothing for it', () => {
    expect(judgeEvent(null)).toEqual({ action: 'post' });
  });

  it.failing(
    'is tried again, not posted beside itself, when it ended in an exception',
    () => {
      expect(
        judgeEvent({ status: 'exception', exceptionId: id(0xe901) }),
      ).toEqual({ action: 'retry', exceptionId: id(0xe901) });
    },
  );

  it.failing(
    'gives the same journal each time it is planned: nothing in it depends on when',
    () => {
      const first = planPosting(testIntent(), context());
      const second = planPosting(testIntent(), context());
      expect(second).toEqual(first);
      expect(first).toMatchObject({
        outcome: 'journal',
        journal: { source: { eventId: testIntent().eventId } },
      });
    },
  );
});

describe('rounding', () => {
  /** Debits and credits of a planned journal, as text. */
  const sides = (outcome: PostingOutcome): [string, string][] =>
    outcome.outcome === 'journal'
      ? outcome.journal.lines.map((line) => [line.debit, line.credit])
      : [];

  it.failing(
    'never posts a journal that does not balance to the smallest unit',
    () => {
      // 10.00 in foreign money at 1.005: the debit rounds to 10.05, the
      // three credits to 3.35 + 3.35 + 3.36 = 10.06.
      const outcome = post(
        [
          { kind: 'line.receivable', amount: '10.00' },
          { kind: 'line.revenue', amount: '3.33' },
          { kind: 'line.revenue', amount: '3.33' },
          { kind: 'line.revenue', amount: '3.34' },
        ],
        { currency: TEST_FOREIGN_CURRENCY, exchangeRate: '1.005' },
      );
      expect(outcome).toMatchObject({ outcome: 'journal', rounded: true });
      expect(sides(outcome)).toEqual([
        ['10.05', '0'],
        ['0', '3.35'],
        ['0', '3.35'],
        ['0', '3.36'],
        // The difference, on the side that closes the gap.
        ['0.01', '0'],
      ]);
      if (outcome.outcome !== 'journal') return;
      expect(outcome.journal.lines[4]).toEqual({
        accountId: TEST_LEDGER_IDS.rounding,
        debit: '0.01',
        credit: '0',
        amountTxn: '0',
        branchId: TEST_BRANCH_1,
      });
      expect(findJournalIssues(outcome.journal, context())).toEqual([]);
    },
  );

  it.failing(
    'puts the difference on the credit side when debits are ahead',
    () => {
      // 3.35 + 3.35 + 3.36 = 10.06 of debits against a credit of 10.05.
      const outcome = post(
        [
          { kind: 'line.cash', amount: '3.33' },
          { kind: 'line.cash', amount: '3.33' },
          { kind: 'line.cash', amount: '3.34' },
          { kind: 'line.revenue', amount: '10.00' },
        ],
        { currency: TEST_FOREIGN_CURRENCY, exchangeRate: '1.005' },
      );
      expect(sides(outcome).at(-1)).toEqual(['0', '0.01']);
    },
  );

  it.failing(
    'does not call a real difference rounding: beyond half a unit per line it is an exception',
    () => {
      // Two lines: half a unit each, so 0.01 at most.
      expect(
        post([
          { kind: 'line.receivable', amount: '100.00' },
          { kind: 'line.revenue', amount: '99.99' },
        ]),
      ).toMatchObject({ outcome: 'journal', rounded: true });
      expect(
        exceptionOf(
          post([
            { kind: 'line.receivable', amount: '100.00' },
            { kind: 'line.revenue', amount: '99.98' },
          ]),
        ),
      ).toBe('unbalanced');
      expect(
        exceptionOf(
          post([
            { kind: 'line.receivable', amount: '100.00' },
            { kind: 'line.revenue', amount: '10.00' },
          ]),
        ),
      ).toBe('unbalanced');
    },
  );

  it.failing('adds no rounding line when the amounts agree', () => {
    // 0.1 + 0.2 is exactly 0.3 here: amounts are decimals, never floats.
    const outcome = post([
      { kind: 'line.receivable', amount: '0.3' },
      { kind: 'line.revenue', amount: '0.1' },
      { kind: 'line.revenue', amount: '0.2' },
    ]);
    expect(outcome).toMatchObject({ outcome: 'journal', rounded: false });
    expect(sides(outcome)).toEqual([
      ['0.30', '0'],
      ['0', '0.10'],
      ['0', '0.20'],
    ]);
  });

  it.failing(
    'rounds a half to the even unit unless the pack says otherwise',
    () => {
      const lines: IntentLine[] = [
        { kind: 'line.receivable', amount: '2.345' },
        { kind: 'line.cash', amount: '2.355' },
        { kind: 'line.revenue', amount: '4.70' },
      ];
      expect(sides(post(lines))).toEqual([
        ['2.34', '0'],
        ['2.36', '0'],
        ['0', '4.70'],
      ]);
      expect(sides(post(lines, {}, { rounding: 'HALF_UP' }))).toEqual([
        ['2.35', '0'],
        ['2.36', '0'],
        ['0', '4.70'],
        ['0', '0.01'],
      ]);
    },
  );

  it.failing(
    'becomes an exception when a difference must be posted and no account holds the rounding role',
    () => {
      const chart = createTestLedgerChart().filter(
        (account) => account.id !== TEST_LEDGER_IDS.rounding,
      );
      const outcome = post(
        [
          { kind: 'line.receivable', amount: '100.00' },
          { kind: 'line.revenue', amount: '99.99' },
        ],
        {},
        { chart },
      );
      expect(outcome).toMatchObject({
        outcome: 'exception',
        exception: { reason: 'role_unheld', subject: 'rounding.difference' },
      });
      // With nothing to round, the same chart posts.
      expect(planPosting(testIntent(), context({ chart })).outcome).toBe(
        'journal',
      );
    },
  );

  it.failing(
    'keeps the document amount of each line exact, to four decimals',
    () => {
      const outcome = post(
        [
          { kind: 'line.receivable', amount: '10.0000' },
          { kind: 'line.revenue', amount: '3.3333' },
          { kind: 'line.revenue', amount: '6.6667' },
        ],
        { currency: TEST_FOREIGN_CURRENCY, exchangeRate: '655.957' },
      );
      expect(
        outcome.outcome === 'journal'
          ? outcome.journal.lines.map((line) => line.amountTxn)
          : [],
      ).toEqual(['10', '-3.3333', '-6.6667']);
    },
  );
});

describe('an event the engine cannot post', () => {
  it.failing.each([
    [
      'a kind of line no rule covers',
      [
        { kind: 'line.unknown', amount: '100.00' },
        { kind: 'line.revenue', amount: '100.00' },
      ],
      'rule_missing',
      1,
      'line.unknown',
    ],
    [
      'a kind of line that only another event has a rule for',
      [
        { kind: 'line.receivable', amount: '100.00' },
        { kind: 'line.other', amount: '100.00' },
      ],
      'rule_missing',
      2,
      'line.other',
    ],
    [
      'a rule whose role no account holds',
      [
        { kind: 'line.receivable', amount: '100.00' },
        { kind: 'line.tax', amount: '100.00' },
      ],
      'role_unheld',
      2,
      'vat.output',
    ],
    [
      'a negative amount',
      [
        { kind: 'line.receivable', amount: '-100.00' },
        { kind: 'line.revenue', amount: '-100.00' },
      ],
      'amount_invalid',
      1,
      'line.receivable',
    ],
    [
      'an amount of more than four decimals',
      [
        { kind: 'line.receivable', amount: '100.00001' },
        { kind: 'line.revenue', amount: '100.00' },
      ],
      'amount_invalid',
      1,
      'line.receivable',
    ],
    [
      'an amount that is not a number',
      [
        { kind: 'line.receivable', amount: 'x' },
        { kind: 'line.revenue', amount: '100.00' },
      ],
      'amount_invalid',
      1,
      'line.receivable',
    ],
    [
      'an amount given as a JavaScript number',
      [
        { kind: 'line.receivable', amount: 100 as unknown as string },
        { kind: 'line.revenue', amount: '100.00' },
      ],
      'intent_invalid',
      1,
      null,
    ],
    [
      'a line with no kind',
      [
        { kind: '', amount: '100.00' },
        { kind: 'line.revenue', amount: '100.00' },
      ],
      'intent_invalid',
      1,
      null,
    ],
  ])(
    'with %s, becomes a posting exception that names the line',
    (_what, lines, reason, line, subject) => {
      expect(post(lines as IntentLine[])).toEqual({
        outcome: 'exception',
        exception: {
          eventId: testIntent().eventId,
          eventType: testIntent().eventType,
          reason,
          line,
          subject,
        },
      });
    },
  );

  it.failing(
    'with two rules for one kind of line, is not posted by guessing',
    () => {
      const rules = [
        ...context().rules,
        {
          eventType: testIntent().eventType,
          lineKind: 'line.revenue',
          role: 'income.sales.services',
          side: 'credit' as const,
        },
      ];
      expect(planPosting(testIntent(), context({ rules }))).toMatchObject({
        outcome: 'exception',
        exception: {
          reason: 'rule_ambiguous',
          line: 2,
          subject: 'line.revenue',
        },
      });
    },
  );

  it.failing.each([
    ['no event id', { eventId: '' }],
    ['no event type', { eventType: '' }],
    ['no document', { documentId: '' }],
    ['no branch', { branchId: '' }],
    ['a journal type that does not exist', { journalType: 'MISC' as never }],
    ['lines that are not a list', { lines: 'none' as never }],
  ])('with %s, is refused whole', (_what, intent) => {
    expect(exceptionOf(planPosting(testIntent(intent), context()))).toBe(
      'intent_invalid',
    );
  });

  it.failing.each([
    [
      'a currency that is not a code',
      { currency: 'money' },
      'currency_invalid',
    ],
    [
      'a rate of zero',
      { currency: TEST_FOREIGN_CURRENCY, exchangeRate: '0' },
      'rate_invalid',
    ],
    [
      'a negative rate',
      { currency: TEST_FOREIGN_CURRENCY, exchangeRate: '-2' },
      'rate_invalid',
    ],
    [
      'a rate that is not a number',
      { currency: TEST_FOREIGN_CURRENCY, exchangeRate: 'par' },
      'rate_invalid',
    ],
    [
      'a rate other than 1 in the books’ own currency',
      { exchangeRate: '1.5' },
      'rate_invalid',
    ],
    ['a date that is not one', { documentDate: 'today' }, 'date_invalid'],
    [
      'a posting date that is not one',
      { postingDate: '2026-13-01' },
      'date_invalid',
    ],
  ])('with %s, becomes a posting exception', (_what, intent, reason) => {
    expect(exceptionOf(planPosting(testIntent(intent), context()))).toBe(
      reason,
    );
  });

  it.failing('with nothing but zero amounts, gives no journal', () => {
    expect(
      exceptionOf(
        post([
          { kind: 'line.receivable', amount: '0' },
          { kind: 'line.revenue', amount: '0.00' },
        ]),
      ),
    ).toBe('too_few_lines');
  });

  it.failing(
    'to an account kept in another currency than the document’s',
    () => {
      // The bank account is kept in the books' currency.
      expect(
        exceptionOf(
          post(
            [
              { kind: 'line.bank', amount: '100.00' },
              { kind: 'line.revenue', amount: '100.00' },
            ],
            { currency: TEST_FOREIGN_CURRENCY, exchangeRate: '2' },
          ),
        ),
      ).toBe('currency_mismatch');
    },
  );

  it.failing('never carries an amount in its exception', () => {
    const outcome = post([
      { kind: 'line.receivable', amount: '123456.78' },
      { kind: 'line.revenue', amount: '9.99' },
    ]);
    expect(exceptionOf(outcome)).toBe('unbalanced');
    const written = JSON.stringify(outcome);
    expect(written).not.toContain('123456');
    expect(written).not.toContain('9.99');
  });

  it.failing(
    'copies onto a journal line only the dimensions its rule names',
    () => {
      const outcome = post([
        // The receivable's rule names the contact only.
        {
          kind: 'line.receivable',
          amount: '100.00',
          contactId: id(0xc1),
          departmentId: id(0xd1),
          projectId: id(0xd2),
        },
        // The revenue's rule names the department and the project only.
        {
          kind: 'line.revenue',
          amount: '100.00',
          contactId: id(0xc1),
          departmentId: id(0xd1),
          warehouseId: id(0xd3),
        },
      ]);
      expect(
        outcome.outcome === 'journal' ? outcome.journal.lines : [],
      ).toEqual([
        {
          accountId: IDS.receivables,
          debit: '100.00',
          credit: '0',
          amountTxn: '100',
          branchId: TEST_BRANCH_1,
          contactId: id(0xc1),
        },
        {
          accountId: IDS.sales,
          debit: '0',
          credit: '100.00',
          amountTxn: '-100',
          branchId: TEST_BRANCH_1,
          departmentId: id(0xd1),
        },
      ]);
    },
  );
});

describe('a journal that is malformed', () => {
  it.failing.each([
    [
      'a type that does not exist',
      { journalType: 'MISC' as never },
      'type_unknown',
    ],
    [
      'no event behind it',
      {
        source: {
          product: 'test',
          documentType: 'test.sale',
          documentId: 'x',
          eventId: '',
        },
      },
      'source_invalid',
    ],
    ['no source at all', { source: undefined as never }, 'source_invalid'],
    ['a currency that is not a code', { currency: 'xts' }, 'currency_invalid'],
    ['a rate of zero', { exchangeRate: '0' }, 'rate_invalid'],
    [
      'a rate other than 1 in the books’ own currency',
      { exchangeRate: '2' },
      'rate_invalid',
    ],
    [
      'a document date that is not one',
      { documentDate: '15/03/2026' },
      'date_invalid',
    ],
  ])('with %s, is refused', (_what, patch, kind) => {
    expect(kindsOf(testJournalDraft(patch))).toEqual([kind]);
  });

  it.failing('with a memo longer than a memo may be, is refused', () => {
    expect(
      findJournalIssues(withLine(0, { memo: 'x'.repeat(501) }), context()),
    ).toEqual([{ kind: 'memo_too_long', line: 1 }]);
  });

  it.failing('reports every rule it breaks, with the line each is on', () => {
    const draft = withLines(([debit, credit]) => [
      { ...(debit as JournalLine), accountId: IDS.expenses },
      { ...(credit as JournalLine), credit: '90.00', branchId: '' },
    ]);
    expect(findJournalIssues(draft, context())).toEqual([
      { kind: 'account_not_postable', line: 1 },
      { kind: 'branch_missing', line: 2 },
      { kind: 'unbalanced', line: null },
    ]);
    const result = validateJournal(draft, context());
    expect(result.ok ? null : result.error.details).toEqual({
      kind: 'account_not_postable',
      line: 1,
      count: 3,
    });
  });
});

describe('opening a fiscal year', () => {
  const YEAR = {
    id: TEST_LEDGER_IDS.fiscalYear,
    startDate: '2026-01-01',
    endDate: '2026-12-31',
  };
  let next = 0;
  const newId = () => {
    next += 1;
    return id(0x9000 + next);
  };

  it.failing.each([
    ['in the middle of a month', '2027-01-15', 'not_month_start'],
    ['on a date that is not one', '2027-02-30', 'date_invalid'],
    ['on something that is not text', 20270101, 'date_invalid'],
    ['inside a year that exists', '2026-07-01', 'overlap'],
    ['so that it runs into the year after it', '2025-07-01', 'overlap'],
    ['leaving a gap after the last year', '2027-02-01', 'gap'],
    ['leaving a gap before the first year', '2024-01-01', 'gap'],
  ])('is refused %s', (_what, startDate, reason) => {
    const result = planFiscalYear([YEAR], { startDate, newId });
    expect(codeOf(result)).toBe(LEDGER_ERRORS.FISCAL_YEAR_INVALID);
    expect(reasonOf(result)).toBe(reason);
  });

  it.failing(
    'gives twelve open months that cover the year with no gap and no overlap',
    () => {
      const result = planFiscalYear([YEAR], { startDate: '2027-01-01', newId });
      if (!result.ok) throw result.error;
      const { fiscalYear, periods } = result.value;
      expect(fiscalYear).toMatchObject({
        startDate: '2027-01-01',
        endDate: '2027-12-31',
      });
      expect(
        periods.map((period) => [period.startDate, period.endDate]),
      ).toEqual([
        ['2027-01-01', '2027-01-31'],
        ['2027-02-01', '2027-02-28'],
        ['2027-03-01', '2027-03-31'],
        ['2027-04-01', '2027-04-30'],
        ['2027-05-01', '2027-05-31'],
        ['2027-06-01', '2027-06-30'],
        ['2027-07-01', '2027-07-31'],
        ['2027-08-01', '2027-08-31'],
        ['2027-09-01', '2027-09-30'],
        ['2027-10-01', '2027-10-31'],
        ['2027-11-01', '2027-11-30'],
        ['2027-12-01', '2027-12-31'],
      ]);
      expect(new Set(periods.map((period) => period.status))).toEqual(
        new Set(['OPEN']),
      );
      expect(new Set(periods.map((period) => period.id)).size).toBe(12);
    },
  );

  it.failing('keeps the leap day in a year that has one', () => {
    const result = planFiscalYear([], { startDate: '2028-01-01', newId });
    if (!result.ok) throw result.error;
    expect(result.value.periods[1]?.endDate).toBe('2028-02-29');
  });
});

describe('closing and reopening a period', () => {
  const periods = () =>
    createTestPeriods({ 1: 'CLOSED', 2: 'CLOSED', 3: 'SOFT_CLOSED' });

  it.failing.each([
    [
      'closing a period while an earlier one is open',
      5,
      'CLOSED',
      'earlier_period_open',
    ],
    [
      'closing a period while an earlier one is only being closed',
      4,
      'CLOSED',
      'earlier_period_open',
    ],
    [
      'reopening a period while a later one is closed',
      1,
      'OPEN',
      'later_period_closed',
    ],
    [
      'easing a period while a later one is closed',
      1,
      'SOFT_CLOSED',
      'later_period_closed',
    ],
    ['a status that does not exist', 4, 'LOCKED', 'status_unknown'],
  ])('refuses %s', (_what, month, to, reason) => {
    const result = planPeriodStatus(periods(), testPeriodId(month), to);
    expect(codeOf(result)).toBe(LEDGER_ERRORS.PERIOD_CHANGE_INVALID);
    expect(reasonOf(result)).toBe(reason);
  });

  it.failing('refuses a period that does not exist', () => {
    expect(codeOf(planPeriodStatus(periods(), id(0xdead), 'CLOSED'))).toBe(
      LEDGER_ERRORS.PERIOD_NOT_FOUND,
    );
  });

  it.failing(
    'closes the next period in order, and reopens the last closed one',
    () => {
      const closed = planPeriodStatus(periods(), testPeriodId(3), 'CLOSED');
      expect(closed.ok && closed.value).toMatchObject({
        id: testPeriodId(3),
        status: 'CLOSED',
      });
      const reopened = planPeriodStatus(periods(), testPeriodId(2), 'OPEN');
      expect(reopened.ok && reopened.value.status).toBe('OPEN');
    },
  );
});

describe('reversing a journal', () => {
  const reverse = (
    options: {
      journal?: Parameters<typeof testJournalEntry>[0];
      postingDate?: unknown;
      reversedBy?: string | null;
      eventId?: string;
      context?: Partial<PostingContext>;
    } = {},
  ) =>
    planReversal(
      testJournalEntry(options.journal),
      {
        postingDate: options.postingDate ?? '2026-03-31',
        eventId: options.eventId ?? id(0xe301),
        reversedBy: options.reversedBy ?? null,
      },
      context(options.context),
    );

  it.failing('is refused when the journal has been reversed already', () => {
    expect(codeOf(reverse({ reversedBy: id(0xe002) }))).toBe(
      LEDGER_ERRORS.ALREADY_REVERSED,
    );
  });

  it.failing.each([
    [
      'a journal that is itself a reversal',
      { journal: { reversalOf: id(0xe000) } },
      'is_a_reversal',
    ],
    [
      'a date before the journal’s own',
      { postingDate: '2026-03-14' },
      'before_original',
    ],
    ['a date that is not one', { postingDate: 'yesterday' }, 'date_invalid'],
    ['no request id', { eventId: ' ' }, 'event_missing'],
  ])('is refused for %s', (_what, options, reason) => {
    const result = reverse(options);
    expect(codeOf(result)).toBe(LEDGER_ERRORS.REVERSAL_INVALID);
    expect(reasonOf(result)).toBe(reason);
  });

  it.failing.each([
    [
      'a closed period',
      {
        postingDate: '2026-04-10',
        context: {
          periods: createTestPeriods({
            1: 'CLOSED',
            2: 'CLOSED',
            3: 'CLOSED',
            4: 'CLOSED',
          }),
        },
      },
      LEDGER_ERRORS.PERIOD_CLOSED,
    ],
    [
      'a period being closed, by someone who is not an accountant',
      {
        postingDate: '2026-04-10',
        context: { periods: createTestPeriods({ 4: 'SOFT_CLOSED' }) },
      },
      LEDGER_ERRORS.PERIOD_SOFT_CLOSED,
    ],
    [
      'a locked date',
      { context: { lockDate: '2026-03-31' } },
      LEDGER_ERRORS.DATE_LOCKED,
    ],
    [
      'a date with no period',
      { postingDate: '2027-01-05' },
      LEDGER_ERRORS.PERIOD_NOT_FOUND,
    ],
  ])('is refused when dated in %s', (_what, options, code) => {
    expect(codeOf(reverse(options))).toBe(code);
  });

  it.failing(
    'is refused when one of its accounts can no longer be posted to',
    () => {
      const chart = testChartWith(IDS.receivables, {
        status: 'ARCHIVED',
        isPostable: false,
        systemRole: null,
      });
      const result = reverse({ context: { chart } });
      expect(codeOf(result)).toBe(LEDGER_ERRORS.JOURNAL_INVALID);
      expect(result.ok ? null : result.error.details).toMatchObject({
        kind: 'account_archived',
        line: 1,
      });
    },
  );

  it.failing(
    'puts every line on the other side, and nothing else changes',
    () => {
      const result = reverse({
        journal: {
          lines: [
            {
              accountId: IDS.receivables,
              debit: '100.00',
              credit: '0',
              amountTxn: '100',
              branchId: TEST_BRANCH_1,
              contactId: id(0xc1),
              memo: 'Invoice',
            },
            {
              accountId: IDS.sales,
              debit: '0',
              credit: '100.00',
              amountTxn: '-100',
              branchId: TEST_BRANCH_1,
              taxCode: 'T1',
              taxBase: '100.00',
            },
          ],
        },
      });
      if (!result.ok) throw result.error;
      expect(result.value).toEqual({
        journalType: 'SALES',
        postingDate: '2026-03-31',
        documentDate: '2026-03-15',
        periodId: testPeriodId(3),
        source: {
          product: 'core',
          documentType: 'journal.reversal',
          documentId: TEST_LEDGER_IDS.journal,
          eventId: id(0xe301),
        },
        currency: 'XTS',
        exchangeRate: '1',
        reversalOf: TEST_LEDGER_IDS.journal,
        lines: [
          {
            accountId: IDS.receivables,
            debit: '0',
            credit: '100.00',
            amountTxn: '-100',
            branchId: TEST_BRANCH_1,
            contactId: id(0xc1),
            memo: 'Invoice',
          },
          {
            accountId: IDS.sales,
            debit: '100.00',
            credit: '0',
            amountTxn: '100',
            branchId: TEST_BRANCH_1,
            taxCode: 'T1',
            taxBase: '100.00',
          },
        ],
      });
      expect(findJournalIssues(result.value, context())).toEqual([]);
    },
  );
});
