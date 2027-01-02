import type { Account } from '@hk/core/accounts/domain';
import type { ChartTemplate, SystemRole } from '@hk/country-packs/kernel';

/** One business of one account. */
export interface BusinessScope {
  tenantId: string;
  businessId: string;
}

/**
 * Who is acting, as the gateway established it: core/identity's `authorize`
 * says whether the person is the owner, what they may do and which branches
 * they are limited to. The chart trusts it and does not look it up again.
 */
export interface Actor {
  userId: string;
  isOwner: boolean;
  permissions: readonly string[];
  /**
   * The branches the person's membership limits them to. Null or left out
   * means every branch.
   */
  branchIds?: readonly string[] | null;
}

/**
 * Runs work on a chart as one unit, inside one business: a tenant
 * transaction on the server, where row-level security shows that business's
 * accounts and no other's. Everything done inside it is kept together or
 * not at all. Called inside an open unit of work for the same business, it
 * joins it.
 */
export interface AccountsUnitOfWork {
  tenant<T>(scope: BusinessScope, action: () => Promise<T>): Promise<T>;
}

/**
 * The chart of accounts of the current business. Every implementation
 * passes accountRepositoryConformance. Calls run inside
 * AccountsUnitOfWork.tenant.
 */
export interface AccountRepository {
  /** Every account, archived ones included, by code. */
  list(): Promise<Account[]>;
  findById(accountId: string): Promise<Account | null>;
  /**
   * Stores new accounts, all or none. Rejects with ACCOUNTS_CODE_TAKEN when
   * the business already has an account with one of the codes, and with
   * ACCOUNTS_CHART_INVALID when a role would sit on two accounts or a
   * parent is not an account of this business.
   */
  insertMany(accounts: readonly Account[]): Promise<void>;
  /**
   * Saves a changed account and returns it at its next version.
   * `account.version` is the version that was read: when the stored one has
   * moved on, or the account is gone, it rejects with
   * ACCOUNTS_CHANGED_MEANWHILE. The same code and role rules as
   * `insertMany`. An account's type, parent and owning branch never change.
   */
  update(account: Account): Promise<Account>;
  /**
   * Removes an account for good. Rejects with ACCOUNTS_CHANGED_MEANWHILE
   * when it is gone or not at `version`, and with ACCOUNTS_HAS_CHILDREN
   * when other accounts still sit beneath it.
   */
  remove(accountId: string, version: number): Promise<void>;
  /**
   * Makes every other change to this business's chart wait until the unit
   * of work ends. A change reads the chart, checks it as a whole and writes
   * part of it back; without this, two changes at once could each be sound
   * alone and break a rule together.
   */
  lock(): Promise<void>;
}

/**
 * What the ledger knows about an account, and the one thing the chart asks
 * it to do. On the server this is core/ledger. Calls run inside
 * AccountsUnitOfWork.tenant, so a reclass journal is posted with the
 * change to the chart or not at all.
 */
export interface AccountLedger {
  /** Whether a journal line has ever been posted to the account. */
  hasPostings(accountId: string): Promise<boolean>;
  /** Whether the account's balance is zero, in every currency. */
  balanceIsZero(accountId: string): Promise<boolean>;
  /**
   * Posts the journal that moves the whole balance of one account to
   * another, at today's date. History is not rewritten. Posting twice with
   * the same key posts once.
   */
  reclassBalance(input: {
    fromAccountId: string;
    toAccountId: string;
    actorUserId: string;
    idempotencyKey: string;
  }): Promise<void>;
}

/** What a business's country and products ask of its chart. */
export interface ChartProfile {
  /** The country pack's chart, for a business that does not bring its own. */
  template: ChartTemplate;
  /** A pattern the country's framework imposes on codes, or null. */
  codePattern: RegExp | null;
  /** The roles the business's products post to. Each must be held. */
  requiredRoles: readonly SystemRole[];
  /**
   * The pack's roles by owner, `core` and each product, whatever the
   * business has turned on: what choosing products checks (ADR 0145).
   */
  productRoles: Readonly<Record<string, readonly SystemRole[]>>;
}

/**
 * Where the profile of the current business comes from: on the server, its
 * country's pack and the products it has turned on. Called inside
 * AccountsUnitOfWork.tenant.
 */
export interface ChartProfiles {
  current(): Promise<ChartProfile>;
}

/**
 * The business the chart belongs to. On the server this is core/tenancy.
 * Calls run inside AccountsUnitOfWork.tenant.
 */
export interface BusinessGate {
  /**
   * Rejects when the person may not be in the business now: while it is
   * being set up, only its owner may.
   */
  enter(actor: Actor): Promise<void>;
  /** Whether the business has an open branch with this id. */
  branchIsOpen(branchId: string): Promise<boolean>;
}

/** A change to a chart, for the business's audit trail. */
export interface AccountsAuditEvent {
  actorUserId: string;
  action: 'create' | 'update' | 'delete';
  /** "core.account" or "core.chart". */
  entityType: string;
  entityId: string;
  /** What changed: codes, counts and choices from fixed lists. */
  details: Record<string, string | number | boolean | null | string[]>;
}

/**
 * Where changes to a chart are recorded. On the server this is the
 * business's audit log (core/audit). Called inside
 * AccountsUnitOfWork.tenant, so the record commits with the change or not
 * at all.
 */
export interface AccountsAudit {
  record(scope: BusinessScope, event: AccountsAuditEvent): Promise<void>;
}
