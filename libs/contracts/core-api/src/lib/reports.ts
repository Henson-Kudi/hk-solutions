import { z } from 'zod';
import { journalType } from './ledger';

/**
 * What the books of a business add up to (ADR 0032, ADR 0106), under
 * /ledger. Every business has them, with `reports:view`.
 *
 * Amounts are decimal strings in the currency of the books, with that
 * currency's decimals.
 *
 * `branchId` keeps one branch's figures. Someone limited to branches has to
 * name one of theirs: the whole business's are refused.
 */
export const CORE_REPORT_ROUTES = {
  /** GET: over whole periods. */
  trialBalance: '/ledger/reports/trial-balance',
  /** GET: over whole periods. */
  profitAndLoss: '/ledger/reports/profit-and-loss',
  /** GET: at the last day of a period. */
  balanceSheet: '/ledger/reports/balance-sheet',
  /** GET: every line between two dates, by account. */
  generalLedger: '/ledger/reports/general-ledger',
  /** GET: one account's lines between two dates. */
  accountStatement: '/ledger/reports/account-statement',
} as const;

const id = z.uuid();
const date = z.iso.date();
const branchId = id.optional();

/** `from` is the first day of a period and `to` the last day of one. */
export const periodReportQuery = z.strictObject({
  from: date,
  to: date,
  branchId,
});
export type PeriodReportQuery = z.infer<typeof periodReportQuery>;

export const balanceSheetQuery = z.strictObject({
  /** The last day of a period. */
  asOf: date,
  branchId,
});
export type BalanceSheetQuery = z.infer<typeof balanceSheetQuery>;

/** The most days a report that gives every line covers: a leap year. */
export const LINE_REPORT_DAYS = 366;

const DAY = 86_400_000;
const withinAYear = (query: { from: string; to: string }): boolean =>
  (Date.parse(query.to) - Date.parse(query.from)) / DAY < LINE_REPORT_DAYS;
const tooLong = {
  path: ['to'],
  message: `is more than ${LINE_REPORT_DAYS} days from \`from\``,
};

/** Any two days, both included, up to a year. */
export const generalLedgerQuery = z
  .strictObject({ from: date, to: date, branchId })
  .refine(withinAYear, tooLong);
export type GeneralLedgerQuery = z.infer<typeof generalLedgerQuery>;

export const accountStatementQuery = z
  .strictObject({ from: date, to: date, branchId, accountId: id })
  .refine(withinAYear, tooLong);
export type AccountStatementQuery = z.infer<typeof accountStatementQuery>;

const accountType = z.enum([
  'ASSET',
  'LIABILITY',
  'EQUITY',
  'INCOME',
  'EXPENSE',
]);
const account = {
  accountId: id,
  code: z.string(),
  name: z.record(z.string(), z.string()),
};
const twoSided = z.object({ debit: z.string(), credit: z.string() });
const columns = {
  /** What was held before, net. */
  opening: twoSided,
  /** What was posted, each side in full. */
  movement: twoSided,
  /** What is held at the end, net. */
  closing: twoSided,
};
const range = {
  from: z.string(),
  to: z.string(),
  /** Null: the whole business. */
  branchId: id.nullable(),
  currency: z.string(),
};

export const trialBalanceView = z.object({
  ...range,
  /** By code. Accounts that held nothing and did not move are left out. */
  rows: z.array(z.object({ ...account, type: accountType, ...columns })),
  totals: z.object(columns),
  /** False is a fault in the books. */
  balanced: z.boolean(),
});
export type TrialBalanceView = z.infer<typeof trialBalanceView>;

const section = z.object({
  type: accountType,
  rows: z.array(
    z.object({
      ...account,
      /** How far beneath the top of its section: 0 at the top. */
      depth: z.number().int(),
      /** With what is beneath it. Above zero on the section's usual side. */
      amount: z.string(),
    }),
  ),
  total: z.string(),
});

export const profitAndLossView = z.object({
  ...range,
  income: section,
  expenses: section,
  /** Below zero is a loss. */
  result: z.string(),
});
export type ProfitAndLossView = z.infer<typeof profitAndLossView>;

export const balanceSheetView = z.object({
  asOf: z.string(),
  branchId: id.nullable(),
  currency: z.string(),
  assets: section,
  liabilities: section,
  equity: section,
  /** Income less expenses not yet carried to equity. It goes with equity. */
  resultNotClosed: z.string(),
  totalAssets: z.string(),
  totalLiabilitiesAndEquity: z.string(),
  /** False is a fault in the books. */
  balanced: z.boolean(),
});
export type BalanceSheetView = z.infer<typeof balanceSheetView>;

/** An account statement has the one account, also when nothing is on it. */
export const generalLedgerView = z.object({
  ...range,
  accounts: z.array(
    z.object({
      ...account,
      type: accountType,
      /** Above zero when debits are ahead. So are `balance` and `closing`. */
      opening: z.string(),
      entries: z.array(
        z.object({
          postingDate: z.string(),
          journalId: id,
          journalNumber: z.string(),
          journalType,
          documentType: z.string(),
          documentId: z.string(),
          branchId: id,
          contactId: z.string().nullable(),
          memo: z.string().nullable(),
          debit: z.string(),
          credit: z.string(),
          /** What the account holds after this line. */
          balance: z.string(),
        }),
      ),
      totalDebit: z.string(),
      totalCredit: z.string(),
      closing: z.string(),
    }),
  ),
});
export type GeneralLedgerView = z.infer<typeof generalLedgerView>;
