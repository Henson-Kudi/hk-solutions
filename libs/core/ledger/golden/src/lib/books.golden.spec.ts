import {
  accountWithRole,
  instantiateTemplate,
  type Account,
} from '@hk/core/accounts/domain';
import {
  createFakeLedgerGate,
  createInMemoryLedgerStore,
  createLedger,
  createLedgerReports,
  createTestChartReader,
  createTestLedgerProfiles,
  type Actor,
  type BusinessScope,
} from '@hk/core/ledger/application';
import type {
  IntentLine,
  JournalIntent,
  JournalLine,
  JournalType,
} from '@hk/core/ledger/domain';
import { aePack } from '@hk/country-packs/ae';
import { cmPack } from '@hk/country-packs/cm';
import type { CountryPack, SystemRole } from '@hk/country-packs/kernel';
import { sequentialIds } from '@hk/platform/test-kit';
import { Decimal, minorUnitsOf, currencyCode } from '@hk/platform/universal';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  renderBalanceSheet,
  renderGeneralLedger,
  renderProfitAndLoss,
  renderTrialBalance,
} from './render';

/**
 * GOLDEN-FILE TESTS FOR THE CORE REPORTS (plan row 3.7).
 *
 * A made-up business in each country, on its pack's real chart template
 * and posting rules, through one quarter. Every report is rendered as plain
 * text and compared with the file in __golden__/ beside this one.
 *
 * The files are meant to be read: a reviewer checks the figures by hand
 * once, against the story below, and after that any change to a report
 * shows as a change to its file. To write them again after a change that
 * is meant:
 *
 *   HK_UPDATE_GOLDEN=1 nx test core-ledger-golden
 *
 * and review the difference like code.
 *
 * Every business, contact, amount and rate here is invented. The tax lines
 * are round amounts, not the country's rates: these tests are about the
 * books, not about tax.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SCOPE: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const OWNER: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const BRANCH_A = id(0xbb01);
const BRANCH_B = id(0xbb02);
const BRANCHES = { [BRANCH_A]: 'A', [BRANCH_B]: 'B' };
const CUSTOMER = id(0xc1);
const SUPPLIER = id(0xc2);

/** An account named by its role, or by its code where it holds none. */
type AccountRef = { role: SystemRole } | { code: string };

type Step =
  | {
      kind: 'event';
      eventType: string;
      journalType: JournalType;
      date: string;
      branchId: string;
      lines: IntentLine[];
      foreign?: boolean;
    }
  | {
      kind: 'manual';
      requestId: string;
      journalType: JournalType;
      date: string;
      lines: {
        account: AccountRef;
        debit?: string;
        credit?: string;
        branchId: string;
        contactId?: string;
      }[];
    }
  | { kind: 'reverse'; of: string; requestId: string; date: string };

interface Fixture {
  pack: CountryPack;
  /** The template's share capital account: it holds no role. */
  capitalCode: string;
  /** Amounts below are written for a currency of no decimals; this divides them. */
  divisor: string;
  /** A foreign currency, its rate, and an invoice in it that needs rounding. */
  foreign: {
    currency: string;
    rate: string;
    receivable: string;
    revenue: string;
    tax: string;
  };
}

const FIXTURES: Fixture[] = [
  {
    pack: cmPack,
    capitalCode: '101',
    divisor: '1',
    foreign: {
      currency: 'EUR',
      rate: '655.957',
      receivable: '1000.01',
      revenue: '900.01',
      tax: '100.00',
    },
  },
  {
    pack: aePack,
    capitalCode: '3100',
    divisor: '100',
    foreign: {
      currency: 'USD',
      rate: '3.6725',
      receivable: '100.01',
      revenue: '90.01',
      tax: '10.00',
    },
  },
];

