import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
} from '@hk/core/accounts/domain';
import {
  TEST_LEDGER_IDS,
  createTestPeriods,
  testJournalEntry,
  testPeriodId,
  type FiscalYear,
  type JournalEntry,
} from '@hk/core/ledger/domain';
import { expectEqual, type ConformanceCase } from '@hk/platform/test-kit';
import type { LedgerStorageSubject } from './conformance';
import type { BusinessScope } from './ports';

/**
 * What every storage of a ledger must do when a report reads its lines.
 * Run by each adapter's test file beside ledgerRepositoryConformance.
 * Every case starts with empty storage.
 *
 * Every name, amount and id here is invented.
 */
type LedgerCase = ConformanceCase<LedgerStorageSubject>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const TENANT = id(0xf001);
const A: BusinessScope = { tenantId: TENANT, businessId: id(0xb001) };
const B: BusinessScope = { tenantId: TENANT, businessId: id(0xb002) };
const C: BusinessScope = { tenantId: id(0xf002), businessId: id(0xb003) };
const CONTACT = id(0xc1);

const YEAR: FiscalYear = {
  id: TEST_LEDGER_IDS.fiscalYear,
  startDate: '2026-01-01',
  endDate: '2026-12-31',
};

const journal = (
  n: number,
  postingDate: string,
  overrides: Partial<JournalEntry> = {},
): JournalEntry => {
  const base = testJournalEntry();
  return {
    ...base,
    id: id(0xe000 + n),
    number: `SALES-${String(n).padStart(6, '0')}`,
    postingDate,
    documentDate: postingDate,
    periodId: testPeriodId(Number(postingDate.slice(5, 7))),
    source: {
      ...base.source,
      documentId: id(0xe200 + n),
      eventId: id(0xe100 + n),
    },
    ...overrides,
  };
};

/**
 * Sales of 100 on credit on 15 March, on 31 March for branch 2, and on
 * 1 April with a contact and a memo. Stored in another order than dated.
 */
const seed = async ({ ledger, unitOfWork }: LedgerStorageSubject) => {
  const sale = testJournalEntry().lines;
  await unitOfWork.tenant(A, async () => {
    await ledger.insertFiscalYear(YEAR, createTestPeriods());
    await ledger.insertJournal(
      journal(3, '2026-04-01', {
        lines: [
          { ...sale[0], contactId: CONTACT, memo: 'Invoice 3' },
          { ...sale[1] },
        ] as JournalEntry['lines'],
      }),
    );
    await ledger.insertJournal(journal(1, '2026-03-15'));
    await ledger.insertJournal(
      journal(2, '2026-03-31', {
        lines: sale.map((line) => ({ ...line, branchId: TEST_BRANCH_2 })),
      }),
    );
  });
};

const inA = <T>(
  { unitOfWork }: LedgerStorageSubject,
  action: () => Promise<T>,
): Promise<T> => unitOfWork.tenant(A, action);

const WHOLE_YEAR = { from: '2026-01-01', to: '2026-12-31' };

/** "SALES-000003" is 3. */
const numbersOf = (journals: readonly { number: string }[]): number[] =>
  journals.map((listed) => Number(listed.number.slice(-6)));

