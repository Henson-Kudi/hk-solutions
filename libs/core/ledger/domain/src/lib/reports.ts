import {
  ancestorsOf,
  type Account,
  type Chart,
} from '@hk/core/accounts/domain';
import type { AccountType } from '@hk/country-packs/kernel';
import {
  Decimal,
  DomainError,
  err,
  minorUnitsOf,
  ok,
  parseCurrencyCode,
  parseLocalDate,
  type LocalizedText,
  type Result,
} from '@hk/platform/universal';
import { LEDGER_ERRORS } from './errors';
import type { JournalType } from './journal';
import type { Period } from './periods';

/**
 * The reports every business has: trial balance, general ledger, account
 * statement, profit and loss, balance sheet.
 *
 * Each is a pure function over what the ledger holds. The statements are
 * read from the balances kept per period, so they are for whole periods:
 * from the first day of one to the last day of another. The general ledger
 * and the account statement are read from the lines themselves, and take
 * any two dates.
 *
 * Amounts are in the functional currency, as text with that currency's
 * decimals. A statutory layout (SYSCOHADA's états financiers, a tax
 * return) is a country pack's; these are the plain ones every country has.
 */

/** What an account holds in one period, for one branch. */
export interface PeriodBalance {
  accountId: string;
  periodId: string;
  branchId: string;
  /** Functional currency. */
  debit: string;
  credit: string;
}

/** One journal line, with what the report needs of its journal. */
export interface LedgerLine {
  journalId: string;
  journalNumber: string;
  journalType: JournalType;
  postingDate: string;
  documentType: string;
  documentId: string;
  /** The line's place in its journal, from 1. */
  lineNo: number;
  accountId: string;
  debit: string;
  credit: string;
  branchId: string;
  contactId?: string;
  memo?: string;
}

/** What an account held before a date: for a general ledger's opening balance. */
export interface AccountOpening {
  accountId: string;
  debit: string;
  credit: string;
}

interface ReportBasics {
  chart: Chart;
  /** The currency the business keeps its books in. */
  functionalCurrency: string;
  /** One branch's figures. Left out or null: the whole business's. */
  branchId?: string | null;
}

const invalid = (reason: string): Result<never> =>
  err(
    new DomainError(
      LEDGER_ERRORS.REPORT_INVALID,
      'The report cannot be made as asked.',
      { details: { reason } },
    ),
  );

const scaleOf = (currency: string): number => {
  const parsed = parseCurrencyCode(currency);
  return parsed.ok ? minorUnitsOf(parsed.value) : 0;
};

const dateOf = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const parsed = parseLocalDate(value);
  return parsed.ok ? parsed.value : null;
};

const byCode = (a: Account, b: Account): number =>
  a.code < b.code ? -1 : a.code > b.code ? 1 : 0;

/** Debits less credits of every balance kept, summed by account. */
const sumByAccount = (
  balances: readonly PeriodBalance[],
  keep: (balance: PeriodBalance) => boolean,
): Map<string, { debit: Decimal; credit: Decimal }> => {
  const sums = new Map<string, { debit: Decimal; credit: Decimal }>();
  for (const balance of balances) {
    if (!keep(balance)) continue;
    const sum = sums.get(balance.accountId) ?? {
      debit: Decimal.ZERO,
      credit: Decimal.ZERO,
    };
    sums.set(balance.accountId, {
      debit: sum.debit.plus(balance.debit),
      credit: sum.credit.plus(balance.credit),
    });
  }
  return sums;
};

/** The periods a range of whole periods covers, or why it does not. */
const periodsOfRange = (
  periods: readonly Period[],
  from: unknown,
  to: unknown,
): Result<{
  from: string;
  to: string;
  inside: Set<string>;
  before: Set<string>;
}> => {
  const start = dateOf(from);
  const end = dateOf(to);
  if (!start || !end) return invalid('date_invalid');
  if (start > end) return invalid('range_invalid');
  if (!periods.some((period) => period.startDate === start)) {
    return invalid('not_period_start');
  }
  if (!periods.some((period) => period.endDate === end)) {
    return invalid('not_period_end');
  }
  return ok({
    from: start,
    to: end,
    inside: new Set(
      periods
        .filter((period) => period.startDate >= start && period.endDate <= end)
        .map((period) => period.id),
    ),
    before: new Set(
      periods
        .filter((period) => period.endDate < start)
        .map((period) => period.id),
    ),
  });
};

const ofBranch =
  (branchId: string | null | undefined) =>
  (balance: { branchId: string }): boolean =>
    branchId === undefined ||
    branchId === null ||
    balance.branchId === branchId;

// ── Trial balance ───────────────────────────────────────────────────────────

/** A net amount, shown on the side it is on. The other side is zero. */
export interface TwoSided {
  debit: string;
  credit: string;
}

