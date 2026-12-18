import type { Account } from '@hk/core/accounts/domain';
import type { AuditLog } from '@hk/core/audit/application';
import type {
  ContactChart,
  ContactProfiles,
  ContactRepository,
  ContactsAudit,
  ContactUsage,
} from '@hk/core/contacts/application';
import type { AccountRole } from '@hk/core/contacts/domain';
import type { CollectiveAccountsReader } from '@hk/core/ledger/application';
import { COLLECTIVE_ROLES, collectiveKey } from '@hk/core/ledger/domain';
import {
  GENERIC_ADDRESS_FORMAT,
  type CountryPack,
} from '@hk/country-packs/kernel';
import type { Result } from '@hk/platform/universal';

/**
 * What core/contacts asks of the rest of core (ADR 0033), put together from
 * the parts that answer it: the country pack, the chart of accounts, the
 * ledger and the audit log. Every call runs inside the unit of work the
 * asking use case has open.
 */

/** The account holding the role's posting role: 411 for customers, 401 for suppliers. */
const roleAccount = (
  chart: readonly Account[],
  role: AccountRole,
): Account | undefined =>
  chart.find(
    (account) =>
      account.status === 'ACTIVE' &&
      account.systemRole !== null &&
      COLLECTIVE_ROLES[account.systemRole] === role,
  );

/** What the pack of the business's country says about its contacts. */
export const createPackContactProfiles = (options: {
  business: { current(): Promise<{ country: string }> };
  packs: {
    find(
      code: string,
    ): Result<Pick<CountryPack, 'code' | 'contacts' | 'address'>>;
  };
}): ContactProfiles => ({
  current: async () => {
    const business = await options.business.current();
    const pack = options.packs.find(business.country);
    if (!pack.ok) throw pack.error;
    return {
      country: pack.value.code,
      documentTypes: (pack.value.contacts?.identityDocuments ?? []).map(
        (document) => document.key,
      ),
      // A contact abroad, in a country without a pack, writes the generic way.
      addressFormat: (country) => {
        const its = options.packs.find(country);
        return its.ok ? its.value.address : GENERIC_ADDRESS_FORMAT;
      },
    };
  },
});

/** The chart's facts contacts need: default prefixes, and which accounts may be collective. */
export const createChartContacts = (chart: {
  chart(): Promise<Account[]>;
}): ContactChart => ({
  defaultPrefix: async (role) =>
    roleAccount(await chart.chart(), role)?.code ?? null,
  candidate: async (accountId, role) => {
    const accounts = await chart.chart();
    const account = accounts.find((one) => one.id === accountId);
    if (!account) {
      return {
        exists: false,
        postable: false,
        sameTypeAsRole: false,
        branchOwned: false,
      };
    }
    return {
      exists: true,
      postable: account.isPostable && account.status === 'ACTIVE',
      sameTypeAsRole: account.type === roleAccount(accounts, role)?.type,
      branchOwned: account.ownerBranchId !== null,
    };
  },
});

/**
 * What depends on a contact. Nothing yet: open debts come with the ledger's
 * balances per contact, employments with HR (ADR 0033).
 */
export const createNoContactUsage = (): ContactUsage => ({
  of: async () => ({ rolesInUse: [] }),
});

/** The ledger's reader of the collective accounts contacts have chosen. */
export const createContactCollectives = (
  contacts: Pick<ContactRepository, 'findById'>,
): CollectiveAccountsReader => ({
  forContacts: async (contactIds) => {
    const chosen = new Map<string, string>();
    for (const contactId of new Set(contactIds)) {
      const contact = await contacts.findById(contactId);
      for (const account of contact?.accounts ?? []) {
        if (account.collectiveAccountId !== null) {
          chosen.set(
            collectiveKey(contactId, account.role),
            account.collectiveAccountId,
          );
        }
      }
    }
    return chosen;
  },
});

/**
 * Sends what people do to contacts into the business's audit log. Names the
 * fields changed, never their values: contacts hold personal data.
 */
export const createContactsAudit = (
  log: Pick<AuditLog, 'record'>,
): ContactsAudit => ({
  record: async (scope, event) => {
    await log.record(scope, {
      actor: { type: 'user', id: event.actorUserId },
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId,
      details: event.details,
    });
  },
});
