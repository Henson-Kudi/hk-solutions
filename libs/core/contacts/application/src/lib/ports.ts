import type {
  AccountRole,
  CollectiveCandidate,
  Contact,
  ContactRole,
  ContactRules,
  ContactStatus,
  ContactUse,
} from '@hk/core/contacts/domain';

/** One business of one account. */
export interface BusinessScope {
  tenantId: string;
  businessId: string;
}

/**
 * Who is acting, as the gateway established it (core/identity's
 * `authorize`). Contacts trust it and do not look it up again.
 */
export interface Actor {
  userId: string;
  isOwner: boolean;
  permissions: readonly string[];
}

/**
 * Runs work on contacts as one unit, inside one business: a tenant
 * transaction on the server, a local one on a device. Called inside an
 * open unit of work for the same business, it joins it.
 */
export interface ContactsUnitOfWork {
  tenant<T>(scope: BusinessScope, action: () => Promise<T>): Promise<T>;
}

export interface ContactQuery {
  status?: ContactStatus;
  role?: ContactRole;
  /** Words the name contains, compared without case or accents. */
  search?: string;
  /** Contacts after this one, by name then id: for the next page. */
  after?: { nameKey: string; id: string } | null;
  limit: number;
}

/** What a new or changed contact might share with others. */
export interface ContactMatchQuery {
  phoneNumbers: readonly string[];
  emails: readonly string[];
  /** "key:VALUE". */
  taxIds: readonly string[];
  nameKey: string;
}

/**
 * The contacts of the current business. Every implementation passes
 * contactRepositoryConformance. Calls run inside ContactsUnitOfWork.tenant.
 */
export interface ContactRepository {
  findById(contactId: string): Promise<Contact | null>;
  /** By name, compared without case or accents, then by id. */
  list(query: ContactQuery): Promise<Contact[]>;
  /** The contacts that share a phone, an email, a registration number or a name key. */
  findMatches(query: ContactMatchQuery): Promise<Contact[]>;
  /** Rejects with CONTACTS_ID_TAKEN when the id is in use. */
  insert(contact: Contact): Promise<void>;
  /**
   * Saves a changed contact and returns it at its next version, or rejects
   * with CONTACTS_CHANGED_MEANWHILE when the stored one has moved on.
   */
  update(contact: Contact): Promise<Contact>;
  /**
   * The next number of the business's sequence of auxiliary accounts for a
   * role, with no gaps: given back if the unit of work fails.
   */
  nextAccountSequence(role: AccountRole): Promise<number>;
  /** The merchant's prefix for a role's new accounts, or null for the default. */
  getAccountPrefix(role: AccountRole): Promise<string | null>;
  setAccountPrefix(role: AccountRole, prefix: string | null): Promise<void>;
}

/**
 * What the country's pack says about contacts. On the server and on a
 * device, from the business's pack.
 */
export interface ContactProfiles {
  current(): Promise<ContactRules>;
}

/**
 * What the chart of accounts says. On the server this is core/accounts,
 * read in the same transaction.
 */
export interface ContactChart {
  /**
   * The code of the account holding the role's posting role (receivables
   * for customers, payables for suppliers): the default prefix of a new
   * account's number. Null when no account holds it.
   */
  defaultPrefix(role: AccountRole): Promise<string | null>;
  /** What the chart says about an account a contact's account may sit under. */
  candidate(accountId: string, role: AccountRole): Promise<CollectiveCandidate>;
}

/**
 * What other modules hold against a contact: open debts, an employment.
 * Until those modules exist, nothing.
 */
export interface ContactUsage {
  of(contactId: string): Promise<ContactUse>;
}

/** The business the contacts belong to. On the server this is core/tenancy. */
export interface BusinessGate {
  /** Rejects when the person may not be in the business now. */
  enter(actor: Actor): Promise<void>;
}

/** A change to a contact, for the business's audit trail. */
export interface ContactsAuditEvent {
  actorUserId: string;
  action: 'create' | 'update';
  /** "core.contact" or "core.contact_numbering". */
  entityType: string;
  entityId: string;
  /**
   * What changed: field names, roles, account numbers, times. Never a
   * phone number, an email address, a name or a document number.
   */
  details: Record<string, string | number | boolean | null | string[]>;
}

/**
 * Where changes to contacts are recorded. Called inside
 * ContactsUnitOfWork.tenant, so the record commits with the change or not
 * at all.
 */
export interface ContactsAudit {
  record(scope: BusinessScope, event: ContactsAuditEvent): Promise<void>;
}
