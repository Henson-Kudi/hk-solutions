import { type SystemRole } from '@hk/country-packs/kernel';
import { type Result } from '@hk/platform/universal';
import { type Account, type Chart } from './account';
import { notImplemented } from './not-implemented';

/**
 * Changes to a chart, planned.
 *
 * Each function here takes the chart as it is and what someone wants, and
 * returns either the reason it cannot be done or the accounts as they must
 * be saved. Nothing is stored and no journal is posted here: the use cases
 * do that with the plan. What the ledger knows (whether an account has
 * postings, whether its balance is zero) is passed in as plain facts.
 */

// ── Adding an account ───────────────────────────────────────────────────────

export interface NewAccountInput {
  /** Made by the caller: a UUID v7 in production. */
  id: string;
  code: unknown;
  name: unknown;
  parentId: string | null;
  /** Needed for a top-level account. A sub-account has its parent's. */
  type?: unknown;
  /** A sub-account has its parent's unless one is given. */
  subtype?: unknown;
  frameworkClass?: string | null;
  /** A sub-account has its parent's unless one is given. */
  currency?: unknown;
  branchPolicy?: unknown;
  allowedBranchIds?: unknown;
  /**
   * True for the sub-account that takes over what its parent was used for:
   * the parent's balance, and its role. Needed, and allowed, only for the
   * first sub-account of an account that has postings or holds a role.
   */
  takesOverParent?: boolean;
}

export interface NewAccountContext {
  /** A pattern the country's framework imposes on codes. */
  codePattern?: RegExp | null;
  /** From the ledger: whether the parent has ever been posted to. */
  parentHasPostings: boolean;
  /**
   * Set when the person acts for one branch only. They may then add an
   * account only beneath one that is open to branch sub-accounts, and it
   * becomes that branch's own.
   */
  actingBranchId?: string | null;
}

/** What a parent hands to its first sub-account. */
export interface Takeover {
  fromAccountId: string;
  toAccountId: string;
  /** The role that moves with it, or null when the parent held none. */
  role: SystemRole | null;
  /**
   * True when the parent has postings: the ledger must post a reclass
   * journal that moves the parent's balance to the sub-account, so history
   * stays as it was and the balance sits where it can still be used.
   */
  reclassBalance: boolean;
}

export interface NewAccountPlan {
  /** The account to store. */
  account: Account;
  /** The parent as it must be saved, or null when it does not change. */
  parentAfter: Account | null;
  takeover: Takeover | null;
}

/**
 * Plans a new account.
 *
 * An account becomes a parent when its first sub-account is added, and a
 * parent cannot be posted to. So if it has postings or holds a role, that
 * first sub-account must be the one that takes them over.
 */
export const planNewAccount: (
  chart: Chart,
  input: NewAccountInput,
  context: NewAccountContext,
) => Result<NewAccountPlan> = () => notImplemented();

// ── Changing an account ─────────────────────────────────────────────────────

export interface AccountChanges {
  code?: unknown;
  name?: unknown;
  /** Given only to be refused: a type never changes. */
  type?: unknown;
  subtype?: unknown;
  frameworkClass?: string | null;
  currency?: unknown;
  branchPolicy?: unknown;
  allowedBranchIds?: unknown;
}

export interface AccountChangeContext {
  codePattern?: RegExp | null;
  /** From the ledger: whether the account has ever been posted to. */
  hasPostings: boolean;
  /** Set when the person acts for one branch only. */
  actingBranchId?: string | null;
}

/**
 * Plans a change to an account: its name, code, subtype, currency or
 * branch policy. Only what is given changes. Its type, its parent and its
 * role are not changed this way.
 */
export const planAccountChange: (
  chart: Chart,
  accountId: string,
  changes: AccountChanges,
  context: AccountChangeContext,
) => Result<Account> = () => notImplemented();

// ── Roles ───────────────────────────────────────────────────────────────────

export interface RoleAssignmentPlan {
  /** The account that held the role, without it, or null when none changes. */
  previous: Account | null;
  /** The account that now holds the role, or null when the role is left unheld. */
  holder: Account | null;
}

/**
 * Plans putting a role on an account, or taking it off every account
 * (`accountId` null). A role sits on one account, and only on one that can
 * be posted to: products find their accounts by role.
 */
export const planRoleAssignment: (
  chart: Chart,
  role: unknown,
  accountId: string | null,
  context: { requiredRoles: readonly SystemRole[] },
) => Result<RoleAssignmentPlan> = () => notImplemented();

// ── Archiving, restoring and deleting ───────────────────────────────────────

export interface RemovalPlan {
  /** The account as it must be saved. Absent from a deletion's plan. */
  account: Account;
  /** The parent as it must be saved, or null when it does not change. */
  parentAfter: Account | null;
}

/**
 * Plans archiving an account. It must hold no role, have no active
 * sub-account and have a zero balance. Archiving twice changes nothing.
 */
export const planArchive: (
  chart: Chart,
  accountId: string,
  context: { balanceIsZero: boolean },
) => Result<RemovalPlan> = () => notImplemented();

/**
 * Plans bringing an archived account back. Its parent must be active, and
 * must not have come into use as an account of its own in the meantime.
 */
export const planRestore: (
  chart: Chart,
  accountId: string,
  context: { parentHasPostings: boolean },
) => Result<RemovalPlan> = () => notImplemented();

/**
 * Plans deleting an account outright. Only an account that was never used:
 * one with postings is archived, never deleted.
 */
export const planDelete: (
  chart: Chart,
  accountId: string,
  context: { hasPostings: boolean },
) => Result<{ parentAfter: Account | null }> = () => notImplemented();
