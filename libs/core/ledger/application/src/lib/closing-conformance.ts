import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
} from '@hk/core/accounts/domain';
import {
  TEST_FOREIGN_CURRENCY,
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
 * What every storage of a ledger must do when asked what accounts hold,
 * summed over time. Run by each adapter's test file beside
 * ledgerRepositoryConformance. Every case starts with empty storage.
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

const YEAR: FiscalYear = {
  id: TEST_LEDGER_IDS.fiscalYear,
  startDate: '2026-01-01',
  endDate: '2026-12-31',
};

const journal = (
  n: number,
  overrides: Partial<JournalEntry> = {},
): JournalEntry => {
  const base = testJournalEntry();
  return {
    ...base,
    id: id(0xe000 + n),
    number: `SALES-${String(n).padStart(6, '0')}`,
    source: { ...base.source, eventId: id(0xe100 + n) },
    ...overrides,
  };
};

/**
 * A year with sales of 100 in March, 100 in April for branch 2, and 100 in
 * foreign money in May.
 */
const seed = async ({ ledger, unitOfWork }: LedgerStorageSubject) => {
  const sale = journal(1).lines;
  await unitOfWork.tenant(A, async () => {
    await ledger.insertFiscalYear(YEAR, createTestPeriods());
    await ledger.insertJournal(journal(1));
    await ledger.insertJournal(
      journal(2, {
        postingDate: '2026-04-02',
        periodId: testPeriodId(4),
        lines: sale.map((line) => ({ ...line, branchId: TEST_BRANCH_2 })),
      }),
    );
    await ledger.insertJournal(
      journal(3, {
        postingDate: '2026-05-02',
        periodId: testPeriodId(5),
        currency: TEST_FOREIGN_CURRENCY,
        exchangeRate: '2',
        lines: sale.map((line) => ({
          ...line,
          amountTxn: line.amountTxn.startsWith('-') ? '-50' : '50',
        })),
      }),
    );
    // March again: totals add up over journals and over periods.
    await ledger.insertJournal(
      journal(4, { postingDate: '2026-06-02', periodId: testPeriodId(6) }),
    );
  });
};

const receivable = (
  branchId: string,
  currency: string,
  debit: string,
  amountTxn: string,
) => ({
  accountId: ACCOUNTS.receivables,
  branchId,
  currency,
  debit,
  credit: '0',
  amountTxn,
});

/** What every storage does when asked for something it can do. */
export const ledgerTotalsConformance: readonly LedgerCase[] = [
  {
    name: 'totals are the balances summed over periods, by account, branch and currency',
    run: async (subject) => {
      await seed(subject);
      await subject.unitOfWork.tenant(A, async () => {
        const totals = await subject.ledger.sumBalances({});
        expectEqual(totals.length, 6, 'how many');
        expectEqual(
          totals.filter((total) => total.accountId === ACCOUNTS.receivables),
          [
            // March and June together.
            receivable(TEST_BRANCH_1, 'XTS', '200', '200'),
            receivable(TEST_BRANCH_1, TEST_FOREIGN_CURRENCY, '100', '50'),
            receivable(TEST_BRANCH_2, 'XTS', '100', '100'),
          ],
          'receivables',
        );
      });
    },
  },
  {
    name: 'totals can be asked for one account',
    run: async (subject) => {
      await seed(subject);
      await subject.unitOfWork.tenant(A, async () => {
        const totals = await subject.ledger.sumBalances({
          accountId: ACCOUNTS.sales,
        });
        expectEqual(
          totals.map((total) => [
            total.accountId,
            total.branchId,
            total.currency,
            total.debit,
            total.credit,
            total.amountTxn,
          ]),
          [
            [ACCOUNTS.sales, TEST_BRANCH_1, 'XTS', '0', '200', '-200'],
            [
              ACCOUNTS.sales,
              TEST_BRANCH_1,
              TEST_FOREIGN_CURRENCY,
              '0',
              '100',
              '-50',
            ],
            [ACCOUNTS.sales, TEST_BRANCH_2, 'XTS', '0', '100', '-100'],
          ],
          'sales',
        );
        expectEqual(
          await subject.ledger.sumBalances({ accountId: ACCOUNTS.bank }),
          [],
          'an account with no postings',
        );
      });
    },
  },
  {
    name: 'totals can stop at a date: periods that end after it are left out',
    run: async (subject) => {
      await seed(subject);
      await subject.unitOfWork.tenant(A, async () => {
        const through = (date: string) =>
          subject.ledger.sumBalances({
            accountId: ACCOUNTS.receivables,
            through: date,
          });
        expectEqual(await through('2026-02-28'), [], 'before anything');
        expectEqual(
          await through('2026-03-31'),
          [receivable(TEST_BRANCH_1, 'XTS', '100', '100')],
          'through March',
        );
        // April is not over on the 29th: it is not counted yet.
        expectEqual(
          await through('2026-04-29'),
          [receivable(TEST_BRANCH_1, 'XTS', '100', '100')],
          'during April',
        );
        expectEqual(
          await through('2026-04-30'),
          [
            receivable(TEST_BRANCH_1, 'XTS', '100', '100'),
            receivable(TEST_BRANCH_2, 'XTS', '100', '100'),
          ],
          'through April',
        );
        expectEqual((await through('2026-12-31')).length, 3, 'the year');
      });
    },
  },
  {
    name: 'a journal and its reversal leave a total of nothing net',
    run: async (subject) => {
      const { ledger, unitOfWork } = subject;
      const sale = journal(1);
      await unitOfWork.tenant(A, async () => {
        await ledger.insertFiscalYear(YEAR, createTestPeriods());
        await ledger.insertJournal(sale);
        await ledger.insertJournal(
          journal(2, {
            reversalOf: sale.id,
            postingDate: '2026-04-02',
            periodId: testPeriodId(4),
            lines: sale.lines.map((line) => ({
              ...line,
              debit: line.credit,
              credit: line.debit,
              amountTxn: line.amountTxn.startsWith('-')
                ? line.amountTxn.slice(1)
                : `-${line.amountTxn}`,
            })),
          }),
        );
        expectEqual(
          await ledger.sumBalances({ accountId: ACCOUNTS.receivables }),
          [
            {
              accountId: ACCOUNTS.receivables,
              branchId: TEST_BRANCH_1,
              currency: 'XTS',
              debit: '100',
              credit: '100',
              amountTxn: '0',
            },
          ],
          'both sides, nothing net',
        );
      });
    },
  },
];

/** What every storage keeps apart when asked what accounts hold. */
export const ledgerTotalsFailureConformance: readonly LedgerCase[] = [
  {
    name: 'one business is never given what another’s accounts hold',
    run: async (subject) => {
      await seed(subject);
      for (const other of [B, C]) {
        await subject.unitOfWork.tenant(other, async () => {
          expectEqual(await subject.ledger.sumBalances({}), [], 'all');
          expectEqual(
            await subject.ledger.sumBalances({
              accountId: ACCOUNTS.receivables,
            }),
            [],
            'one account',
          );
        });
      }
      // And its own are all there.
      expectEqual(
        (
          await subject.unitOfWork.tenant(A, () =>
            subject.ledger.sumBalances({}),
          )
        ).length,
        6,
        'A’s',
      );
    },
  },
  {
    name: 'totals cannot be asked for outside a unit of work',
    run: async (subject) => {
      await seed(subject);
      // Inside one, the same question is answered.
      expectEqual(
        (
          await subject.unitOfWork.tenant(A, () =>
            subject.ledger.sumBalances({}),
          )
        ).length,
        6,
        'inside',
      );
      let refused = false;
      try {
        await subject.ledger.sumBalances({});
      } catch {
        refused = true;
      }
      expectEqual(refused, true, 'refused');
    },
  },
  {
    name: 'a unit of work that fails adds nothing to what accounts hold',
    run: async (subject) => {
      await seed(subject);
      const before = await subject.unitOfWork.tenant(A, () =>
        subject.ledger.sumBalances({}),
      );
      try {
        await subject.unitOfWork.tenant(A, async () => {
          await subject.ledger.insertJournal(journal(9));
          throw new Error('stop');
        });
      } catch {
        // The failure is the point.
      }
      expectEqual(
        await subject.unitOfWork.tenant(A, () =>
          subject.ledger.sumBalances({}),
        ),
        before,
        'after',
      );
    },
  },
];
