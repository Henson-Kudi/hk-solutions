import { z } from 'zod';

/**
 * The books of a business (ADR 0030, ADR 0035, ADR 0105), under /ledger, a
 * prefix of the `business` kind. What they add up to is in reports.ts.
 *
 * Amounts are decimal strings, never numbers. A date is "2026-03-31", a day
 * of the business's own calendar. What a product sells or buys is posted
 * from its events, not from here.
 *
 * Journals and periods come with the Accounting product; opening balances
 * and the starting money with every business.
 */
export const LEDGER_PREFIX = '/ledger';

export const CORE_LEDGER_ROUTES = {
  /**
   * POST: a journal entered by hand. `journals:create`. GET: those posted
   * between two dates, the latest first. `journals:view`.
   */
  journals: '/ledger/journals',
  /** GET: one journal. `journals:view`. */
  journal: '/ledger/journals/:journalId',
  /** POST: the journal that undoes it. `journals:reverse`. */
  reverse: '/ledger/journals/:journalId/reverse',
  /** POST: opens a fiscal year. `periods:close`. */
  fiscalYears: '/ledger/fiscal-years',
  /** GET: the periods, by date. `periods:view`. */
  periods: '/ledger/periods',
  /** POST: only who may soft-close periods posts to it. `periods:soft_close`. */
  softClose: '/ledger/periods/:periodId/soft-close',
  /** POST: undoes a soft close. Not for a closed one. `periods:soft_close`. */
  open: '/ledger/periods/:periodId/open',
  /** POST: nothing is posted to it. In order of date. `periods:close`. */
  close: '/ledger/periods/:periodId/close',
  /** POST: a closed one takes postings again. `periods:reopen`, a step-up. */
  reopen: '/ledger/periods/:periodId/reopen',
  /**
   * GET: what stands, or null. `accounts:view`. PUT: records them, or
   * replaces them. `accounts:opening_balances`.
   */
  openingBalances: '/ledger/opening-balances',
  /**
   * GET: the money the owners put in and the costs they paid, as it stands,
   * or null. `accounts:view`. POST: records it, or replaces it once (ADR
   * 0142). `accounts:opening_balances`.
   */
  startingMoney: '/ledger/starting-money',
  /** GET: the events that could not be posted. `journals:view`. */
  exceptions: '/ledger/exceptions',
  /** POST: tries one again, its cause put right. `journals:create`. */
  retryException: '/ledger/exceptions/:exceptionId/retry',
  /**
   * POST: brings what is held in foreign money to the rates given, at the
   * end of a period, by the country's rules (ADR 0118, ADR 0119).
   * `journals:create`.
   */
  revaluations: '/ledger/revaluations',
} as const;

const id = z.uuid();
const text = (max: number) => z.string().min(1).max(max);
const date = z.iso.date();
/** "1250.50". Its sign and its decimals are for core to judge, by currency. */
const amount = z
  .string()
  .max(40)
  .regex(/^-?\d+(\.\d+)?$/);
const currency = z.string().length(3);

export const journalType = z.enum([
  'SALES',
  'PURCHASES',
  'CASH',
  'BANK',
  'PAYROLL',
  'INVENTORY',
  'GENERAL',
  'OPENING',
  'CLOSING',
  'FX',
]);

const journalLine = z.strictObject({
  accountId: id,
  branchId: id,
  /** In the currency of the books. One of the two is "0". */
  debit: amount,
  credit: amount,
  /** In the currency of the journal: above zero for a debit, below for a credit. */
  amountTxn: amount,
  contactId: id.optional(),
  departmentId: id.optional(),
  projectId: id.optional(),
  costCenterId: id.optional(),
  warehouseId: id.optional(),
  taxCode: text(50).optional(),
  taxBase: amount.optional(),
  memo: text(500).optional(),
});

export const postJournalRequest = z.strictObject({
  journalType,
  postingDate: date,
  /** The posting date when left out. */
  documentDate: date.optional(),
  currency,
  /** One unit of `currency` in the currency of the books. "1" for the same. */
  exchangeRate: amount,
  /**
   * Debits equal credits. Up to 2,000 in the books; a request is limited to
   * 100 kB, some 400 of them.
   */
  lines: z.array(journalLine).min(2).max(2000),
});
export type PostJournalRequest = z.infer<typeof postJournalRequest>;

