import {
  accountById,
  type Account,
  type Chart,
} from '@hk/core/accounts/domain';
import type { SystemRole } from '@hk/country-packs/kernel';

/**
 * Third-party accounts: the collective accounts of customers and suppliers,
 * and the auxiliary ledger beneath them (ADR 0033, ADR 0034).
 *
 * Every line on a third-party account names the contact it belongs to, so
 * each customer's and supplier's own account (the lines that name them)
 * always adds up to the collective account. A line with no contact on such
 * an account is refused.
 *
 * Which accounts are third-party accounts: those holding one of the roles
 * below, and any account of the same type and subtype as one of those. A
 * group company kept under 4112 is a customers' account because 4112 is an
 * account of receivables like 4111 is.
 */

/** Whose account a line on a third-party account belongs to. */
export type PartyKind = 'customer' | 'supplier';

/** The roles held by third-party accounts, and whose accounts they are. */
export const THIRD_PARTY_ROLES: Readonly<Record<string, PartyKind>> = {
  'ar.trade': 'customer',
  customer_advances: 'customer',
  'ap.trade': 'supplier',
  supplier_advances: 'supplier',
};

/**
 * The roles whose account a contact may replace with a collective account
 * of its own: receivables and payables. Advances stay where the role is.
 */
export const COLLECTIVE_ROLES: Readonly<Record<string, PartyKind>> = {
  'ar.trade': 'customer',
  'ap.trade': 'supplier',
};

/** Whose account an account is, or null when it is not a third-party account. */
export const partyKindOf = (
  chart: Chart,
  account: Account,
): PartyKind | null => {
  if (account.systemRole !== null && account.systemRole in THIRD_PARTY_ROLES) {
    return THIRD_PARTY_ROLES[account.systemRole] ?? null;
  }
  for (const holder of chart) {
    if (
      holder.systemRole === null ||
      !(holder.systemRole in THIRD_PARTY_ROLES)
    ) {
      continue;
    }
    if (holder.type === account.type && holder.subtype === account.subtype) {
      return THIRD_PARTY_ROLES[holder.systemRole] ?? null;
    }
  }
  return null;
};

/** Whose account an account is, by its id. */
export const partyKindOfId = (
  chart: Chart,
  accountId: string,
): PartyKind | null => {
  const account = accountById(chart, accountId);
  return account ? partyKindOf(chart, account) : null;
};

/**
 * The collective accounts contacts have chosen: for a contact and the kind
 * of its account, the account its lines go to instead of the role's. Read
 * from core/contacts.
 */
export type CollectiveAccounts = ReadonlyMap<string, string>;

export const collectiveKey = (contactId: string, kind: PartyKind): string =>
  `${contactId}:${kind}`;

/** The account a rule's role resolves to for a line naming `contactId`. */
export const collectiveFor = (
  role: SystemRole,
  contactId: string | undefined,
  collectives: CollectiveAccounts | undefined,
): string | null => {
  const kind = COLLECTIVE_ROLES[role];
  if (!kind || contactId === undefined || !collectives) return null;
  return collectives.get(collectiveKey(contactId, kind)) ?? null;
};
