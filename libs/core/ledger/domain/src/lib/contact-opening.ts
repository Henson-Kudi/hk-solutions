import type { Result } from '@hk/platform/universal';
import type { JournalDraft, LedgerContext } from './journal';
import type { PartyKind } from './third-party';

/**
 * A contact's opening balance (ADR 0035): what a customer owed the business,
 * or the business a supplier, when the contact was added after onboarding.
 *
 * One OPENING journal of two lines: the contact's collective account,
 * naming the contact, and the account the business chose for the other
 * side, an equity account such as capital or retained earnings.
 *
 * This is a money-path change, so its failure-path tests were written,
 * reviewed and merged first. Each function has its final name, parameters
 * and result, and throws.
 */

const notImplemented = (): never => {
  throw new Error(
    'core/ledger contact opening balances are not implemented yet (ADR 0035).',
  );
};

/** Which way the balance runs. */
export const OPENING_SIDES = ['owed_to_us', 'owed_by_us'] as const;
export type OpeningSide = (typeof OPENING_SIDES)[number];

/** Why an opening balance cannot be planned. */
export const OPENING_ISSUES = [
  /** The amount is not a positive decimal of the currency's smallest unit. */
  'amount_invalid',
  /** The side is neither owed_to_us nor owed_by_us. */
  'side_invalid',
  /** The contact's account is not a customers' (or suppliers') account. */
  'collective_invalid',
  /** The other side is not an equity account the business can post to. */
  'offset_invalid',
] as const;
export type OpeningIssue = (typeof OPENING_ISSUES)[number];

export interface ContactOpeningInput {
  contactId: string;
  kind: PartyKind;
  /** The contact's own collective account, or null for its role's. */
  collectiveAccountId: string | null;
  /** In the functional currency: "150000.00". */
  amount: unknown;
  side: unknown;
  /** Capital, retained earnings or another equity account. */
  offsetAccountId: string;
  branchId: string;
  postingDate: unknown;
}

/** The event an opening balance is posted as: once per contact and kind. */
export const contactOpeningEventId = (
  contactId: string,
  kind: PartyKind,
): string => `core:contact:${contactId}:${kind}:opening`;

export const planContactOpening: (
  input: ContactOpeningInput,
  context: LedgerContext,
) => Result<JournalDraft> = () => notImplemented();
