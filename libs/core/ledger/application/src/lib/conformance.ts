import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
} from '@hk/core/accounts/domain';
import {
  TEST_CONTACT_IDS,
  LEDGER_ERRORS,
  TEST_FOREIGN_CURRENCY,
  TEST_LEDGER_IDS,
  createTestPeriods,
  testIntent,
  testJournalEntry,
  testPeriodId,
  type FiscalYear,
  type JournalEntry,
} from '@hk/core/ledger/domain';
import {
  expectDomainError,
  expectEqual,
  expectTrue,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import { canonicalJournal } from './in-memory';
import type {
  BusinessScope,
  LedgerRepository,
  LedgerUnitOfWork,
  StoredException,
} from './ports';

/**
 * What every storage of a ledger must do, including keeping businesses
 * apart. Each adapter's test file runs these against itself. Every case
 * starts with empty storage.
 *
 * Every name, amount and id here is invented.
 */
export interface LedgerStorageSubject {
  ledger: LedgerRepository;
  unitOfWork: LedgerUnitOfWork;
}

type LedgerCase = ConformanceCase<LedgerStorageSubject>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const TENANT = id(0xf001);
const A: BusinessScope = { tenantId: TENANT, businessId: id(0xb001) };
const B: BusinessScope = { tenantId: TENANT, businessId: id(0xb002) };
/** A business of another account. */
const C: BusinessScope = { tenantId: id(0xf002), businessId: id(0xb003) };

const YEAR: FiscalYear = {
  id: TEST_LEDGER_IDS.fiscalYear,
  startDate: '2026-01-01',
  endDate: '2026-12-31',
};

/** The made-up journal, as journal number `n` of its own event. */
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

const exception = (
  n: number,
  overrides: Partial<StoredException> = {},
): StoredException => ({
  id: id(0xe900 + n),
  eventId: id(0xe100 + n),
  eventType: testIntent().eventType,
  reason: 'role_unheld',
  line: 2,
  subject: 'vat.output',
  intent: testIntent({ eventId: id(0xe100 + n) }),
  status: 'OPEN',
  journalId: null,
  attempts: 1,
  ...overrides,
});

/** Opens 2026 in a business. Period ids are the same in each: a test's own. */
const openYear = (
  { ledger, unitOfWork }: LedgerStorageSubject,
  scope: BusinessScope = A,
): Promise<void> =>
  unitOfWork.tenant(scope, () =>
    ledger.insertFiscalYear(YEAR, createTestPeriods()),
  );

const inA = <T>(
  { unitOfWork }: LedgerStorageSubject,
  action: () => Promise<T>,
): Promise<T> => unitOfWork.tenant(A, action);

/** What every storage does when asked for something it can do. */
export const ledgerRepositoryConformance: readonly LedgerCase[] = [
  {
    name: 'a fiscal year and its periods are read back, by start date',
    run: async (subject) => {
      const { ledger } = subject;
      await inA(subject, async () => {
        expectEqual(await ledger.listFiscalYears(), [], 'years before');
        expectEqual(await ledger.listPeriods(), [], 'periods before');
        await ledger.insertFiscalYear(YEAR, [...createTestPeriods()].reverse());
        expectEqual(await ledger.listFiscalYears(), [YEAR], 'years');
        expectEqual(await ledger.listPeriods(), createTestPeriods(), 'periods');
      });
    },
  },
  {
    name: 'a period’s status is changed, and only that period’s',
    run: async (subject) => {
      await openYear(subject);
      await inA(subject, () =>
        subject.ledger.updatePeriodStatus(testPeriodId(2), 'SOFT_CLOSED'),
      );
      expectEqual(
        await inA(subject, () => subject.ledger.listPeriods()),
        createTestPeriods({ 2: 'SOFT_CLOSED' }),
        'after',
      );
    },
  },
  {
    name: 'a journal is read back whole, with amounts in their shortest form',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      const stored = journal(1, {
        currency: TEST_FOREIGN_CURRENCY,
        exchangeRate: '655.9570',
        documentDate: '2026-03-14',
        lines: [
          {
            accountId: ACCOUNTS.receivables,
            debit: '6559.57',
            credit: '0.00',
            amountTxn: '10.0000',
            branchId: TEST_BRANCH_1,
            contactId: id(0xc1),
            paymentAllocationId: id(0xc9),
            memo: 'Facture é 漢 😀',
          },
          {
            accountId: ACCOUNTS.sales,
            debit: '0',
            credit: '6000.00',
            amountTxn: '-9.1473',
            branchId: TEST_BRANCH_2,
            departmentId: id(0xd1),
            projectId: id(0xd2),
            costCenterId: id(0xd3),
            warehouseId: id(0xd4),
            taxCode: 'T1',
            taxBase: '6000.00',
          },
          {
            accountId: TEST_LEDGER_IDS.rounding,
            debit: '0',
            credit: '559.57',
            amountTxn: '0',
            branchId: TEST_BRANCH_1,
          },
        ],
      });
      await inA(subject, async () => {
        expectEqual(await ledger.findJournal(stored.id), null, 'before');
        await ledger.insertJournal(stored);
        expectEqual(
          await ledger.findJournal(stored.id),
          canonicalJournal(stored),
          'read back',
        );
        expectEqual(
          (await ledger.findJournal(stored.id))?.lines[0]?.debit,
          '6559.57',
          'shortest form',
        );
      });
    },
  },
  {
    name: 'the ledger knows what it holds for an event, and which accounts have postings',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      await inA(subject, async () => {
        expectEqual(await ledger.findEvent(id(0xe101)), null, 'event before');
        expectEqual(
          await ledger.hasPostings(ACCOUNTS.sales),
          false,
          'postings before',
        );
        await ledger.insertJournal(journal(1));
        expectEqual(
          await ledger.findEvent(id(0xe101)),
          { status: 'posted', journalId: id(0xe001) },
          'event after',
        );
        expectEqual(await ledger.hasPostings(ACCOUNTS.sales), true, 'sales');
        expectEqual(await ledger.hasPostings(ACCOUNTS.bank), false, 'bank');
      });
    },
  },
  {
    name: 'a reversal is found from the journal it reverses',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      await inA(subject, async () => {
        await ledger.insertJournal(journal(1));
        expectEqual(await ledger.findReversalOf(id(0xe001)), null, 'before');
        await ledger.insertJournal(journal(2, { reversalOf: id(0xe001) }));
        expectEqual(
          await ledger.findReversalOf(id(0xe001)),
          id(0xe002),
          'after',
        );
        expectEqual(
          (await ledger.findJournal(id(0xe002)))?.reversalOf,
          id(0xe001),
          'on the reversal',
        );
      });
    },
  },
  {
    name: 'journal numbers count up with no gap, each type on its own',
    run: async (subject) => {
      const { ledger } = subject;
      await inA(subject, async () => {
        expectEqual(
          [
            await ledger.nextJournalNumber('SALES'),
            await ledger.nextJournalNumber('SALES'),
            await ledger.nextJournalNumber('GENERAL'),
            await ledger.nextJournalNumber('SALES'),
          ],
          ['SALES-000001', 'SALES-000002', 'GENERAL-000001', 'SALES-000003'],
          'in one unit of work',
        );
      });
      expectEqual(
        await inA(subject, () => subject.ledger.nextJournalNumber('SALES')),
        'SALES-000004',
        'in the next',
      );
    },
  },
  {
    name: 'balances are the sum of the lines, by account, period, branch and currency',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      const sale = journal(1).lines;
      await inA(subject, async () => {
        expectEqual(await ledger.listBalances(), [], 'before');
        await ledger.insertJournal(journal(1));
        await ledger.insertJournal(journal(2));
        // Another period, another branch, another currency: each its own.
        await ledger.insertJournal(
          journal(3, { postingDate: '2026-04-02', periodId: testPeriodId(4) }),
        );
        await ledger.insertJournal(
          journal(4, {
            lines: sale.map((line) => ({ ...line, branchId: TEST_BRANCH_2 })),
          }),
        );
        await ledger.insertJournal(
          journal(5, { currency: TEST_FOREIGN_CURRENCY, exchangeRate: '2' }),
        );
        const balances = await ledger.listBalances();
        expectEqual(balances.length, 8, 'how many');
        expectEqual(
          balances.filter(
            (balance) =>
              balance.accountId === ACCOUNTS.receivables &&
              balance.periodId === testPeriodId(3) &&
              balance.branchId === TEST_BRANCH_1,
          ),
          [
            {
              accountId: ACCOUNTS.receivables,
              periodId: testPeriodId(3),
              branchId: TEST_BRANCH_1,
              currency: 'XTS',
              contactId: TEST_CONTACT_IDS.customer,
              debit: '200',
              credit: '0',
              amountTxn: '200',
            },
            {
              accountId: ACCOUNTS.receivables,
              periodId: testPeriodId(3),
              branchId: TEST_BRANCH_1,
              currency: TEST_FOREIGN_CURRENCY,
              contactId: TEST_CONTACT_IDS.customer,
              debit: '100',
              credit: '0',
              amountTxn: '100',
            },
          ],
          'receivables in March, branch 1',
        );
        expectEqual(await ledger.computeBalances(), balances, 'from the lines');
      });
    },
  },
  {
    name: 'a journal and its reversal leave balances of nothing',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      const sale = journal(1);
      await inA(subject, async () => {
        await ledger.insertJournal(sale);
        await ledger.insertJournal(
          journal(2, {
            reversalOf: sale.id,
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
          (await ledger.listBalances()).map((balance) => [
            balance.debit,
            balance.credit,
            balance.amountTxn,
          ]),
          [
            ['100', '100', '0'],
            ['100', '100', '0'],
          ],
          'both sides, nothing net',
        );
      });
    },
  },
  {
    name: 'stored balances can be replaced, for the rebuild',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      await inA(subject, async () => {
        await ledger.insertJournal(journal(1));
        const right = await ledger.computeBalances();
        const wrong = right.map((balance) => ({ ...balance, debit: '1' }));
        await ledger.replaceBalances(wrong);
        expectEqual(await ledger.listBalances(), wrong, 'replaced');
        expectEqual(await ledger.computeBalances(), right, 'lines untouched');
        await ledger.replaceBalances([]);
        expectEqual(await ledger.listBalances(), [], 'emptied');
      });
    },
  },
  {
    name: 'a posting exception is kept with what its event asked for, and found by its event',
    run: async (subject) => {
      const { ledger } = subject;
      const first = exception(1);
      await inA(subject, async () => {
        expectEqual(await ledger.listOpenExceptions(), [], 'before');
        await ledger.insertException(first);
        await ledger.insertException(exception(2));
        expectEqual(await ledger.findException(first.id), first, 'read back');
        expectEqual(
          await ledger.findEvent(first.eventId),
          { status: 'exception', exceptionId: first.id },
          'by event',
        );
        expectEqual(
          (await ledger.listOpenExceptions()).map((item) => item.id),
          [id(0xe901), id(0xe902)],
          'open ones',
        );
      });
    },
  },
  {
    name: 'a resolved exception leaves the open list, and its event is then its journal’s',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      const first = exception(1);
      await inA(subject, async () => {
        await ledger.insertException(first);
        await ledger.insertJournal(journal(1));
        const resolved: StoredException = {
          ...first,
          reason: 'unbalanced',
          line: null,
          subject: null,
          status: 'RESOLVED',
          journalId: id(0xe001),
          attempts: 3,
        };
        await ledger.updateException(resolved);
        expectEqual(await ledger.findException(first.id), resolved, 'saved');
        expectEqual(await ledger.listOpenExceptions(), [], 'open ones');
        expectEqual(
          await ledger.findEvent(first.eventId),
          { status: 'posted', journalId: id(0xe001) },
          'the event',
        );
      });
    },
  },
  {
    name: 'the calendar and an event can be locked, more than once in a unit of work',
    run: async (subject) => {
      const { ledger } = subject;
      await inA(subject, async () => {
        await ledger.lockCalendar('read');
        await ledger.lockCalendar('write');
        await ledger.lockCalendar('read');
        await ledger.lockEvent(id(0xe101));
        await ledger.lockEvent(id(0xe101));
        expectEqual(await ledger.listPeriods(), [], 'still works');
      });
    },
  },
];