export const ledgerReportsConformance: readonly LedgerCase[] = [
  {
    name: 'lines are listed by date, then journal, then place in the journal, with what a report needs',
    run: async (subject) => {
      await seed(subject);
      const lines = await inA(subject, () =>
        subject.ledger.listLines({ from: '2026-01-01', to: '2026-12-31' }),
      );
      expectEqual(
        lines.map((line) => [
          line.postingDate,
          line.journalNumber,
          line.lineNo,
          line.accountId === ACCOUNTS.receivables ? 'receivables' : 'sales',
          line.debit,
          line.credit,
        ]),
        [
          ['2026-03-15', 'SALES-000001', 1, 'receivables', '100', '0'],
          ['2026-03-15', 'SALES-000001', 2, 'sales', '0', '100'],
          ['2026-03-31', 'SALES-000002', 1, 'receivables', '100', '0'],
          ['2026-03-31', 'SALES-000002', 2, 'sales', '0', '100'],
          ['2026-04-01', 'SALES-000003', 1, 'receivables', '100', '0'],
          ['2026-04-01', 'SALES-000003', 2, 'sales', '0', '100'],
        ],
        'in order',
      );
      expectEqual(
        lines[4],
        {
          journalId: id(0xe003),
          journalNumber: 'SALES-000003',
          journalType: 'SALES',
          postingDate: '2026-04-01',
          documentType: 'test.sale',
          documentId: id(0xe203),
          lineNo: 1,
          accountId: ACCOUNTS.receivables,
          debit: '100',
          credit: '0',
          branchId: TEST_BRANCH_1,
          contactId: CONTACT,
          memo: 'Invoice 3',
        },
        'a whole line',
      );
      // A line with no contact and no memo has neither, not nulls. A sales
      // line: a receivable always names its contact (ADR 0034).
      expectEqual(
        Object.keys(lines[1] ?? {}).sort(),
        [
          'accountId',
          'branchId',
          'credit',
          'debit',
          'documentId',
          'documentType',
          'journalId',
          'journalNumber',
          'journalType',
          'lineNo',
          'postingDate',
        ],
        'only what it has',
      );
    },
  },
  {
    name: 'lines are kept to the dates asked, both days included',
    run: async (subject) => {
      await seed(subject);
      const dates = async (from: string, to: string) =>
        (await inA(subject, () => subject.ledger.listLines({ from, to }))).map(
          (line) => line.postingDate,
        );
      expectEqual(
        await dates('2026-03-15', '2026-03-31'),
        ['2026-03-15', '2026-03-15', '2026-03-31', '2026-03-31'],
        'both ends',
      );
      expectEqual(await dates('2026-03-16', '2026-03-30'), [], 'between');
      expectEqual(
        await dates('2026-04-01', '2026-04-01'),
        ['2026-04-01', '2026-04-01'],
        'one day',
      );
    },
  },
  {
    name: 'lines can be kept to one account, to one branch, or to both',
    run: async (subject) => {
      await seed(subject);
      const year = { from: '2026-01-01', to: '2026-12-31' };
      const count = async (filter: { accountId?: string; branchId?: string }) =>
        (
          await inA(subject, () =>
            subject.ledger.listLines({ ...year, ...filter }),
          )
        ).length;
      expectEqual(await count({ accountId: ACCOUNTS.sales }), 3, 'one account');
      expectEqual(await count({ branchId: TEST_BRANCH_2 }), 2, 'one branch');
      expectEqual(
        await count({ accountId: ACCOUNTS.sales, branchId: TEST_BRANCH_2 }),
        1,
        'both',
      );
      expectEqual(await count({ accountId: ACCOUNTS.bank }), 0, 'no postings');
    },
  },
  {
    name: 'what accounts held before a date is the sum of every earlier line, the day itself left out',
    run: async (subject) => {
      await seed(subject);
      const before = (date: string, filter = {}) =>
        inA(subject, () =>
          subject.ledger.sumLinesBefore({ before: date, ...filter }),
        );
      expectEqual(
        await before('2026-03-15'),
        [],
        'the first day is not before',
      );
      expectEqual(
        await before('2026-03-16'),
        [
          { accountId: ACCOUNTS.sales, debit: '0', credit: '100' },
          { accountId: ACCOUNTS.receivables, debit: '100', credit: '0' },
        ],
        'after one sale',
      );
      expectEqual(
        await before('2026-12-31', { accountId: ACCOUNTS.receivables }),
        [{ accountId: ACCOUNTS.receivables, debit: '300', credit: '0' }],
        'one account, all of it',
      );
      expectEqual(
        await before('2026-12-31', {
          accountId: ACCOUNTS.receivables,
          branchId: TEST_BRANCH_2,
        }),
        [{ accountId: ACCOUNTS.receivables, debit: '100', credit: '0' }],
        'one branch',
      );
    },
  },
  {
    name: 'one business is never given another’s lines, nor what its accounts held',
    run: async (subject) => {
      await seed(subject);
      for (const other of [B, C]) {
        await subject.unitOfWork.tenant(other, async () => {
          expectEqual(
            await subject.ledger.listLines({
              from: '2026-01-01',
              to: '2026-12-31',
            }),
            [],
            'lines',
          );
          expectEqual(
            await subject.ledger.sumLinesBefore({ before: '2027-01-01' }),
            [],
            'openings',
          );
        });
      }
    },
  },
  {
    name: 'journals are listed the latest first, with what a list needs',
    run: async (subject) => {
      await seed(subject);
      const listed = await inA(subject, () =>
        subject.ledger.listJournals({ ...WHOLE_YEAR, limit: 10 }),
      );
      expectEqual(numbersOf(listed), [3, 2, 1], 'in order');
      expectEqual(
        listed[0],
        {
          id: id(0xe003),
          number: 'SALES-000003',
          journalType: 'SALES',
          postingDate: '2026-04-01',
          documentDate: '2026-04-01',
          source: {
            product: testJournalEntry().source.product,
            documentType: 'test.sale',
            documentId: id(0xe203),
          },
          currency: testJournalEntry().currency,
          total: '100',
        },
        'a whole one, with no reversal and no lines',
      );
    },
  },
  {
    name: 'journals can be kept to dates, to a type, and to a branch',
    run: async (subject) => {
      await seed(subject);
      const listed = async (filter: object) =>
        numbersOf(
          await inA(subject, () =>
            subject.ledger.listJournals({
              ...WHOLE_YEAR,
              limit: 10,
              ...filter,
            }),
          ),
        );
      expectEqual(
        await listed({ from: '2026-03-15', to: '2026-03-31' }),
        [2, 1],
        'both days included',
      );
      expectEqual(
        await listed({ from: '2026-03-16', to: '2026-03-30' }),
        [],
        'between',
      );
      expectEqual(await listed({ journalType: 'SALES' }), [3, 2, 1], 'a type');
      expectEqual(await listed({ journalType: 'GENERAL' }), [], 'another type');
      expectEqual(await listed({ branchId: TEST_BRANCH_2 }), [2], 'a branch');
    },
  },
  {
    name: 'a journal with a line of another branch is left out for someone limited to branches',
    run: async (subject) => {
      await seed(subject);
      const [debit, credit] = testJournalEntry().lines;
      await inA(subject, () =>
        subject.ledger.insertJournal(
          journal(4, '2026-04-02', {
            lines: [
              { ...debit, branchId: TEST_BRANCH_1 },
              { ...credit, branchId: TEST_BRANCH_2 },
            ] as JournalEntry['lines'],
          }),
        ),
      );
      const listed = async (filter: object) =>
        numbersOf(
          await inA(subject, () =>
            subject.ledger.listJournals({
              ...WHOLE_YEAR,
              limit: 10,
              ...filter,
            }),
          ),
        );
      expectEqual(
        await listed({ withinBranches: [TEST_BRANCH_1] }),
        [3, 1],
        'one branch',
      );
      expectEqual(
        await listed({ withinBranches: [TEST_BRANCH_1, TEST_BRANCH_2] }),
        [4, 3, 2, 1],
        'both',
      );
      expectEqual(await listed({ withinBranches: [] }), [], 'none');
      expectEqual(
        await listed({ branchId: TEST_BRANCH_1 }),
        [4, 3, 1],
        'any line of the branch',
      );
    },
  },
  {
    name: 'journals are read a page at a time, also within one day',
    run: async (subject) => {
      await seed(subject);
      await inA(subject, async () => {
        await subject.ledger.insertJournal(journal(5, '2026-03-31'));
        await subject.ledger.insertJournal(journal(4, '2026-03-31'));
      });
      const seen: number[] = [];
      let after: { postingDate: string; id: string } | undefined;
      for (let page = 0; page < 10; page += 1) {
        const listed = await inA(subject, () =>
          subject.ledger.listJournals({
            ...WHOLE_YEAR,
            limit: 2,
            ...(after === undefined ? {} : { after }),
          }),
        );
        seen.push(...numbersOf(listed));
        const last = listed.at(-1);
        if (!last) break;
        after = { postingDate: last.postingDate, id: last.id };
      }
      expectEqual(seen, [3, 5, 4, 2, 1], 'each once');
    },
  },
  {
    name: 'journals are listed for their own business only, inside a unit of work',
    run: async (subject) => {
      await seed(subject);
      const all = () =>
        subject.ledger.listJournals({ ...WHOLE_YEAR, limit: 10 });
      for (const other of [B, C]) {
        expectEqual(
          await subject.unitOfWork.tenant(other, all),
          [],
          'another business',
        );
      }
      const outside = await all().then(
        () => 'listed',
        () => 'refused',
      );
      expectEqual(outside, 'refused', 'outside');
    },
  },
  {
    name: 'lines cannot be read outside a unit of work',
    run: async (subject) => {
      await seed(subject);
      // Inside one, the same questions are answered.
      expectEqual(
        (
          await inA(subject, () =>
            subject.ledger.listLines({ from: '2026-01-01', to: '2026-12-31' }),
          )
        ).length,
        6,
        'inside',
      );
      let refused = 0;
      for (const action of [
        () =>
          subject.ledger.listLines({ from: '2026-01-01', to: '2026-12-31' }),
        () => subject.ledger.sumLinesBefore({ before: '2027-01-01' }),
      ]) {
        try {
          await action();
        } catch {
          refused += 1;
        }
      }
      expectEqual(refused, 2, 'refused');
    },
  },
];