export interface TrialBalanceRow {
  accountId: string;
  code: string;
  name: LocalizedText;
  type: AccountType;
  /** What the account held before the range, net. */
  opening: TwoSided;
  /** Everything posted in the range, each side in full. */
  movement: TwoSided;
  /** What it holds at the end, net. */
  closing: TwoSided;
}

export interface TrialBalance {
  from: string;
  to: string;
  branchId: string | null;
  currency: string;
  /** By code. Accounts that held nothing and had no movement are left out. */
  rows: TrialBalanceRow[];
  totals: { opening: TwoSided; movement: TwoSided; closing: TwoSided };
  /** Debits equal credits in every column. Anything else is a fault. */
  balanced: boolean;
}

export const buildTrialBalance = (
  input: ReportBasics & {
    periods: readonly Period[];
    balances: readonly PeriodBalance[];
    /** The first day of a period. */
    from: unknown;
    /** The last day of a period. */
    to: unknown;
  },
): Result<TrialBalance> => {
  const range = periodsOfRange(input.periods, input.from, input.to);
  if (!range.ok) return range;
  const scale = scaleOf(input.functionalCurrency);
  const inBranch = ofBranch(input.branchId);
  const opening = sumByAccount(
    input.balances,
    (balance) => inBranch(balance) && range.value.before.has(balance.periodId),
  );
  const movement = sumByAccount(
    input.balances,
    (balance) => inBranch(balance) && range.value.inside.has(balance.periodId),
  );

  const sided = (net: Decimal): TwoSided => ({
    debit: net.isPositive() ? net.toFixed(scale) : Decimal.ZERO.toFixed(scale),
    credit: net.isNegative()
      ? net.abs().toFixed(scale)
      : Decimal.ZERO.toFixed(scale),
  });
  const zero = { debit: Decimal.ZERO, credit: Decimal.ZERO };
  const totals = {
    opening: { ...zero },
    movement: { ...zero },
    closing: { ...zero },
  };
  const add = (total: typeof zero, side: TwoSided): typeof zero => ({
    debit: total.debit.plus(side.debit),
    credit: total.credit.plus(side.credit),
  });

  const rows: TrialBalanceRow[] = [];
  for (const account of [...input.chart].sort(byCode)) {
    const before = opening.get(account.id) ?? zero;
    const during = movement.get(account.id) ?? zero;
    const openingNet = before.debit.minus(before.credit);
    if (
      openingNet.isZero() &&
      during.debit.isZero() &&
      during.credit.isZero()
    ) {
      continue;
    }
    const row: TrialBalanceRow = {
      accountId: account.id,
      code: account.code,
      name: account.name,
      type: account.type,
      opening: sided(openingNet),
      movement: {
        debit: during.debit.toFixed(scale),
        credit: during.credit.toFixed(scale),
      },
      closing: sided(openingNet.plus(during.debit).minus(during.credit)),
    };
    rows.push(row);
    totals.opening = add(totals.opening, row.opening);
    totals.movement = add(totals.movement, row.movement);
    totals.closing = add(totals.closing, row.closing);
  }

  const text = (total: typeof zero): TwoSided => ({
    debit: total.debit.toFixed(scale),
    credit: total.credit.toFixed(scale),
  });
  return ok({
    from: range.value.from,
    to: range.value.to,
    branchId: input.branchId ?? null,
    currency: input.functionalCurrency,
    rows,
    totals: {
      opening: text(totals.opening),
      movement: text(totals.movement),
      closing: text(totals.closing),
    },
    balanced:
      totals.opening.debit.equals(totals.opening.credit) &&
      totals.movement.debit.equals(totals.movement.credit) &&
      totals.closing.debit.equals(totals.closing.credit),
  });
};

// ── Statements ──────────────────────────────────────────────────────────────

/** A line of a statement: an account, with everything beneath it included. */
export interface StatementRow {
  accountId: string;
  code: string;
  name: LocalizedText;
  /** How far beneath its section's top the account sits: 0 for a top-level one. */
  depth: number;
  /** In the sense of its section: positive is the usual side. */
  amount: string;
}

export interface StatementSection {
  type: AccountType;
  /** Depth-first, by code. Accounts with nothing beneath or on them are left out. */
  rows: StatementRow[];
  total: string;
}

/** The side on which each type of account usually stands. */
const CREDIT_NORMAL: readonly AccountType[] = ['LIABILITY', 'EQUITY', 'INCOME'];

/**
 * One section of a statement: every account of a type, as a tree, each
 * with the sum of what is on it and beneath it.
 */