export const revalueRequest = z.strictObject({
  /** The last day of a period. */
  asOf: date,
  /**
   * One unit of each foreign currency held, in the currency of the books:
   * `{ "EUR": "655.957" }`. None for the books' own currency.
   */
  rates: z.record(currency, amount),
});
export type RevalueRequest = z.infer<typeof revalueRequest>;

export const reverseJournalRequest = z.strictObject({
  /** On or after the date of the journal it undoes. */
  postingDate: date,
});
export type ReverseJournalRequest = z.infer<typeof reverseJournalRequest>;

export const openFiscalYearRequest = z.strictObject({
  /** The day after the last year ends. */
  startDate: date,
});
export type OpenFiscalYearRequest = z.infer<typeof openFiscalYearRequest>;

export const reopenPeriodRequest = z.strictObject({
  /** `SOFT_CLOSED`: only who may soft-close periods posts to it. `OPEN`: everyone. */
  to: z.enum(['OPEN', 'SOFT_CLOSED']),
});
export type ReopenPeriodRequest = z.infer<typeof reopenPeriodRequest>;

export const postOpeningBalancesRequest = z.strictObject({
  /** The first day the business keeps its books on HK. */
  asOf: date,
  lines: z
    .array(
      z.strictObject({
        accountId: id,
        branchId: id,
        /** In the currency of the books. One of the two is "0". */
        debit: amount,
        credit: amount,
        /** The customer or supplier, on an account of theirs. */
        contactId: id.optional(),
      }),
    )
    .min(1)
    .max(2000),
  /**
   * The equity account a difference goes to. Null refuses one, and the
   * refusal says how much it is.
   */
  difference: z.strictObject({ accountId: id, branchId: id }).nullable(),
  /** The opening journal this replaces, as it was read. Null for none. */
  replaces: id.nullable(),
});
export type PostOpeningBalancesRequest = z.infer<
  typeof postOpeningBalancesRequest
>;

export const postStartingMoneyRequest = z.strictObject({
  /** The day the money came in: not after today. */
  date,
  /** The money the owners put in, and the cash, bank or wallet it went to. */
  capital: z
    .array(z.strictObject({ accountId: id, branchId: id, amount }))
    .max(1000),
  /** The costs the owners paid themselves, and what each was for. */
  costs: z
    .array(
      z.strictObject({
        accountId: id,
        branchId: id,
        amount,
        /** What it was: "Notary's fees". */
        memo: text(500).optional(),
      }),
    )
    .max(1000),
  /** The journal this replaces, as it was read. Null for none. */
  replaces: id.nullable(),
});
export type PostStartingMoneyRequest = z.infer<typeof postStartingMoneyRequest>;

export const journalView = z.object({
  id,
  /** "GENERAL-000012". */
  number: z.string(),
  status: z.literal('POSTED'),
  journalType,
  postingDate: z.string(),
  documentDate: z.string(),
  periodId: id,
  /** What it was made from. */
  source: z.object({
    product: z.string(),
    documentType: z.string(),
    documentId: z.string(),
  }),
  currency: z.string(),
  exchangeRate: z.string(),
  /** The journal it undoes, or null. */
  reversalOf: id.nullable(),
  lines: z.array(
    z.object({
      accountId: id,
      branchId: id,
      debit: z.string(),
      credit: z.string(),
      amountTxn: z.string(),
      contactId: z.string().optional(),
      departmentId: z.string().optional(),
      projectId: z.string().optional(),
      costCenterId: z.string().optional(),
      warehouseId: z.string().optional(),
      taxCode: z.string().optional(),
      taxBase: z.string().optional(),
      memo: z.string().optional(),
    }),
  ),
});
export type JournalView = z.infer<typeof journalView>;

/** Where the next page starts: `next` of the page before, as it was given. */
const cursor = z.string().regex(/^\d{4}-\d{2}-\d{2}_[0-9a-f-]{36}$/);

export const listJournalsQuery = z
  .strictObject({
    /** Posting dates, both included. */
    from: date,
    to: date,
    journalType: journalType.optional(),
    /** Those with a line of this branch. */
    branchId: id.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    after: cursor.optional(),
  })
  .refine((query) => query.from <= query.to, {
    path: ['to'],
    message: 'is before `from`',
  });
