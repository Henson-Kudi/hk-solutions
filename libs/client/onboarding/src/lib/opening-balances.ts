import type {
  AccountView,
  JournalView,
  PostOpeningBalancesRequest,
} from '@hk/contracts/core-api';
import { Decimal } from '@hk/platform/universal';
import type { CountrySetup } from './country-setup';
import { capitalAccounts } from './starting-money';

/**
 * What the opening-balances screen (part c2c) works out, apart from how it
 * looks: which accounts each part offers, the request it sends, the form
 * it opens with when balances are recorded, and the live totals (ADR
 * 0058). Customers' and suppliers' balances wait for the import row.
 */

/** The parts of the form that list balances, in the order shown. */
export const OPENING_PARTS = [
  'money',
  'stock',
  'equipment',
  'loans',
  'other',
] as const;
export type OpeningPart = (typeof OPENING_PARTS)[number];

/** Kept out of "Other": listed elsewhere, computed, or needing a contact. */
const NOT_OTHER: ReadonlySet<string> = new Set([
  'AR',
  'AP',
  'SUPPLIER_ADVANCES',
  'CUSTOMER_ADVANCES',
  'ACCUMULATED_DEPRECIATION',
  'FX_CONVERSION',
  'TRANSFERS',
  'INTER_BRANCH',
  'INVENTORY',
  'FIXED_ASSET',
  'BORROWINGS',
  'CURRENT_RESULT',
  'RETAINED_EARNINGS',
]);

const usable = (account: AccountView) =>
  account.status === 'ACTIVE' && account.isPostable;

const withRole = (chart: readonly AccountView[], role: string) =>
  chart.find((one) => usable(one) && one.systemRole === role) ?? null;

/** The side a balance sits on when it is not unusual. */
export function naturalSide(account: AccountView): 'debit' | 'credit' {
  return account.type === 'ASSET' || account.type === 'EXPENSE'
    ? 'debit'
    : 'credit';
}

export interface OpeningAccounts {
  readonly parts: Readonly<Record<OpeningPart, readonly AccountView[]>>;
  /** Where the owners' capital goes, by who owns the business. */
  readonly capital: AccountView | null;
  /** Where what is left goes: profit kept from earlier years. */
  readonly retained: AccountView | null;
  /** Where the year's sales and costs so far go, mid-year. */
  readonly sales: AccountView | null;
  readonly costs: AccountView | null;
}

/**
 * The accounts of each part. Capital is the ownership's (ADR 0142): the
 * owner's capital for one person, share capital for a company.
 */
export function openingAccounts(
  country: CountrySetup,
  legalForm: string,
  chart: readonly AccountView[],
): OpeningAccounts {
  const ownership =
    country.business.legalForms.find((form) => form.key === legalForm)
      ?.ownership ?? 'company';
  const capital = withRole(
    chart,
    ownership === 'sole' ? 'equity.owner_capital' : 'equity.capital',
  );
  const money = capitalAccounts(chart);
  const moneyIds = new Set(money.map((one) => one.id));
  const bySubtype = (subtype: string) =>
    chart.filter((one) => usable(one) && one.subtype === subtype);
  return {
    parts: {
      money,
      stock: bySubtype('INVENTORY'),
      equipment: bySubtype('FIXED_ASSET'),
      loans: bySubtype('BORROWINGS'),
      other: chart.filter(
        (one) =>
          usable(one) &&
          (one.type === 'ASSET' ||
            one.type === 'LIABILITY' ||
            one.type === 'EQUITY') &&
          !moneyIds.has(one.id) &&
          !NOT_OTHER.has(one.subtype) &&
          one.id !== capital?.id,
      ),
    },
    capital,
    retained: withRole(chart, 'equity.retained_earnings'),
    sales: withRole(chart, 'income.sales.goods'),
    costs: withRole(chart, 'expense.purchases.goods'),
  };
}

const parseDay = (isoDay: string) => {
  const [y = 0, m = 1, d = 1] = isoDay.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const isoOf = (day: Date) => day.toISOString().slice(0, 10);

/** The day after, "2026-12-31" → "2027-01-01": the first day on HK. */
export function dayAfter(isoDay: string): string {
  const day = parseDay(isoDay);
  day.setUTCDate(day.getUTCDate() + 1);
  return isoOf(day);
}

/** The day before: the last day in the old records. */
export function dayBefore(isoDay: string): string {
  const day = parseDay(isoDay);
  day.setUTCDate(day.getUTCDate() - 1);
  return isoOf(day);
}

/** The last day of the month before today's: where most people stop. */
export function endOfLastMonth(today: string): string {
  const day = parseDay(today);
  return isoOf(new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 0)));
}

/** Whether a day is the first of a fiscal year starting in that month. */
export function isYearStart(isoDay: string, startMonth: number): boolean {
  const day = parseDay(isoDay);
  return day.getUTCDate() === 1 && day.getUTCMonth() + 1 === startMonth;
}

export interface BalanceRow {
  readonly accountId: string | null;
  readonly amount: string;
}

export interface OpeningValues {
  /** The last day in the old records; HK starts the next day. */
  readonly lastDay: string | null;
  readonly money: readonly BalanceRow[];
  readonly stock: readonly BalanceRow[];
  readonly equipment: readonly BalanceRow[];
  readonly loans: readonly BalanceRow[];
  readonly other: readonly BalanceRow[];
  readonly capital: string;
  /** Mid-year only. */
  readonly sales: string;
  readonly costs: string;
}

