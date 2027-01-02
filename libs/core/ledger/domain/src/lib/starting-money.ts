import {
  accountById,
  accountWithRole,
  ancestorsOf,
  type Account,
  type Chart,
} from '@hk/core/accounts/domain';
import type { LegalFormOwnership, SystemRole } from '@hk/country-packs/kernel';
import {
  Decimal,
  DomainError,
  err,
  minorUnitsOf,
  ok,
  parseCurrencyCode,
  parseLocalDate,
  type Result,
} from '@hk/platform/universal';
import { LEDGER_ERRORS } from './errors';
import {
  JOURNAL_RULES,
  validateJournal,
  type JournalDraft,
  type JournalLine,
  type LedgerContext,
} from './journal';
import { judgePostingDate } from './periods';

/**
 * A new business's starting money (ADR 0142): the money its owners put in,
 * and the first costs they paid for it themselves, posted by core as one
 * GENERAL journal, for every business.
 *
 * - Each capital line is a debit to the money account it went into and a
 *   credit to the capital account.
 * - Each cost is a debit to the account it is for and a credit to the
 *   account of what is owed to the owners.
 * - Which capital account and which owed account is the business's
 *   ownership's (STARTING_MONEY_ROLES): a role, never a code.
 */

/** HK's own rules, the same for every business. */
export const STARTING_MONEY_RULES = {
  /** How many times the starting money may be replaced after it is posted. */
  replacements: 1,
  /** The most capital lines and costs together: each makes two lines. */
  maxItems: Math.floor(JOURNAL_RULES.maxLines / 2),
} as const;

/** Who owns the business, as its legal form says (ADR 0142). */
export const BUSINESS_OWNERSHIPS = [
  'sole',
  'company',
] as const satisfies readonly LegalFormOwnership[];
/** The country pack's, as each legal form gives it. */
export type BusinessOwnership = LegalFormOwnership;

/** The accounts the starting money goes to, by ownership. */
export const STARTING_MONEY_ROLES: Readonly<
  Record<BusinessOwnership, { capital: SystemRole; owed: SystemRole }>
> = {
  // SYSCOHADA 103 and 104: an individual enterprise's owner.
  sole: { capital: 'equity.owner_capital', owed: 'equity.owner_account' },
  // SYSCOHADA 101 and 462: a company, and what it owes its associates.
  company: { capital: 'equity.capital', owed: 'shareholders.current_account' },
};

/** Why starting money cannot be planned. */
export const STARTING_MONEY_ISSUES = [
  /** No capital and no cost. */
  'nothing',
  /** More capital lines and costs than `STARTING_MONEY_RULES.maxItems`. */
  'too_many_lines',
  /** An amount is not above zero, or has more decimals than the currency. */
  'amount_invalid',
  /** The same account and branch twice in one list. */
  'line_repeated',
  /** Capital paid into an account that is not cash, bank or mobile money. */
  'not_a_money_account',
  /** A cost on an account that is neither an expense nor an asset other than money. */
  'cost_account_invalid',
  /** The chart has no account for the role the ownership needs. */
  'role_missing',
  /** The business's legal form does not say who owns it. */
  'ownership_unknown',
  /** The date is not a date. */
  'date_invalid',
  /** The date is after the business's today. */
  'date_in_future',
  /** The date is before the first day of the business's books. */
  'before_books',
] as const;
export type StartingMoneyIssue = (typeof STARTING_MONEY_ISSUES)[number];

/** Money the owners put in, and the account it went into. */
export interface StartingCapital {
  accountId: string;
  branchId: string;
  /** In the functional currency: above zero. */
  amount: unknown;
}

/** A cost the owners paid themselves, and the account it is for. */
export interface StartingCost {
  accountId: string;
  branchId: string;
  /** In the functional currency: above zero. */
  amount: unknown;
  /** What it was: "Notary's fees". */
  memo?: string;
}

export interface StartingMoneyInput {
  /** The day the money came in: "2026-03-10". */
  date: unknown;
  ownership: BusinessOwnership;
  capital: readonly StartingCapital[];
  costs: readonly StartingCost[];
  /** 1 for the first posting; 2 for the one that replaces it. */
  sequence: number;
  /** The business's own date today. */
  today: string;
}

export interface StartingMoneyPlan {
  /** The journal, ready to be stored. */
  draft: JournalDraft;
  /** The capital paid in, in all. */
  capital: string;
  /** The costs the owners paid, in all. */
  costs: string;
}

/** The event starting money is posted as: one per sequence. */
export const startingMoneyEventId = (sequence: number): string =>
  `core:business:starting_money:${sequence}`;

/** The event the journal that undoes a starting money is posted as. */
export const startingMoneyReversalEventId = (sequence: number): string =>
  `core:business:starting_money:${sequence}:reversal`;

const MONEY_SUBTYPES: ReadonlySet<string> = new Set([
  'CASH',
  'BANK',
  'MOBILE_MONEY',
]);

/** An asset that is cash, bank or mobile money, itself or by its parents. */
export const isMoneyAccount = (chart: Chart, account: Account): boolean =>
  account.type === 'ASSET' &&
  [account, ...ancestorsOf(chart, account)].some((one) =>
    MONEY_SUBTYPES.has(one.subtype),
  );

const invalid = (
  reason: StartingMoneyIssue,
  more: Record<string, unknown> = {},
): Result<never> =>
  err(
    new DomainError(
      LEDGER_ERRORS.STARTING_MONEY_INVALID,
      'The starting money cannot be recorded as given.',
      { kind: 'validation', details: { reason, ...more } },
    ),
  );