/**
 * January: the owner puts 5,000,000 in the bank; branch A invoices a
 * customer 1,180,000 (1,000,000 of goods and 180,000 of tax).
 * February: branch A records a supplier's bill of 660,000 (600,000 of goods
 * and 60,000 of tax); branch B invoices 590,000 for services.
 * March: the customer pays branch A's invoice into the bank; a freight cost
 * of 25,000 is entered by mistake and reversed two days later; branch A
 * invoices in foreign money, which leaves a rounding difference; branch B
 * takes a deposit of 50,000 on a pre-order; branch A pays its supplier;
 * branch B's customer gives up the pre-order and the deposit is kept.
 */
const STORY = (fixture: Fixture): Step[] => [
  {
    kind: 'manual',
    requestId: 'capital-1',
    journalType: 'GENERAL',
    date: '2026-01-05',
    lines: [
      { account: { role: 'bank.main' }, debit: '5000000', branchId: BRANCH_A },
      {
        account: { code: fixture.capitalCode },
        credit: '5000000',
        branchId: BRANCH_A,
      },
    ],
  },
  {
    kind: 'event',
    eventType: 'sales.invoice.issued',
    journalType: 'SALES',
    date: '2026-01-20',
    branchId: BRANCH_A,
    lines: [
      { kind: 'line.receivable', amount: '1180000', contactId: CUSTOMER },
      { kind: 'line.revenue.goods', amount: '1000000' },
      { kind: 'line.tax', amount: '180000' },
    ],
  },
  {
    kind: 'event',
    eventType: 'purchases.bill.recorded',
    journalType: 'PURCHASES',
    date: '2026-02-10',
    branchId: BRANCH_A,
    lines: [
      { kind: 'line.purchase.goods', amount: '600000' },
      { kind: 'line.tax', amount: '60000' },
      { kind: 'line.payable', amount: '660000', contactId: SUPPLIER },
    ],
  },
  {
    kind: 'event',
    eventType: 'sales.invoice.issued',
    journalType: 'SALES',
    date: '2026-02-25',
    branchId: BRANCH_B,
    lines: [
      { kind: 'line.receivable', amount: '590000', contactId: CUSTOMER },
      { kind: 'line.revenue.services', amount: '500000' },
      { kind: 'line.tax', amount: '90000' },
    ],
  },
  {
    kind: 'manual',
    requestId: 'receipt-1',
    journalType: 'BANK',
    date: '2026-03-03',
    lines: [
      { account: { role: 'bank.main' }, debit: '1180000', branchId: BRANCH_A },
      {
        account: { role: 'ar.trade' },
        credit: '1180000',
        branchId: BRANCH_A,
        contactId: CUSTOMER,
      },
    ],
  },
  {
    kind: 'event',
    eventType: 'sales.invoice.issued',
    journalType: 'SALES',
    date: '2026-03-08',
    branchId: BRANCH_A,
    foreign: true,
    lines: [
      {
        kind: 'line.receivable',
        amount: fixture.foreign.receivable,
        contactId: CUSTOMER,
      },
      { kind: 'line.revenue.goods', amount: fixture.foreign.revenue },
      { kind: 'line.tax', amount: fixture.foreign.tax },
    ],
  },
  {
    kind: 'manual',
    requestId: 'deposit-1',
    journalType: 'BANK',
    date: '2026-03-10',
    lines: [
      { account: { role: 'bank.main' }, debit: '50000', branchId: BRANCH_B },
      {
        account: { role: 'customer_advances' },
        credit: '50000',
        branchId: BRANCH_B,
        contactId: CUSTOMER,
      },
    ],
  },
  {
    kind: 'manual',
    requestId: 'freight-wrong',
    journalType: 'PURCHASES',
    date: '2026-03-12',
    lines: [
      {
        account: { role: 'expense.purchases.freight' },
        debit: '25000',
        branchId: BRANCH_A,
      },
      { account: { role: 'bank.main' }, credit: '25000', branchId: BRANCH_A },
    ],
  },
  {
    kind: 'reverse',
    of: 'freight-wrong',
    requestId: 'freight-wrong-reversal',
    date: '2026-03-14',
  },
  {
    kind: 'manual',
    requestId: 'payment-1',
    journalType: 'BANK',
    date: '2026-03-18',
    lines: [
      {
        account: { role: 'ap.trade' },
        debit: '660000',
        branchId: BRANCH_A,
        contactId: SUPPLIER,
      },
      { account: { role: 'bank.main' }, credit: '660000', branchId: BRANCH_A },
    ],
  },
  {
    kind: 'event',
    eventType: 'sales.preorder.forfeited',
    journalType: 'SALES',
    date: '2026-03-28',
    branchId: BRANCH_B,
    lines: [
      { kind: 'line.advance', amount: '50000', contactId: CUSTOMER },
      { kind: 'line.forfeit', amount: '50000' },
    ],
  },
];