const figureOf = (amount: string): Decimal | null => {
  const parsed = Decimal.parse(amount.trim());
  return parsed.ok && parsed.value.isPositive() ? parsed.value : null;
};

interface Entry {
  readonly account: AccountView;
  readonly amount: Decimal;
  readonly side: 'debit' | 'credit';
}

/** Every figure typed, on its account and side; empty boxes and zeros left out. */
function entriesOf(
  values: OpeningValues,
  accounts: OpeningAccounts,
  chart: readonly AccountView[],
  midYear: boolean,
): Entry[] {
  const byId = new Map(chart.map((one) => [one.id, one]));
  const entries: Entry[] = [];
  const add = (account: AccountView | null | undefined, amount: string) => {
    const figure = figureOf(amount);
    if (account == null || figure === null) return;
    entries.push({ account, amount: figure, side: naturalSide(account) });
  };
  for (const part of OPENING_PARTS)
    for (const row of values[part])
      add(row.accountId === null ? null : byId.get(row.accountId), row.amount);
  add(accounts.capital, values.capital);
  if (midYear) {
    add(accounts.sales, values.sales);
    add(accounts.costs, values.costs);
  }
  return entries;
}

export interface OpeningTotals {
  /** What the business owns: assets. */
  readonly own: string;
  /** What it owes, and what its owners put in. */
  readonly owe: string;
  /** The year's sales less its costs so far, mid-year. */
  readonly result: string;
  /**
   * What goes to profit kept from earlier years to balance: own − owe −
   * result. Negative when what it owes is more than what it owns.
   */
  readonly kept: string;
}

/** The summary the screen shows as the person types. */
export function openingTotals(
  values: OpeningValues,
  accounts: OpeningAccounts,
  chart: readonly AccountView[],
  midYear: boolean,
): OpeningTotals {
  let own = Decimal.from('0');
  let owe = Decimal.from('0');
  let result = Decimal.from('0');
  for (const entry of entriesOf(values, accounts, chart, midYear)) {
    if (entry.account.type === 'ASSET') own = own.plus(entry.amount);
    else if (entry.account.type === 'INCOME')
      result = result.plus(entry.amount);
    else if (entry.account.type === 'EXPENSE')
      result = result.minus(entry.amount);
    else owe = owe.plus(entry.amount);
  }
  return {
    own: own.toString(),
    owe: owe.toString(),
    result: result.toString(),
    kept: own.minus(owe).minus(result).toString(),
  };
}

/**
 * The request for core: each figure on its usual side, in the main branch;
 * what is left on retained earnings. Dated the day after the last one in
 * the old records.
 */
export function openingRequest(
  values: OpeningValues & { readonly lastDay: string },
  accounts: OpeningAccounts,
  chart: readonly AccountView[],
  startMonth: number,
  branchId: string,
  replaces: string | null,
): PostOpeningBalancesRequest {
  const asOf = dayAfter(values.lastDay);
  const midYear = !isYearStart(asOf, startMonth);
  return {
    asOf,
    lines: entriesOf(values, accounts, chart, midYear).map((entry) => ({
      accountId: entry.account.id,
      branchId,
      debit: entry.side === 'debit' ? entry.amount.toString() : '0',
      credit: entry.side === 'credit' ? entry.amount.toString() : '0',
    })),
    difference:
      accounts.retained === null
        ? null
        : { accountId: accounts.retained.id, branchId },
    replaces,
  };
}

/** The same account named twice in a part, or across parts, by index within its part. */
export function repeatedIn(
  values: OpeningValues,
): Readonly<Record<OpeningPart, readonly number[]>> {
  const seen = new Set<string>();
  const repeated = {} as Record<OpeningPart, number[]>;
  for (const part of OPENING_PARTS) {
    repeated[part] = [];
    values[part].forEach((row, index) => {
      if (row.accountId === null) return;
      if (seen.has(row.accountId)) repeated[part].push(index);
      seen.add(row.accountId);
    });
  }
  return repeated;
}

/**
 * The form as the recorded opening says, to change it. The line on
 * retained earnings is what was left, so it is not a figure typed.
 */
export function valuesOfOpening(
  journal: JournalView,
  accounts: OpeningAccounts,
): OpeningValues {
  const figure = (line: JournalView['lines'][number]) => {
    const debit = Decimal.from(line.debit);
    return (debit.isPositive() ? debit : Decimal.from(line.credit)).toString();
  };
  const rows: Record<OpeningPart, BalanceRow[]> = {
    money: accounts.parts.money.map((one) => ({
      accountId: one.id,
      amount: '',
    })),
    stock: [],
    equipment: [],
    loans: [],
    other: [],
  };
  let capital = '';
  let sales = '';
  let costs = '';
  for (const line of journal.lines) {
    const id = line.accountId;
    if (id === accounts.retained?.id) continue;
    if (id === accounts.capital?.id) capital = figure(line);
    else if (id === accounts.sales?.id) sales = figure(line);
    else if (id === accounts.costs?.id) costs = figure(line);
    else {
      const money = rows.money.findIndex((row) => row.accountId === id);
      if (money >= 0) {
        rows.money[money] = { accountId: id, amount: figure(line) };
        continue;
      }
      const part =
        (['stock', 'equipment', 'loans'] as const).find((one) =>
          accounts.parts[one].some((account) => account.id === id),
        ) ?? 'other';
      rows[part].push({ accountId: id, amount: figure(line) });
    }
  }
  return {
    lastDay: dayBefore(journal.postingDate),
    ...rows,
    capital,
    sales,
    costs,
  };
}