const sectionOf = (
  chart: Chart,
  type: AccountType,
  net: Map<string, Decimal>,
  scale: number,
): StatementSection => {
  const sign = CREDIT_NORMAL.includes(type) ? -1 : 1;
  const ofType = chart.filter((account) => account.type === type);
  // What is on each account and on every account beneath it.
  const rolled = new Map<string, Decimal>();
  for (const account of ofType) {
    const own = net.get(account.id) ?? Decimal.ZERO;
    if (own.isZero()) continue;
    for (const holder of [account, ...ancestorsOf(chart, account)]) {
      rolled.set(holder.id, (rolled.get(holder.id) ?? Decimal.ZERO).plus(own));
    }
  }
  const signed = (value: Decimal): Decimal =>
    sign === 1 ? value : value.negated();

  const rows: StatementRow[] = [];
  const walk = (parentId: string | null, depth: number): void => {
    const children = ofType
      .filter((account) =>
        parentId === null
          ? account.parentId === null ||
            !ofType.some((other) => other.id === account.parentId)
          : account.parentId === parentId,
      )
      .sort(byCode);
    for (const account of children) {
      if (!rolled.has(account.id)) continue;
      rows.push({
        accountId: account.id,
        code: account.code,
        name: account.name,
        depth,
        amount: signed(rolled.get(account.id) ?? Decimal.ZERO).toFixed(scale),
      });
      walk(account.id, depth + 1);
    }
  };
  walk(null, 0);

  let total = Decimal.ZERO;
  for (const account of ofType) {
    total = total.plus(net.get(account.id) ?? Decimal.ZERO);
  }
  return { type, rows, total: signed(total).toFixed(scale) };
};

const netByAccount = (
  balances: readonly PeriodBalance[],
  keep: (balance: PeriodBalance) => boolean,
): Map<string, Decimal> => {
  const net = new Map<string, Decimal>();
  for (const [accountId, sum] of sumByAccount(balances, keep)) {
    net.set(accountId, sum.debit.minus(sum.credit));
  }
  return net;
};

export interface ProfitAndLoss {
  from: string;
  to: string;
  branchId: string | null;
  currency: string;
  income: StatementSection;
  expenses: StatementSection;
  /** Income less expenses. Negative is a loss. */
  result: string;
}

/** What was earned and spent over whole periods. */
export const buildProfitAndLoss = (
  input: ReportBasics & {
    periods: readonly Period[];
    balances: readonly PeriodBalance[];
    from: unknown;
    to: unknown;
  },
): Result<ProfitAndLoss> => {
  const range = periodsOfRange(input.periods, input.from, input.to);
  if (!range.ok) return range;
  const scale = scaleOf(input.functionalCurrency);
  const inBranch = ofBranch(input.branchId);
  const net = netByAccount(
    input.balances,
    (balance) => inBranch(balance) && range.value.inside.has(balance.periodId),
  );
  const income = sectionOf(input.chart, 'INCOME', net, scale);
  const expenses = sectionOf(input.chart, 'EXPENSE', net, scale);
  return ok({
    from: range.value.from,
    to: range.value.to,
    branchId: input.branchId ?? null,
    currency: input.functionalCurrency,
    income,
    expenses,
    result: Decimal.from(income.total).minus(expenses.total).toFixed(scale),
  });
};

export interface BalanceSheet {
  asOf: string;
  branchId: string | null;
  currency: string;
  assets: StatementSection;
  liabilities: StatementSection;
  equity: StatementSection;
  /**
   * Income less expenses of all time through `asOf`, not yet carried to
   * equity by a closing journal. It belongs with equity.
   */
  resultNotClosed: string;
  totalAssets: string;
  /** Liabilities, equity and the result not yet closed. */
  totalLiabilitiesAndEquity: string;
  /** The two totals agree. Anything else is a fault. */
  balanced: boolean;
}

/** What the business owns and owes at the end of a period. */
export const buildBalanceSheet = (
  input: ReportBasics & {
    periods: readonly Period[];
    balances: readonly PeriodBalance[];
    /** The last day of a period. */
    asOf: unknown;
  },
): Result<BalanceSheet> => {
  const asOf = dateOf(input.asOf);
  if (!asOf) return invalid('date_invalid');
  if (!input.periods.some((period) => period.endDate === asOf)) {
    return invalid('not_period_end');
  }
  const through = new Set(
    input.periods
      .filter((period) => period.endDate <= asOf)
      .map((period) => period.id),
  );
  const scale = scaleOf(input.functionalCurrency);
  const inBranch = ofBranch(input.branchId);
  const net = netByAccount(
    input.balances,
    (balance) => inBranch(balance) && through.has(balance.periodId),
  );
  const assets = sectionOf(input.chart, 'ASSET', net, scale);
  const liabilities = sectionOf(input.chart, 'LIABILITY', net, scale);
  const equity = sectionOf(input.chart, 'EQUITY', net, scale);
  const result = Decimal.from(
    sectionOf(input.chart, 'INCOME', net, scale).total,
  ).minus(sectionOf(input.chart, 'EXPENSE', net, scale).total);
  const owed = Decimal.from(liabilities.total).plus(equity.total).plus(result);
  return ok({
    asOf,
    branchId: input.branchId ?? null,
    currency: input.functionalCurrency,
    assets,
    liabilities,
    equity,
    resultNotClosed: result.toFixed(scale),
    totalAssets: assets.total,
    totalLiabilitiesAndEquity: owed.toFixed(scale),
    balanced: Decimal.from(assets.total).equals(owed),
  });
};

