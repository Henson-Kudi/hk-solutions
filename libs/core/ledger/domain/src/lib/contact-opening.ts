import { accountById, accountWithRole } from '@hk/core/accounts/domain';
import {
  Decimal,
  DomainError,
  err,
  minorUnitsOf,
  parseCurrencyCode,
  type Result,
} from '@hk/platform/universal';
import { LEDGER_ERRORS } from './errors';
import {
  validateJournal,
  type JournalDraft,
  type JournalLine,
  type LedgerContext,
} from './journal';
import { judgePostingDate } from './periods';
import { partyKindOf, type PartyKind } from './third-party';

/**
 * A contact's opening balance (ADR 0035): what a customer owed the business,
 * or the business a supplier, when the contact was added after onboarding.
 *
 * One OPENING journal of two lines: the contact's collective account,
 * naming the contact, and the account the business chose for the other
 * side, an equity account such as capital or retained earnings.
 */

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

const ROLE_OF: Readonly<Record<PartyKind, 'ar.trade' | 'ap.trade'>> = {
  customer: 'ar.trade',
  supplier: 'ap.trade',
};

/** The result of the year is the closing's to compute, never an opening's. */
const NEVER_AN_OFFSET = 'equity.current_year_result';

const invalid = (reason: OpeningIssue): Result<JournalDraft> =>
  err(
    new DomainError(
      LEDGER_ERRORS.OPENING_INVALID,
      'The opening balance cannot be recorded.',
      { kind: 'validation', details: { reason } },
    ),
  );

export const planContactOpening = (
  input: ContactOpeningInput,
  context: LedgerContext,
): Result<JournalDraft> => {
  const functional = parseCurrencyCode(context.functionalCurrency);
  const scale = functional.ok ? minorUnitsOf(functional.value) : 0;
  const amount =
    typeof input.amount === 'string'
      ? Decimal.parse(input.amount)
      : { ok: false as const };
  if (
    !amount.ok ||
    !amount.value.isPositive() ||
    amount.value.decimalPlaces() > scale
  ) {
    return invalid('amount_invalid');
  }
  if (!OPENING_SIDES.includes(input.side as OpeningSide)) {
    return invalid('side_invalid');
  }
  const side = input.side as OpeningSide;

  const collective =
    input.collectiveAccountId === null
      ? accountWithRole(context.chart, ROLE_OF[input.kind])
      : accountById(context.chart, input.collectiveAccountId);
  if (!collective || partyKindOf(context.chart, collective) !== input.kind) {
    return invalid('collective_invalid');
  }

  const offset = accountById(context.chart, input.offsetAccountId);
  if (
    !offset ||
    offset.type !== 'EQUITY' ||
    offset.systemRole === NEVER_AN_OFFSET
  ) {
    return invalid('offset_invalid');
  }

  // What a customer owes us, and what a supplier is owed back, are debits
  // on their account; the other way round, credits.
  const debitParty = side === 'owed_to_us';
  const value = amount.value.toFixed(scale);
  const signed = amount.value.toString();
  const party: JournalLine = {
    accountId: collective.id,
    debit: debitParty ? value : '0',
    credit: debitParty ? '0' : value,
    amountTxn: debitParty ? signed : `-${signed}`,
    branchId: input.branchId,
    contactId: input.contactId,
  };
  const other: JournalLine = {
    accountId: offset.id,
    debit: debitParty ? '0' : value,
    credit: debitParty ? value : '0',
    amountTxn: debitParty ? `-${signed}` : signed,
    branchId: input.branchId,
  };

  const postingDate = String(input.postingDate);
  const periodId = judgePostingDate(postingDate, context).period?.id ?? '';
  const eventId = contactOpeningEventId(input.contactId, input.kind);
  return validateJournal(
    {
      journalType: 'OPENING',
      postingDate,
      documentDate: postingDate,
      periodId,
      source: {
        product: 'core',
        documentType: 'contact.opening',
        documentId: input.contactId,
        eventId,
      },
      currency: context.functionalCurrency,
      exchangeRate: '1',
      lines: [party, other],
    },
    context,
  );
};
