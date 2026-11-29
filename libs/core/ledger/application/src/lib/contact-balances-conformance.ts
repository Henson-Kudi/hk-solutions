import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
} from '@hk/core/accounts/domain';
import {
  TEST_CONTACT_IDS,
  TEST_LEDGER_IDS,
  createTestPeriods,
  testJournalEntry,
  testPeriodId,
  type FiscalYear,
  type JournalEntry,
} from '@hk/core/ledger/domain';
import { expectEqual, type ConformanceCase } from '@hk/platform/test-kit';
import { Decimal } from '@hk/platform/universal';
import type { LedgerStorageSubject } from './conformance';
import type { BusinessScope } from './ports';

/**
 * What every storage of a ledger must do with the contacts lines name
 * (ADR 0034): each contact's share of an account is a balance of its own,
 * summed across contacts unless each share is asked for. Run by each
 * adapter's test file. Every case starts with empty storage.
 *
 * These are failure-path tests for a money-path change: they were written,
 * reviewed and merged before the implementation.
 *
 * Every name, amount and id here is invented.
 */
type LedgerCase = ConformanceCase<LedgerStorageSubject>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const A: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const CUSTOMER = TEST_CONTACT_IDS.customer;
const OTHER = TEST_CONTACT_IDS.otherCustomer;

const YEAR: FiscalYear = {
  id: TEST_LEDGER_IDS.fiscalYear,
  startDate: '2026-01-01',
  endDate: '2026-12-31',
};

/** A sale of `amount` in March to `contactId`. */
const sale = (n: number, contactId: string, amount: string): JournalEntry => {
  const base = testJournalEntry();
  const [receivable, revenue] = base.lines;
  if (!receivable || !revenue) throw new Error('the made-up journal changed');
  return {
    ...base,
    id: id(0xe000 + n),
    number: `SALES-${String(n).padStart(6, '0')}`,
    source: { ...base.source, eventId: id(0xe100 + n) },
    lines: [
      { ...receivable, contactId, debit: amount, amountTxn: amount },
      { ...revenue, credit: amount, amountTxn: `-${amount}` },
    ],
  };
};

/** Sales of 100 and 30 to one customer and 50 to another, all in March. */
const seed = async ({ ledger, unitOfWork }: LedgerStorageSubject) => {
  await unitOfWork.tenant(A, async () => {
    await ledger.insertFiscalYear(YEAR, createTestPeriods());
    await ledger.insertJournal(sale(1, CUSTOMER, '100'));
    await ledger.insertJournal(sale(2, OTHER, '50'));
    await ledger.insertJournal(sale(3, CUSTOMER, '30'));
  });
};

const receivable = (
  contactId: string | undefined,
  debit: string,
  credit = '0',
) => ({
  accountId: ACCOUNTS.receivables,
  branchId: TEST_BRANCH_1,
  currency: 'XTS',
  ...(contactId === undefined ? {} : { contactId }),
  debit,
  credit,
  amountTxn: Decimal.from(debit).minus(credit).toString(),
});