/** The books of one fixture, after its story, and every report on them. */
const keepBooks = async (fixture: Fixture) => {
  const { pack } = fixture;
  const template = pack.chart.templates[0];
  if (!template) throw new Error('the pack has no chart template');
  const functional = pack.currencies.functional[0] as string;
  const scale = minorUnitsOf(currencyCode(functional));
  const scaled = (value: string): string =>
    Decimal.from(value).dividedBy(fixture.divisor).toFixed(scale);

  const made = instantiateTemplate(template, sequentialIds(0x1), {
    codePattern: pack.chart.codePattern ?? null,
  });
  if (!made.ok) throw made.error;
  const chart: Account[] = made.value;
  const accountOf = (ref: AccountRef): string => {
    const account =
      'role' in ref
        ? accountWithRole(chart, ref.role)
        : chart.find((item) => item.code === ref.code);
    if (!account) throw new Error(`no account for ${JSON.stringify(ref)}`);
    return account.id;
  };

  const store = createInMemoryLedgerStore();
  const reader = createTestChartReader(chart);
  const profiles = createTestLedgerProfiles({
    functionalCurrency: functional,
    rules: pack.postingRules.rules,
    lockDate: null,
    redirectClosedPeriods: false,
  });
  const ledger = createLedger({
    ...store,
    chart: reader,
    profiles,
    gate: createFakeLedgerGate(),
    newId: sequentialIds(0x7),
  });
  const reports = createLedgerReports({
    ...store,
    chart: reader,
    profiles,
    gate: createFakeLedgerGate(),
  });
  const on = { scope: SCOPE, actor: OWNER };
  await ledger.openFiscalYear({ ...on, startDate: '2026-01-01' });

  const journalOf = new Map<string, string>();
  let event = 0;
  for (const step of STORY(fixture)) {
    if (step.kind === 'event') {
      event += 1;
      const intent: JournalIntent = {
        eventId: id(0xe100 + event),
        eventType: step.eventType,
        product: step.eventType.split('.')[0] as string,
        documentType: step.eventType.split('.').slice(0, 2).join('.'),
        documentId: id(0xe200 + event),
        journalType: step.journalType,
        documentDate: step.date,
        currency: step.foreign ? fixture.foreign.currency : functional,
        exchangeRate: step.foreign ? fixture.foreign.rate : '1',
        branchId: step.branchId,
        lines: step.foreign
          ? step.lines
          : step.lines.map((line) => ({
              ...line,
              amount: scaled(line.amount),
            })),
      };
      const result = await ledger.postEvent({ scope: SCOPE, intent });
      if (result.outcome !== 'posted') {
        throw new Error(
          `${step.eventType} on ${step.date} was not posted: ${JSON.stringify(result)}`,
        );
      }
    } else if (step.kind === 'manual') {
      const lines: JournalLine[] = step.lines.map((line) => {
        const debit = line.debit === undefined ? '0' : scaled(line.debit);
        const credit = line.credit === undefined ? '0' : scaled(line.credit);
        return {
          accountId: accountOf(line.account),
          debit,
          credit,
          amountTxn: Decimal.from(debit).minus(credit).toString(),
          branchId: line.branchId,
          ...(line.contactId === undefined
            ? {}
            : { contactId: line.contactId }),
        };
      });
      const { journal } = await ledger.postManualJournal({
        ...on,
        requestId: step.requestId,
        journal: {
          journalType: step.journalType,
          postingDate: step.date,
          currency: functional,
          exchangeRate: '1',
          lines,
        },
      });
      journalOf.set(step.requestId, journal.id);
    } else {
      await ledger.reverseJournal({
        ...on,
        journalId: journalOf.get(step.of) as string,
        postingDate: step.date,
        requestId: step.requestId,
      });
    }
  }

  const quarter = { from: '2026-01-01', to: '2026-03-31' };
  const march = { from: '2026-03-01', to: '2026-03-31' };
  return {
    template,
    verified: await ledger.verifyBalances({ scope: SCOPE }),
    trialBalance: await reports.trialBalance({ ...on, ...quarter }),
    trialBalanceOfB: await reports.trialBalance({
      ...on,
      ...quarter,
      branchId: BRANCH_B,
    }),
    profitAndLoss: await reports.profitAndLoss({ ...on, ...quarter }),
    profitAndLossOfAInMarch: await reports.profitAndLoss({
      ...on,
      ...march,
      branchId: BRANCH_A,
    }),
    balanceSheet: await reports.balanceSheet({ ...on, asOf: '2026-03-31' }),
    bankInMarch: await reports.accountStatement({
      ...on,
      ...march,
      accountId: accountOf({ role: 'bank.main' }),
    }),
    receivables: await reports.accountStatement({
      ...on,
      ...quarter,
      accountId: accountOf({ role: 'ar.trade' }),
    }),
  };
};