/**
 * What every storage refuses. These are failure paths of the ledger (plan
 * row 3.6): they were written and reviewed before any storage existed.
 */
export const ledgerRepositoryFailureConformance: readonly LedgerCase[] = [
  {
    name: 'a second journal for one event is refused, and adds nothing to the balances',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      await inA(subject, () => ledger.insertJournal(journal(1)));
      const before = await inA(subject, () => ledger.listBalances());
      await expectDomainError(
        () =>
          inA(subject, () =>
            ledger.insertJournal(journal(2, { source: journal(1).source })),
          ),
        LEDGER_ERRORS.EVENT_DUPLICATE,
      );
      await inA(subject, async () => {
        expectEqual(await ledger.findJournal(id(0xe002)), null, 'not stored');
        expectEqual(await ledger.listBalances(), before, 'balances');
      });
    },
  },
  {
    name: 'a second reversal of one journal is refused',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      await inA(subject, async () => {
        await ledger.insertJournal(journal(1));
        await ledger.insertJournal(journal(2, { reversalOf: id(0xe001) }));
      });
      await expectDomainError(
        () =>
          inA(subject, () =>
            ledger.insertJournal(journal(3, { reversalOf: id(0xe001) })),
          ),
        LEDGER_ERRORS.ALREADY_REVERSED,
      );
      expectEqual(
        await inA(subject, () => ledger.findReversalOf(id(0xe001))),
        id(0xe002),
        'the first one',
      );
    },
  },
  {
    name: 'a journal whose debits and credits differ is refused whole',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      const lines = journal(1).lines;
      for (const broken of [
        [lines[0], { ...lines[1], credit: '99.99' }],
        [{ ...lines[0], debit: '100.01' }, lines[1]],
        [lines[0], lines[1], { ...lines[1], credit: '0.01' }],
      ]) {
        await expectDomainError(
          () =>
            inA(subject, () =>
              ledger.insertJournal(
                journal(1, { lines: broken as JournalEntry['lines'] }),
              ),
            ),
          LEDGER_ERRORS.JOURNAL_INVALID,
        );
      }
      await inA(subject, async () => {
        expectEqual(await ledger.findJournal(id(0xe001)), null, 'not stored');
        expectEqual(await ledger.listBalances(), [], 'no balances');
        expectEqual(await ledger.computeBalances(), [], 'no lines');
        expectEqual(
          await ledger.hasPostings(ACCOUNTS.receivables),
          false,
          'no postings',
        );
      });
    },
  },
  {
    name: 'a journal with a line on both sides, on neither, or with a negative amount is refused',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      const lines = journal(1).lines;
      for (const broken of [
        [
          { ...lines[0], debit: '100.00', credit: '100.00' },
          { ...lines[1], debit: '100.00', credit: '100.00' },
        ],
        [lines[0], lines[1], { ...lines[1], debit: '0', credit: '0' }],
        [
          { ...lines[0], debit: '-100.00', credit: '0' },
          { ...lines[1], debit: '0', credit: '-100.00' },
        ],
      ]) {
        await expectDomainError(
          () =>
            inA(subject, () =>
              ledger.insertJournal(
                journal(1, { lines: broken as JournalEntry['lines'] }),
              ),
            ),
          LEDGER_ERRORS.JOURNAL_INVALID,
        );
      }
      expectEqual(
        await inA(subject, () => ledger.listBalances()),
        [],
        'no balances',
      );
    },
  },
  {
    name: 'a journal of fewer than two lines is refused',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      await expectDomainError(
        () =>
          inA(subject, () => ledger.insertJournal(journal(1, { lines: [] }))),
        LEDGER_ERRORS.JOURNAL_INVALID,
      );
    },
  },
  {
    name: 'a journal in a period the business does not have is refused',
    run: async (subject) => {
      const { ledger } = subject;
      // No fiscal year is open.
      await expectDomainError(
        () => inA(subject, () => ledger.insertJournal(journal(1))),
        LEDGER_ERRORS.JOURNAL_INVALID,
      );
      // Another business's period is not this one's.
      await openYear(subject, B);
      await expectDomainError(
        () => inA(subject, () => ledger.insertJournal(journal(1))),
        LEDGER_ERRORS.JOURNAL_INVALID,
      );
    },
  },
  {
    name: 'a reversal of a journal the business does not have is refused',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      await expectDomainError(
        () =>
          inA(subject, () =>
            ledger.insertJournal(journal(2, { reversalOf: id(0xe001) })),
          ),
        LEDGER_ERRORS.JOURNAL_INVALID,
      );
    },
  },
  {
    name: 'a fiscal year that overlaps one the business has is refused whole',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      const other: FiscalYear = {
        id: id(0xd100),
        startDate: '2026-07-01',
        endDate: '2027-06-30',
      };
      await expectDomainError(
        () =>
          inA(subject, () =>
            ledger.insertFiscalYear(
              other,
              createTestPeriods().map((period, index) => ({
                ...period,
                id: id(0xd101 + index),
                fiscalYearId: other.id,
              })),
            ),
          ),
        LEDGER_ERRORS.FISCAL_YEAR_INVALID,
      );
      await inA(subject, async () => {
        expectEqual(await ledger.listFiscalYears(), [YEAR], 'years');
        expectEqual((await ledger.listPeriods()).length, 12, 'periods');
      });
    },
  },
  {
    name: 'a second exception for one event, or one for an event already posted, is refused',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      await inA(subject, async () => {
        await ledger.insertException(exception(1));
        await ledger.insertJournal(journal(2));
      });
      await expectDomainError(
        () =>
          inA(subject, () =>
            ledger.insertException(exception(1, { id: id(0xe999) })),
          ),
        LEDGER_ERRORS.EVENT_DUPLICATE,
      );
      await expectDomainError(
        () => inA(subject, () => ledger.insertException(exception(2))),
        LEDGER_ERRORS.EVENT_DUPLICATE,
      );
      expectEqual(
        (await inA(subject, () => ledger.listOpenExceptions())).length,
        1,
        'still one',
      );
    },
  },
  {
    name: 'an update cannot change which event an exception is for, or what it asked',
    run: async (subject) => {
      const { ledger } = subject;
      const first = exception(1);
      await inA(subject, async () => {
        await ledger.insertException(first);
        await ledger.updateException({
          ...first,
          eventId: id(0xe1ff),
          eventType: 'something.else',
          intent: testIntent({
            eventId: id(0xe1ff),
            documentDate: '2026-09-09',
          }),
          attempts: 2,
        });
        expectEqual(
          await ledger.findException(first.id),
          { ...first, attempts: 2 },
          'only what an update may change',
        );
      });
    },
  },
  {
    name: 'changing a period or an exception that is not there is refused',
    run: async (subject) => {
      const { ledger } = subject;
      await expectDomainError(
        () =>
          inA(subject, () =>
            ledger.updatePeriodStatus(testPeriodId(3), 'CLOSED'),
          ),
        LEDGER_ERRORS.PERIOD_NOT_FOUND,
      );
      await expectDomainError(
        () => inA(subject, () => ledger.updateException(exception(1))),
        LEDGER_ERRORS.EXCEPTION_NOT_FOUND,
      );
    },
  },
  {
    name: 'one business never sees or changes another’s books',
    run: async (subject) => {
      const { ledger, unitOfWork } = subject;
      await openYear(subject);
      await inA(subject, async () => {
        await ledger.insertJournal(journal(1));
        await ledger.insertException(exception(2));
        await ledger.nextJournalNumber('SALES');
      });
      for (const other of [B, C]) {
        await unitOfWork.tenant(other, async () => {
          expectEqual(await ledger.listFiscalYears(), [], 'years');
          expectEqual(await ledger.listPeriods(), [], 'periods');
          expectEqual(await ledger.findJournal(id(0xe001)), null, 'journal');
          expectEqual(await ledger.findEvent(id(0xe101)), null, 'event');
          expectEqual(await ledger.findEvent(id(0xe102)), null, 'exception');
          expectEqual(await ledger.findException(id(0xe902)), null, 'by id');
          expectEqual(await ledger.listOpenExceptions(), [], 'open ones');
          expectEqual(await ledger.listBalances(), [], 'balances');
          expectEqual(await ledger.computeBalances(), [], 'lines');
          expectEqual(
            await ledger.hasPostings(ACCOUNTS.sales),
            false,
            'postings',
          );
          expectEqual(
            await ledger.findReversalOf(id(0xe001)),
            null,
            'reversal',
          );
          // Its numbers start at one, whatever the other has used.
          expectEqual(
            await ledger.nextJournalNumber('SALES'),
            'SALES-000001',
            'numbers',
          );
          // Replacing its balances does not reach the other's.
          await ledger.replaceBalances([]);
        });
        await expectDomainError(
          () =>
            unitOfWork.tenant(other, () =>
              ledger.updatePeriodStatus(testPeriodId(3), 'CLOSED'),
            ),
          LEDGER_ERRORS.PERIOD_NOT_FOUND,
        );
        await expectDomainError(
          () =>
            unitOfWork.tenant(other, () =>
              ledger.updateException(exception(2, { status: 'RESOLVED' })),
            ),
          LEDGER_ERRORS.EXCEPTION_NOT_FOUND,
        );
      }
      await inA(subject, async () => {
        expectEqual((await ledger.listBalances()).length, 2, 'A’s balances');
        expectEqual(
          (await ledger.listOpenExceptions()).length,
          1,
          'A’s exception',
        );
        expectEqual(
          await ledger.listPeriods(),
          createTestPeriods(),
          'A’s periods',
        );
      });
    },
  },
  {
    name: 'a unit of work that fails leaves nothing behind: no journal, no balance, no number used',
    run: async (subject) => {
      const { ledger } = subject;
      await openYear(subject);
      let thrown = false;
      try {
        await inA(subject, async () => {
          await ledger.nextJournalNumber('SALES');
          await ledger.insertJournal(journal(1));
          await ledger.insertException(exception(2));
          await ledger.updatePeriodStatus(testPeriodId(1), 'CLOSED');
          throw new Error('stop');
        });
      } catch {
        thrown = true;
      }
      expectTrue(thrown, 'the failure reaches the caller');
      await inA(subject, async () => {
        expectEqual(await ledger.findJournal(id(0xe001)), null, 'journal');
        expectEqual(await ledger.listBalances(), [], 'balances');
        expectEqual(await ledger.listOpenExceptions(), [], 'exceptions');
        expectEqual(await ledger.listPeriods(), createTestPeriods(), 'periods');
        // The number the failed work took is given again: no gap.
        expectEqual(
          await ledger.nextJournalNumber('SALES'),
          'SALES-000001',
          'number',
        );
      });
    },
  },
  {
    name: 'the ledger cannot be reached outside a unit of work',
    run: async (subject) => {
      const { ledger } = subject;
      // Inside one, the same calls are answered.
      await openYear(subject);
      await inA(subject, async () => {
        await ledger.lockCalendar('read');
        expectEqual((await ledger.listPeriods()).length, 12, 'inside');
      });
      let refused = 0;
      for (const action of [
        () => ledger.listPeriods(),
        () => ledger.findJournal(id(0xe001)),
        () => ledger.insertJournal(journal(1)),
        () => ledger.nextJournalNumber('SALES'),
        () => ledger.listBalances(),
        () => ledger.lockCalendar('read'),
      ]) {
        try {
          await action();
        } catch {
          refused += 1;
        }
      }
      expectEqual(refused, 6, 'refused');
    },
  },
];