// ── General ledger ──────────────────────────────────────────────────────────

export interface GeneralLedgerEntry {
  postingDate: string;
  journalId: string;
  journalNumber: string;
  journalType: JournalType;
  documentType: string;
  documentId: string;
  branchId: string;
  contactId: string | null;
  memo: string | null;
  debit: string;
  credit: string;
  /** What the account holds after this line: positive when debits are ahead. */
  balance: string;
}

export interface GeneralLedgerAccount {
  accountId: string;
  code: string;
  name: LocalizedText;
  type: AccountType;
  /** What it held before `from`: positive when debits are ahead. */
  opening: string;
  entries: GeneralLedgerEntry[];
  totalDebit: string;
  totalCredit: string;
  closing: string;
}

export interface GeneralLedger {
  from: string;
  to: string;
  branchId: string | null;
  currency: string;
  /** By code. Accounts with no opening balance and no line are left out. */
  accounts: GeneralLedgerAccount[];
}

/**
 * Every line posted between two dates, account by account, with a running
 * balance. `lines` and `openings` are from the ledger, already kept to the
 * dates, the branch and the account asked.
 */
export const buildGeneralLedger = (
  input: ReportBasics & {
    lines: readonly LedgerLine[];
    openings: readonly AccountOpening[];
    from: unknown;
    to: unknown;
    /** One account's: an account statement. */
    accountId?: string | null;
  },
): Result<GeneralLedger> => {
  const from = dateOf(input.from);
  const to = dateOf(input.to);
  if (!from || !to) return invalid('date_invalid');
  if (from > to) return invalid('range_invalid');
  const only = input.accountId ?? null;
  if (only !== null && !input.chart.some((account) => account.id === only)) {
    return invalid('account_missing');
  }
  const scale = scaleOf(input.functionalCurrency);
  const openings = new Map(
    input.openings.map((opening) => [
      opening.accountId,
      Decimal.from(opening.debit).minus(opening.credit),
    ]),
  );
  const linesOf = new Map<string, LedgerLine[]>();
  for (const line of input.lines) {
    linesOf.set(line.accountId, [...(linesOf.get(line.accountId) ?? []), line]);
  }

  const accounts: GeneralLedgerAccount[] = [];
  for (const account of [...input.chart].sort(byCode)) {
    if (only !== null && account.id !== only) continue;
    const opening = openings.get(account.id) ?? Decimal.ZERO;
    const lines = [...(linesOf.get(account.id) ?? [])].sort((a, b) =>
      `${a.postingDate}|${a.journalNumber}|${String(a.lineNo).padStart(6, '0')}` <
      `${b.postingDate}|${b.journalNumber}|${String(b.lineNo).padStart(6, '0')}`
        ? -1
        : 1,
    );
    // The account asked for is always given, even when it is empty.
    if (only === null && opening.isZero() && lines.length === 0) continue;

    let balance = opening;
    let totalDebit = Decimal.ZERO;
    let totalCredit = Decimal.ZERO;
    const entries = lines.map((line): GeneralLedgerEntry => {
      balance = balance.plus(line.debit).minus(line.credit);
      totalDebit = totalDebit.plus(line.debit);
      totalCredit = totalCredit.plus(line.credit);
      return {
        postingDate: line.postingDate,
        journalId: line.journalId,
        journalNumber: line.journalNumber,
        journalType: line.journalType,
        documentType: line.documentType,
        documentId: line.documentId,
        branchId: line.branchId,
        contactId: line.contactId ?? null,
        memo: line.memo ?? null,
        debit: Decimal.from(line.debit).toFixed(scale),
        credit: Decimal.from(line.credit).toFixed(scale),
        balance: balance.toFixed(scale),
      };
    });
    accounts.push({
      accountId: account.id,
      code: account.code,
      name: account.name,
      type: account.type,
      opening: opening.toFixed(scale),
      entries,
      totalDebit: totalDebit.toFixed(scale),
      totalCredit: totalCredit.toFixed(scale),
      closing: balance.toFixed(scale),
    });
  }
  return ok({
    from,
    to,
    branchId: input.branchId ?? null,
    currency: input.functionalCurrency,
    accounts,
  });
};
