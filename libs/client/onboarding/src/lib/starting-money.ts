import type {
  AccountView,
  JournalView,
  PostStartingMoneyRequest,
} from '@hk/contracts/core-api';
import { Decimal, type LocalizedText } from '@hk/platform/universal';
import type { CountrySetup } from './country-setup';

/**
 * What the starting-money screen (part c2b) works out, apart from how it
 * looks: which accounts it offers, the request it sends, and the form it
 * opens with when the money is already recorded (ADR 0142, ADR 0143).
 */

const MONEY_SUBTYPES: ReadonlySet<string> = new Set([
  'CASH',
  'BANK',
  'MOBILE_MONEY',
]);

const usable = (account: AccountView) =>
  account.status === 'ACTIVE' && account.isPostable;

/** Money, as core counts it: an asset that is cash, a bank or a wallet, or beneath one. */
function isMoney(chart: readonly AccountView[], account: AccountView): boolean {
  if (account.type !== 'ASSET') return false;
  const byId = new Map(chart.map((one) => [one.id, one]));
  let current: AccountView | undefined = account;
  for (let depth = 0; current !== undefined && depth < 16; depth += 1) {
    if (MONEY_SUBTYPES.has(current.subtype)) return true;
    current =
      current.parentId === null ? undefined : byId.get(current.parentId);
  }
  return false;
}

/** Where capital can have been paid in: every usable money account. */
export function capitalAccounts(
  chart: readonly AccountView[],
): readonly AccountView[] {
  return chart.filter((account) => usable(account) && isMoney(chart, account));
}

/**
 * Asset kinds a first cost never goes on: a customer's or supplier's
 * account needs the contact named, and the others are computed.
 */
const NOT_A_COST: ReadonlySet<string> = new Set([
  'AR',
  'SUPPLIER_ADVANCES',
  'ACCUMULATED_DEPRECIATION',
  'FX_CONVERSION',
  'TRANSFERS',
]);

/** Every account core takes a first cost on: an expense, or an asset that is not money. */
export function costAccounts(
  chart: readonly AccountView[],
): readonly AccountView[] {
  return chart.filter(
    (account) =>
      usable(account) &&
      (account.type === 'EXPENSE' ||
        (account.type === 'ASSET' &&
          !isMoney(chart, account) &&
          !NOT_A_COST.has(account.subtype))),
  );
}

/** A kind of first cost the country offers, with its account in this chart. */
export interface CostKind {
  readonly key: string;
  readonly name: LocalizedText;
  readonly hint: LocalizedText;
  readonly account: AccountView;
}

/** The country's kinds whose account this business's chart has and can take. */
export function costKinds(
  country: CountrySetup,
  chart: readonly AccountView[],
): readonly CostKind[] {
  const eligible = costAccounts(chart);
  return country.chart.startingCosts.flatMap((kind) => {
    const account = eligible.find((one) => one.code === kind.accountCode);
    return account === undefined
      ? []
      : [{ key: kind.key, name: kind.name, hint: kind.hint, account }];
  });
}

/** "Other": a cost whose account the person picks from the chart. */
export const OTHER_COST = 'other';

export interface CapitalRow {
  readonly accountId: string | null;
  readonly amount: string;
}

export interface CostRow {
  /** A kind's key, or OTHER_COST. */
  readonly what: string | null;
  /** The account picked, for OTHER_COST. */
  readonly accountId: string | null;
  readonly amount: string;
}

export interface StartingMoneyValues {
  readonly date: string | null;
  readonly capital: readonly CapitalRow[];
  readonly costs: readonly CostRow[];
}

/** The account a cost row goes to, or null until it is chosen. */
export function costAccountOf(
  row: CostRow,
  kinds: readonly CostKind[],
): string | null {
  if (row.what === OTHER_COST) return row.accountId;
  return kinds.find((kind) => kind.key === row.what)?.account.id ?? null;
}

/**
 * The rows that name an account already named above, by index: core
 * refuses an account twice in a list (line_repeated), so the person adds
 * the amounts together instead.
 */
export function repeatedRows(accountIds: readonly (string | null)[]): number[] {
  const seen = new Set<string>();
  const repeated: number[] = [];
  accountIds.forEach((id, index) => {
    if (id === null) return;
    if (seen.has(id)) repeated.push(index);
    seen.add(id);
  });
  return repeated;
}

/** The request for core: every line in the business's main branch. */
export function startingMoneyRequest(
  values: {
    readonly date: string;
    readonly capital: readonly { accountId: string; amount: string }[];
    readonly costs: readonly CostRow[];
  },
  kinds: readonly CostKind[],
  branchId: string,
  replaces: string | null,
  memoOf: (kind: CostKind) => string,
): PostStartingMoneyRequest {
  return {
    date: values.date,
    capital: values.capital.map((row) => ({
      accountId: row.accountId,
      branchId,
      amount: row.amount,
    })),
    costs: values.costs.flatMap((row) => {
      const accountId = costAccountOf(row, kinds);
      if (accountId === null) return [];
      const kind = kinds.find((one) => one.key === row.what);
      return [
        {
          accountId,
          branchId,
          amount: row.amount,
          ...(kind === undefined ? {} : { memo: memoOf(kind) }),
        },
      ];
    }),
    replaces,
  };
}

/**
 * The form as the recorded journal says, to change it: each debit on
 * money is capital, each other debit a cost, of its kind when its account
 * is a kind's.
 */
export function valuesOfJournal(
  journal: JournalView,
  chart: readonly AccountView[],
  kinds: readonly CostKind[],
): StartingMoneyValues {
  const byId = new Map(chart.map((one) => [one.id, one]));
  const capital: CapitalRow[] = [];
  const costs: CostRow[] = [];
  for (const line of journal.lines) {
    const debit = Decimal.from(line.debit);
    if (!debit.isPositive()) continue;
    const account = byId.get(line.accountId);
    const amount = debit.toString();
    if (account !== undefined && isMoney(chart, account)) {
      capital.push({ accountId: line.accountId, amount });
      continue;
    }
    const kind = kinds.find((one) => one.account.id === line.accountId);
    costs.push(
      kind === undefined
        ? { what: OTHER_COST, accountId: line.accountId, amount }
        : { what: kind.key, accountId: null, amount },
    );
  }
  return { date: journal.postingDate, capital, costs };
}

/** The total of the amounts that are numbers, as a decimal string. */
export function totalOf(amounts: readonly string[]): string {
  let total = Decimal.from('0');
  for (const amount of amounts) {
    const parsed = Decimal.parse(amount.trim());
    if (parsed.ok) total = total.plus(parsed.value);
  }
  return total.toString();
}