/**
 * Plans the starting money's journal.
 *
 * - Rejects with LEDGER_STARTING_MONEY_INVALID, `details.reason` one of
 *   `STARTING_MONEY_ISSUES`; for `role_missing`, `details.role` is the
 *   role.
 * - Everything a journal must respect is checked as for any journal
 *   (`validateJournal`): the date is in an open period, each account
 *   exists, takes postings and may be used by the line's branch.
 * - Capital lines come first, then costs, each as its debit line and then
 *   its credit line, in the order given.
 */
export const planStartingMoney = (
  input: StartingMoneyInput,
  context: LedgerContext,
): Result<StartingMoneyPlan> => {
  const items = input.capital.length + input.costs.length;
  if (items === 0) return invalid('nothing');
  if (items > STARTING_MONEY_RULES.maxItems) return invalid('too_many_lines');

  const roles = STARTING_MONEY_ROLES[input.ownership];
  if (!roles) return invalid('ownership_unknown');

  const date =
    typeof input.date === 'string' ? parseLocalDate(input.date) : null;
  if (!date?.ok) return invalid('date_invalid');
  const postingDate: string = date.value;
  if (postingDate > input.today) return invalid('date_in_future');
  const firstDay = context.periods.reduce<string | null>(
    (first, period) =>
      first === null || period.startDate < first ? period.startDate : first,
    null,
  );
  if (firstDay === null || postingDate < firstDay) {
    return invalid('before_books');
  }

  const functional = parseCurrencyCode(context.functionalCurrency);
  const scale = functional.ok ? minorUnitsOf(functional.value) : 0;
  /** Above zero, to the currency's decimals; null when it is not that. */
  const amountOf = (value: unknown): Decimal | null => {
    const parsed =
      typeof value === 'string' ? Decimal.parse(value) : { ok: false as const };
    return !parsed.ok ||
      !parsed.value.isPositive() ||
      parsed.value.decimalPlaces() > scale
      ? null
      : parsed.value;
  };

  type Item = StartingCapital & { memo?: string };
  /** Checks a list; returns its amounts, or the reason it is refused. */
  const check = (
    list: readonly Item[],
    fits: (account: Account) => boolean,
    wrong: StartingMoneyIssue,
  ): Decimal[] | StartingMoneyIssue => {
    const amounts: Decimal[] = [];
    const seen = new Set<string>();
    for (const item of list) {
      const amount = amountOf(item.amount);
      if (!amount) return 'amount_invalid';
      const key = `${item.accountId}|${item.branchId}`;
      if (seen.has(key)) return 'line_repeated';
      seen.add(key);
      const account = accountById(context.chart, item.accountId);
      // An account the chart does not have is the journal's to refuse.
      if (account && !fits(account)) return wrong;
      amounts.push(amount);
    }
    return amounts;
  };
  const capitalAmounts = check(
    input.capital,
    (account) => isMoneyAccount(context.chart, account),
    'not_a_money_account',
  );
  if (!Array.isArray(capitalAmounts)) return invalid(capitalAmounts);
  const costAmounts = check(
    input.costs,
    (account) =>
      account.type === 'EXPENSE' ||
      (account.type === 'ASSET' && !isMoneyAccount(context.chart, account)),
    'cost_account_invalid',
  );
  if (!Array.isArray(costAmounts)) return invalid(costAmounts);

  /** The account of a role, when the journal needs it. */
  const roleAccount = (role: SystemRole, needed: boolean) =>
    needed ? accountWithRole(context.chart, role) : undefined;
  const capitalAccount = roleAccount(roles.capital, input.capital.length > 0);
  if (input.capital.length > 0 && !capitalAccount) {
    return invalid('role_missing', { role: roles.capital });
  }
  const owedAccount = roleAccount(roles.owed, input.costs.length > 0);
  if (input.costs.length > 0 && !owedAccount) {
    return invalid('role_missing', { role: roles.owed });
  }

  const lines: JournalLine[] = [];
  const pair = (
    debitAccount: string,
    creditAccount: string,
    branchId: string,
    amount: Decimal,
    memo: string | undefined,
  ) => {
    const value = amount.toFixed(scale);
    const note = memo === undefined ? {} : { memo };
    lines.push(
      {
        accountId: debitAccount,
        debit: value,
        credit: '0',
        amountTxn: value,
        branchId,
        ...note,
      },
      {
        accountId: creditAccount,
        debit: '0',
        credit: value,
        amountTxn: `-${value}`,
        branchId,
        ...note,
      },
    );
  };
  input.capital.forEach((item, at) => {
    pair(
      item.accountId,
      capitalAccount?.id ?? '',
      item.branchId,
      capitalAmounts[at] as Decimal,
      undefined,
    );
  });
  input.costs.forEach((item, at) => {
    pair(
      item.accountId,
      owedAccount?.id ?? '',
      item.branchId,
      costAmounts[at] as Decimal,
      item.memo,
    );
  });

  const total = (amounts: Decimal[]) =>
    amounts
      .reduce((sum, one) => sum.plus(one), Decimal.from('0'))
      .toFixed(scale);
  const eventId = startingMoneyEventId(input.sequence);
  const period = judgePostingDate(postingDate, context).period;
  const draft = validateJournal(
    {
      journalType: 'GENERAL',
      postingDate,
      documentDate: postingDate,
      periodId: period?.id ?? '',
      source: {
        product: 'core',
        documentType: 'core.starting_money',
        documentId: eventId,
        eventId,
      },
      currency: context.functionalCurrency,
      exchangeRate: '1',
      lines,
    },
    context,
  );
  return draft.ok
    ? ok({
        draft: draft.value,
        capital: total(capitalAmounts),
        costs: total(costAmounts),
      })
    : draft;
};
