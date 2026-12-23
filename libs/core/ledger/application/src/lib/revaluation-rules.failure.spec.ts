import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
} from '@hk/core/accounts/domain';
import {
  TEST_CONTACT_IDS,
  TEST_CONVERSION_CLASSES,
  TEST_CONVERSION_IDS as CD,
  TEST_FOREIGN_CURRENCY,
  TEST_FX_IDS as FX,
  createTestConversionChart,
  testIntent,
} from '@hk/core/ledger/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { Decimal } from '@hk/platform/universal';
import {
  createFakeLedgerGate,
  createInMemoryLedgerStore,
  createRecordingLedgerAudit,
  createTestChartReader,
  createTestLedgerProfiles,
} from './in-memory';
import { createLedger } from './ledger';
import type { Actor, BusinessScope } from './ports';

/**
 * ⚑ FAILURE-PATH TESTS FOR ADR 0118, through the `revalue` use case:
 * revaluing by the country's rules, the reversal of what is owed the next
 * day, and what is left out. Written and merged before the implementation,
 * marked `it.failing`. The implementation PR turns each into `it` and
 * changes nothing else in a test. If a test looks wrong, stop and raise it.
 * Do not edit it to make the code pass.
 *
 * The business here keeps its books by made-up SYSCOHADA-like rules
 * (TEST_CONVERSION_CLASSES). Every name, amount, rate and id is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const XXA = TEST_FOREIGN_CURRENCY;

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const accountant: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: ['journals:view', 'journals:create', 'periods:view'],
};

/**
 * A shop that sold 10 on credit at 650 and holds 4 at 650 in its foreign
 * bank. With `loan`, it has also borrowed 20 at 650.
 */
const shop = async (options: { loan?: boolean } = {}) => {
  const store = createInMemoryLedgerStore();
  const audit = createRecordingLedgerAudit();
  const profiles = createTestLedgerProfiles();
  profiles.set({ revaluation: TEST_CONVERSION_CLASSES });
  const chart = createTestChartReader(createTestConversionChart());
  const ledger = createLedger({
    ...store,
    chart,
    profiles,
    audit,
    gate: createFakeLedgerGate(),
    newId: sequentialIds(0x7),
  });
  await ledger.openFiscalYear({
    scope: SHOP,
    actor: owner,
    startDate: '2026-01-01',
  });
  await ledger.postEvent({
    scope: SHOP,
    intent: testIntent({
      currency: XXA,
      exchangeRate: '650',
      lines: [
        {
          kind: 'line.receivable',
          amount: '10',
          contactId: TEST_CONTACT_IDS.customer,
        },
        { kind: 'line.revenue', amount: '10' },
      ],
    }),
  });
  const manual = (
    requestId: string,
    lines: {
      accountId: string;
      debit: string;
      credit: string;
      amountTxn: string;
    }[],
  ) =>
    ledger.postManualJournal({
      scope: SHOP,
      actor: owner,
      requestId,
      journal: {
        journalType: 'BANK',
        postingDate: '2026-03-10',
        currency: XXA,
        exchangeRate: '650',
        lines: lines.map((entry) => ({ ...entry, branchId: TEST_BRANCH_1 })),
      },
    });
  await manual('deposit-1', [
    {
      accountId: FX.foreignBank,
      debit: '2600.00',
      credit: '0',
      amountTxn: '4',
    },
    {
      accountId: ACCOUNTS.sales,
      debit: '0',
      credit: '2600.00',
      amountTxn: '-4',
    },
  ]);
  if (options.loan) {
    await manual('loan-1', [
      {
        accountId: ACCOUNTS.rent,
        debit: '13000.00',
        credit: '0',
        amountTxn: '20',
      },
      { accountId: CD.loan, debit: '0', credit: '13000.00', amountTxn: '-20' },
    ]);
  }
  audit.events.length = 0;
  const inShop = <T>(action: () => Promise<T>): Promise<T> =>
    store.unitOfWork.tenant(SHOP, action);
  return { store, audit, profiles, ledger, inShop };
};

type Shop = Awaited<ReturnType<typeof shop>>;

const revalue = (
  made: Shop,
  overrides: Partial<{ asOf: string; rates: unknown; requestId: string }> = {},
) =>
  made.ledger.revalue({
    scope: SHOP,
    actor: accountant,
    asOf: overrides.asOf ?? '2026-03-31',
    rates: overrides.rates ?? { [XXA]: '640' },
    requestId: overrides.requestId ?? 'reval-march',
  });

/** What an account holds, in the books' currency, through a day. */
const netOf = (made: Shop, accountId: string, through: string) =>
  made.inShop(async () =>
    (await made.store.ledger.sumBalances({ accountId, through }))
      .reduce(
        (sum, total) => sum.plus(total.debit).minus(total.credit),
        Decimal.ZERO,
      )
      .toString(),
  );

/** Everything the shop's books hold, for checking a refusal changed none of it. */
const snapshot = (made: Shop) =>
  made.inShop(async () => ({
    lines: await made.store.ledger.computeBalances(),
    totals: await made.store.ledger.sumBalances({}),
  }));

const nextFxNumber = (made: Shop) =>
  made.inShop(() => made.store.ledger.nextJournalNumber('FX'));

