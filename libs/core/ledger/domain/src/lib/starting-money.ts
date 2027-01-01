import type { SystemRole } from '@hk/country-packs/kernel';
import { DomainError, err, type Result } from '@hk/platform/universal';
import { LEDGER_ERRORS } from './errors';
import {
  JOURNAL_RULES,
  type JournalDraft,
  type LedgerContext,
} from './journal';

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
export const BUSINESS_OWNERSHIPS = ['sole', 'company'] as const;
export type BusinessOwnership = (typeof BUSINESS_OWNERSHIPS)[number];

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

/**
 * Plans the starting money's journal.
 *
 * - Rejects with LEDGER_STARTING_MONEY_INVALID, `details.reason` one of
 *   `STARTING_MONEY_ISSUES`; for `role_missing`, `details.role` is the
 *   role.
 * - Everything a journal must respect is checked as for any journal
 *   (`validateJournal`): the date is in an open period, each account
 *   exists, takes postings and may be used by the line's branch.
 *
 * STUB until the code of ADR 0142: it refuses everything.
 */
export const planStartingMoney = (
  input: StartingMoneyInput,
  context: LedgerContext,
): Result<StartingMoneyPlan> => {
  void input;
  void context;
  return err(
    new DomainError(
      LEDGER_ERRORS.STARTING_MONEY_INVALID,
      'Starting money cannot be recorded yet.',
      { kind: 'validation', details: { reason: 'not_built' } },
    ),
  );
};