export const ledgerContactBalancesConformance: readonly LedgerCase[] = [
  {
    name: 'keeps each contact’s share of an account as a balance of its own',
    run: async (subject) => {
      await seed(subject);
      await subject.unitOfWork.tenant(A, async () => {
        const balances = await subject.ledger.listBalances();
        expectEqual(
          balances
            .filter((balance) => balance.accountId === ACCOUNTS.receivables)
            .map((balance) => [balance.contactId ?? null, balance.debit]),
          [
            [CUSTOMER, '130'],
            [OTHER, '50'],
          ],
          'one balance per contact, by contact',
        );
        expectEqual(
          balances
            .filter((balance) => balance.accountId === ACCOUNTS.sales)
            .map((balance) => [balance.periodId, balance.credit]),
          [[testPeriodId(3), '180']],
          'lines that name no contact stay one balance',
        );
        expectEqual(
          Object.keys(
            balances.find((balance) => balance.accountId === ACCOUNTS.sales) ??
              {},
          ).includes('contactId'),
          false,
          'a balance of no contact has no contact, not a null',
        );
        expectEqual(
          await subject.ledger.computeBalances(),
          balances,
          'from the lines',
        );
      });
    },
  },
  {
    name: 'keeps two contacts apart within one journal',
    run: async (subject) => {
      await subject.unitOfWork.tenant(A, async () => {
        await subject.ledger.insertFiscalYear(YEAR, createTestPeriods());
        // One journal, two customers on the same account and branch: a
        // revaluation or a reclass gives such journals.
        const base = sale(1, CUSTOMER, '100');
        const [first, revenue] = base.lines;
        if (!first || !revenue) throw new Error('the made-up journal changed');
        await subject.ledger.insertJournal({
          ...base,
          lines: [
            { ...first, debit: '60', amountTxn: '60' },
            { ...first, contactId: OTHER, debit: '40', amountTxn: '40' },
            revenue,
          ],
        });
        expectEqual(
          (await subject.ledger.listBalances())
            .filter((balance) => balance.accountId === ACCOUNTS.receivables)
            .map((balance) => [balance.contactId ?? null, balance.debit]),
          [
            [CUSTOMER, '60'],
            [OTHER, '40'],
          ],
          'one balance per contact',
        );
        expectEqual(
          await subject.ledger.computeBalances(),
          await subject.ledger.listBalances(),
          'from the lines',
        );
      });
    },
  },
  {
    name: 'sums an account across its contacts unless each share is asked for',
    run: async (subject) => {
      await seed(subject);
      await subject.unitOfWork.tenant(A, async () => {
        expectEqual(
          await subject.ledger.sumBalances({ accountId: ACCOUNTS.receivables }),
          [receivable(undefined, '180')],
          'one total',
        );
        expectEqual(
          await subject.ledger.sumBalances({
            accountId: ACCOUNTS.receivables,
            byContact: true,
          }),
          [receivable(CUSTOMER, '130'), receivable(OTHER, '50')],
          'each contact’s share, by contact',
        );
      });
    },
  },
  {
    name: 'gives the share that names no contact first when each share is asked for',
    run: async (subject) => {
      await seed(subject);
      await subject.unitOfWork.tenant(A, async () => {
        // A sale whose revenue line names the customer too.
        const named = sale(4, CUSTOMER, '20');
        await subject.ledger.insertJournal({
          ...named,
          lines: named.lines.map((line) =>
            line.accountId === ACCOUNTS.sales
              ? { ...line, contactId: CUSTOMER }
              : line,
          ),
        });
        expectEqual(
          (
            await subject.ledger.sumBalances({
              accountId: ACCOUNTS.sales,
              byContact: true,
            })
          ).map((total) => [total.contactId ?? null, total.credit]),
          [
            [null, '180'],
            [CUSTOMER, '20'],
          ],
          'no contact, then each contact',
        );
      });
    },
  },
  {
    name: 'rebuilds each contact’s balances from the lines',
    run: async (subject) => {
      await seed(subject);
      await subject.unitOfWork.tenant(A, async () => {
        const computed = await subject.ledger.computeBalances();
        await subject.ledger.replaceBalances([]);
        await subject.ledger.replaceBalances(computed);
        const rebuilt = await subject.ledger.listBalances();
        expectEqual(rebuilt, computed, 'as they were');
        expectEqual(
          rebuilt
            .filter((balance) => balance.accountId === ACCOUNTS.receivables)
            .map((balance) => balance.contactId ?? null),
          [CUSTOMER, OTHER],
          'each contact’s balance',
        );
      });
    },
  },
  {
    name: 'leaves a contact’s balance at nothing once their sale is reversed',
    run: async (subject) => {
      await seed(subject);
      await subject.unitOfWork.tenant(A, async () => {
        const original = sale(2, OTHER, '50');
        await subject.ledger.insertJournal({
          ...original,
          id: id(0xe009),
          number: 'SALES-000009',
          reversalOf: original.id,
          source: { ...original.source, eventId: id(0xe109) },
          lines: original.lines.map((line) => ({
            ...line,
            debit: line.credit,
            credit: line.debit,
            amountTxn: line.amountTxn.startsWith('-')
              ? line.amountTxn.slice(1)
              : `-${line.amountTxn}`,
          })),
        });
        expectEqual(
          await subject.ledger.sumBalances({
            accountId: ACCOUNTS.receivables,
            byContact: true,
          }),
          [receivable(CUSTOMER, '130'), receivable(OTHER, '50', '50')],
          'the other customer owes nothing',
        );
      });
    },
  },
];