export type ListJournalsQuery = z.infer<typeof listJournalsQuery>;

export const journalPage = z.object({
  /** The latest first. Their lines are read one journal at a time. */
  journals: z.array(
    journalView
      .pick({
        id: true,
        number: true,
        journalType: true,
        postingDate: true,
        documentDate: true,
        source: true,
        currency: true,
        reversalOf: true,
      })
      .extend({
        /** The sum of its debits, in the currency of the books. */
        total: z.string(),
      }),
  ),
  /** `after` of the next page, or null when this is the last. */
  next: z.string().nullable(),
});
export type JournalPage = z.infer<typeof journalPage>;

export const periodView = z.object({
  id,
  fiscalYearId: id,
  /** 1 to 12, in its fiscal year. */
  index: z.number().int(),
  startDate: z.string(),
  endDate: z.string(),
  status: z.enum(['OPEN', 'SOFT_CLOSED', 'CLOSED']),
});
export type PeriodView = z.infer<typeof periodView>;

export const periodList = z.object({ periods: z.array(periodView) });
export type PeriodList = z.infer<typeof periodList>;

export const fiscalYearOpened = z.object({
  id,
  startDate: z.string(),
  endDate: z.string(),
  periods: z.array(periodView),
});
export type FiscalYearOpened = z.infer<typeof fiscalYearOpened>;

const opening = {
  journal: journalView,
  /** How many times they have been replaced. */
  replacements: z.number().int(),
  mayReplace: z.boolean(),
};

export const openingBalancesView = z.object({
  opening: z.object(opening).nullable(),
});
export type OpeningBalancesView = z.infer<typeof openingBalancesView>;

export const openingBalancesPosted = z.object({
  ...opening,
  /** What was added to make the lines balance, or null. */
  difference: z
    .object({ amount: z.string(), side: z.enum(['debit', 'credit']) })
    .nullable(),
  /** The journal that undid the one replaced, or null. */
  reversal: journalView.nullable(),
  /** These same balances stood already: nothing was posted. */
  replayed: z.boolean(),
});
export type OpeningBalancesPosted = z.infer<typeof openingBalancesPosted>;

const starting = {
  journal: journalView,
  /** How many times it has been replaced. */
  replacements: z.number().int(),
  mayReplace: z.boolean(),
};

export const startingMoneyView = z.object({
  startingMoney: z.object(starting).nullable(),
});
export type StartingMoneyView = z.infer<typeof startingMoneyView>;

export const startingMoneyPosted = z.object({
  ...starting,
  /** The journal that undid the one replaced, or null. */
  reversal: journalView.nullable(),
  /** These same figures stood already: nothing was posted. */
  replayed: z.boolean(),
});
export type StartingMoneyPosted = z.infer<typeof startingMoneyPosted>;

export const postingExceptionView = z.object({
  id,
  /** "sales.invoice.issued". */
  eventType: z.string(),
  product: z.string(),
  documentType: z.string(),
  documentId: z.string(),
  documentDate: z.string(),
  /** Why: "period_closed", "rule_missing"... */
  reason: z.string(),
  /** The line of the document it is about, from 1, or null. */
  line: z.number().int().nullable(),
  subject: z.string().nullable(),
  attempts: z.number().int(),
});
export type PostingExceptionView = z.infer<typeof postingExceptionView>;

export const postingExceptionList = z.object({
  exceptions: z.array(postingExceptionView),
});
export type PostingExceptionList = z.infer<typeof postingExceptionList>;

export const exceptionRetried = z.object({
  /** `exception`: it still cannot be posted, for the reason given. */
  outcome: z.enum(['posted', 'duplicate', 'exception']),
  journalId: id.nullable(),
  reason: z.string().nullable(),
});
export type ExceptionRetried = z.infer<typeof exceptionRetried>;

export const revaluationDone = z.object({
  /** Dated `asOf`: one per currency that needed one. */
  journals: z.array(journalView),
  /** Dated the next day: what is owed put back at its historical cost. */
  reversals: z.array(journalView),
  /** What is held in foreign money and was deliberately left out, and why. */
  notRevalued: z.array(
    z.object({ accountId: id, currency: z.string(), reason: z.string() }),
  ),
  /** True when the same request had already posted them. */
  replayed: z.boolean(),
});
export type RevaluationDone = z.infer<typeof revaluationDone>;