describe('revaluing by the country’s rules, through the use case', () => {
  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'posts the period end, then the next day puts what is owed back at its historical cost',
    async () => {
      const made = await shop();
      const result = await revalue(made);
      expect(
        [...result.journals, ...result.reversals].map((journal) => [
          journal.number,
          journal.journalType,
          journal.postingDate,
        ]),
      ).toEqual([
        ['FX-000001', 'FX', '2026-03-31'],
        ['FX-000002', 'FX', '2026-04-01'],
      ]);
      expect(result.replayed).toBe(false);
      // At the period end: 10 at 640, and a provision of 100.
      expect(await netOf(made, ACCOUNTS.receivables, '2026-03-31')).toBe(
        '6400',
      );
      expect(await netOf(made, CD.lossReceivables, '2026-03-31')).toBe('100');
      expect(await netOf(made, CD.provision, '2026-03-31')).toBe('-100');
      expect(await netOf(made, CD.provisionCharge, '2026-03-31')).toBe('100');
      // The next day: the receivable at its historical cost, nothing left on
      // the conversion difference or the provision.
      expect(await netOf(made, ACCOUNTS.receivables, '2026-04-01')).toBe(
        '6500',
      );
      expect(await netOf(made, CD.lossReceivables, '2026-04-01')).toBe('0');
      expect(await netOf(made, CD.provision, '2026-04-01')).toBe('0');
      // Cash is realised: 4 at 640 on both days, the loss stays.
      expect(await netOf(made, FX.foreignBank, '2026-03-31')).toBe('2560');
      expect(await netOf(made, FX.foreignBank, '2026-04-01')).toBe('2560');
      expect(await netOf(made, FX.lossFinancial, '2026-04-01')).toBe('40');
      expect(await made.ledger.verifyBalances({ scope: SHOP })).toEqual({
        matches: true,
        differences: [],
      });
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'starts the next period again from the historical cost',
    async () => {
      const made = await shop();
      await revalue(made);
      // At the end of April, 10 at 630: 200 below the historical 6500, not
      // 100 below March's 6400.
      const april = await revalue(made, {
        asOf: '2026-04-30',
        rates: { [XXA]: '630' },
        requestId: 'reval-april',
      });
      const receivableLine = april.journals[0]?.lines.find(
        (entry) => entry.accountId === ACCOUNTS.receivables,
      );
      expect([receivableLine?.debit, receivableLine?.credit]).toEqual([
        '0',
        '200',
      ]);
      expect(await netOf(made, ACCOUNTS.receivables, '2026-04-30')).toBe(
        '6300',
      );
      expect(await netOf(made, CD.provision, '2026-04-30')).toBe('-200');
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing('asked again at the same date, posts nothing more', async () => {
    const made = await shop();
    await revalue(made);
    const before = await snapshot(made);
    expect(await revalue(made, { requestId: 'reval-march-again' })).toEqual({
      journals: [],
      reversals: [],
      notRevalued: [],
      replayed: false,
    });
    expect(await snapshot(made)).toEqual(before);
    expect(await nextFxNumber(made)).toBe('FX-000003');
  });

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'given the same request again, gives back both journals and posts nothing',
    async () => {
      const made = await shop();
      const first = await revalue(made);
      const before = await snapshot(made);
      const again = await revalue(made, { rates: { [XXA]: '600' } });
      expect(again).toEqual({
        journals: first.journals,
        reversals: first.reversals,
        notRevalued: [],
        replayed: true,
      });
      expect(first.reversals).toHaveLength(1);
      expect(await snapshot(made)).toEqual(before);
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'lists the loan the pack leaves out, and does not touch it',
    async () => {
      const made = await shop({ loan: true });
      const { notRevalued } = await revalue(made);
      expect(notRevalued).toEqual([
        { accountId: CD.loan, currency: XXA, reason: 'spread_over_term' },
      ]);
      expect(await netOf(made, CD.loan, '2026-03-31')).toBe('-13000');
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'opens the next fiscal year to hold the reversal of a year-end revaluation',
    async () => {
      const made = await shop();
      const { reversals } = await revalue(made, {
        asOf: '2026-12-31',
        requestId: 'reval-year-end',
      });
      expect(reversals.map((reversal) => reversal.postingDate)).toEqual([
        '2027-01-01',
      ]);
      expect(
        await made.inShop(async () =>
          (await made.store.ledger.listFiscalYears())
            .map((year) => year.startDate)
            .sort(),
        ),
      ).toEqual(['2026-01-01', '2027-01-01']);
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'records the reversal like the journal, never an amount or a rate',
    async () => {
      const made = await shop();
      const { journals, reversals } = await revalue(made, {
        rates: { [XXA]: '641.37' },
      });
      expect(made.audit.events).toEqual([
        {
          scope: SHOP,
          actorUserId: accountant.userId,
          action: 'create',
          entityType: 'core.journal',
          entityId: journals[0]?.id,
          details: {
            number: 'FX-000001',
            journalType: 'FX',
            postingDate: '2026-03-31',
            currency: XXA,
            lines: 6,
            revaluation: true,
          },
        },
        {
          scope: SHOP,
          actorUserId: accountant.userId,
          action: 'create',
          entityType: 'core.journal',
          entityId: reversals[0]?.id,
          details: {
            number: 'FX-000002',
            journalType: 'FX',
            postingDate: '2026-04-01',
            currency: XXA,
            lines: 4,
            revaluation: true,
            reversal: true,
          },
        },
      ]);
      expect(JSON.stringify(made.audit.events)).not.toContain('641');
    },
  );

  // ⚑ ADR 0118: written before the code, merged marked it.failing.
  it.failing(
    'leaves nothing behind when the reversal cannot be recorded',
    async () => {
      const made = await shop();
      const before = await snapshot(made);
      let recorded = 0;
      const record = made.audit.record;
      made.audit.record = async (scope, event) => {
        recorded += 1;
        // The period-end journal is recorded; the reversal's record fails.
        if (recorded === 2) throw new Error('the audit log is down');
        return record(scope, event);
      };
      await expect(revalue(made)).rejects.toThrow('the audit log is down');
      expect(recorded).toBe(2);
      expect(await snapshot(made)).toEqual(before);
      expect(await nextFxNumber(made)).toBe('FX-000001');
    },
  );
});