const GOLDEN = join(__dirname, '__golden__');

describe.each(
  FIXTURES.map(
    (fixture) => [fixture.pack.chart.templates[0]?.key, fixture] as const,
  ),
)('the books of a made-up business on %s', (key, fixture) => {
  let books: Awaited<ReturnType<typeof keepBooks>>;

  beforeAll(async () => {
    books = await keepBooks(fixture);
  });

  it('stay sound: every balance agrees with its lines, and every report balances', () => {
    expect(books.verified).toEqual({ matches: true, differences: [] });
    expect(books.trialBalance.balanced).toBe(true);
    expect(books.balanceSheet.balanced).toBe(true);
    // The quarter's result is what the balance sheet carries, not yet closed.
    expect(books.balanceSheet.resultNotClosed).toBe(books.profitAndLoss.result);
  });

  it('give the reports in the golden file', () => {
    const rendered =
      [
        renderTrialBalance(books.trialBalance, BRANCHES),
        renderTrialBalance(books.trialBalanceOfB, BRANCHES),
        renderProfitAndLoss(books.profitAndLoss, BRANCHES),
        renderProfitAndLoss(books.profitAndLossOfAInMarch, BRANCHES),
        renderBalanceSheet(books.balanceSheet, BRANCHES),
        renderGeneralLedger(books.bankInMarch, BRANCHES, 'ACCOUNT STATEMENT'),
        renderGeneralLedger(books.receivables, BRANCHES, 'ACCOUNT STATEMENT'),
      ].join('\n\n\n') + '\n';
    const file = join(GOLDEN, `${key}.txt`);
    if (process.env['HK_UPDATE_GOLDEN'] === '1') {
      mkdirSync(GOLDEN, { recursive: true });
      writeFileSync(file, rendered, 'utf8');
    }
    if (!existsSync(file)) {
      throw new Error(
        `No golden file for ${key}. Write it with HK_UPDATE_GOLDEN=1 and review it.`,
      );
    }
    expect(rendered).toBe(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
  });
});
