import { isSystemRole, type SystemRole } from '@hk/country-packs/kernel';
import { err, ok, type Result } from '@hk/platform/universal';
import {
  ACCOUNT_RULES,
  accountById,
  accountWithRole,
  activeChildrenOf,
  childrenOf,
  depthOf,
  descendantsOf,
  type Account,
  type Chart,
} from './account';
import { branchMayExtend } from './branch';
import { ACCOUNT_ERRORS } from './errors';
import {
  accountFailure,
  isAccountType,
  parseAccountCode,
  parseAccountCurrency,
  parseAccountName,
  parseBranchPolicy,
  parseSubtype,
} from './fields';

/**
 * Changes to a chart, planned.
 *
 * Each function here takes the chart as it is and what someone wants, and
 * returns either the reason it cannot be done or the accounts as they must
 * be saved. Nothing is stored and no journal is posted here: the use cases
 * do that with the plan. What the ledger knows (whether an account has
 * postings, whether its balance is zero) is passed in as plain facts.
 */

const fail = accountFailure;

const notFound = () =>
  fail(ACCOUNT_ERRORS.ACCOUNT_NOT_FOUND, 'The account was not found.');

const locked = () =>
  fail(
    ACCOUNT_ERRORS.LOCKED,
    'This is a system account: its code, role and subtype are fixed, and it cannot be removed.',
  );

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
export const planNewAccount = (
  chart: Chart,
  input: NewAccountInput,
  context: NewAccountContext,
): Result<NewAccountPlan> => {
  if (chart.length >= ACCOUNT_RULES.maxAccounts) {
    return err(
      fail(
        ACCOUNT_ERRORS.CHART_INVALID,
        'The chart has as many accounts as are allowed.',
        { max: ACCOUNT_RULES.maxAccounts },
      ),
    );
  }
  const code = parseAccountCode(input.code, context.codePattern);
  if (!code.ok) return code;
  if (chart.some((account) => account.code === code.value)) {
    return err(
      fail(
        ACCOUNT_ERRORS.CODE_TAKEN,
        'The business already has an account with this code.',
      ),
    );
  }
  const name = parseAccountName(input.name);
  if (!name.ok) return name;

  const actingBranchId = context.actingBranchId ?? null;
  let parent: Account | null = null;
  if (input.parentId !== null) {
    parent = accountById(chart, input.parentId) ?? null;
    if (!parent) {
      return err(
        fail(
          ACCOUNT_ERRORS.PARENT_NOT_FOUND,
          'The parent account was not found.',
        ),
      );
    }
    if (parent.status !== 'ACTIVE') {
      return err(
        fail(
          ACCOUNT_ERRORS.PARENT_ARCHIVED,
          'A sub-account cannot be added under an archived account.',
        ),
      );
    }
    if (depthOf(chart, parent) + 1 >= ACCOUNT_RULES.maxDepth) {
      return err(
        fail(
          ACCOUNT_ERRORS.TOO_DEEP,
          'Sub-accounts cannot be nested any deeper.',
        ),
      );
    }
  }

  // ── type, subtype, currency: a sub-account follows its parent ──
  let type;
  if (parent) {
    if (input.type !== undefined && input.type !== parent.type) {
      return err(
        fail(
          ACCOUNT_ERRORS.TYPE_DIFFERS_FROM_PARENT,
          'A sub-account has the type of its parent.',
        ),
      );
    }
    type = parent.type;
  } else {
    if (!isAccountType(input.type)) {
      return err(
        fail(
          ACCOUNT_ERRORS.TYPE_INVALID,
          'Choose what kind of account this is: asset, liability, equity, income or expense.',
        ),
      );
    }
    type = input.type;
  }
  const subtype =
    input.subtype === undefined && parent
      ? ok(parent.subtype)
      : parseSubtype(input.subtype);
  if (!subtype.ok) return subtype;
  const currency =
    input.currency === undefined && parent
      ? ok(parent.currency)
      : parseAccountCurrency(input.currency);
  if (!currency.ok) return currency;
  if (
    parent &&
    parent.currency !== null &&
    currency.value !== parent.currency
  ) {
    return err(
      fail(
        ACCOUNT_ERRORS.CURRENCY_INVALID,
        'A sub-account of an account kept in one currency is kept in that currency.',
      ),
    );
  }

  // ── branches ──
  const inBranchTree = parent !== null && parent.ownerBranchId !== null;
  let ownerBranchId: string | null = parent?.ownerBranchId ?? null;
  if (actingBranchId !== null) {
    if (!parent || !branchMayExtend(chart, parent, actingBranchId)) {
      return err(
        fail(
          ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED,
          'A branch can add accounts only beneath an account that is open to branch sub-accounts.',
        ),
      );
    }
    ownerBranchId = actingBranchId;
  }
  const askedPolicy =
    input.branchPolicy !== undefined || input.allowedBranchIds !== undefined;
  if (
    ownerBranchId !== null &&
    askedPolicy &&
    input.branchPolicy !== 'INHERIT'
  ) {
    return err(
      fail(
        ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED,
        'A branch’s own account cannot have a branch policy of its own.',
      ),
    );
  }
  const policy = parseBranchPolicy(
    input.branchPolicy ?? 'INHERIT',
    ownerBranchId !== null ? null : input.allowedBranchIds,
  );
  if (!policy.ok) return policy;

  // ── the first sub-account of an account that is in use ──
  const parentInUse =
    parent !== null &&
    activeChildrenOf(chart, parent.id).length === 0 &&
    (context.parentHasPostings || parent.systemRole !== null);
  const takesOver = input.takesOverParent === true;

  if (
    takesOver &&
    !(parent && activeChildrenOf(chart, parent.id).length === 0)
  ) {
    return err(
      fail(
        ACCOUNT_ERRORS.HEIR_NOT_NEEDED,
        'Only the first sub-account of an account can take over its balance and role.',
      ),
    );
  }
  if (parentInUse && !takesOver) {
    return err(
      fail(
        ACCOUNT_ERRORS.PARENT_NEEDS_HEIR,
        'This account is in use. Its first sub-account must take over its balance and its role.',
        {
          hasPostings: context.parentHasPostings,
          holdsRole: parent?.systemRole !== null,
        },
      ),
    );
  }
  if (parentInUse && takesOver && ownerBranchId !== null && !inBranchTree) {
    // What the business as a whole used cannot be handed to one branch.
    return err(
      fail(
        ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED,
        'A branch’s own account cannot take over an account the whole business uses.',
      ),
    );
  }

  const takeover: Takeover | null =
    parent && parentInUse && takesOver
      ? {
          fromAccountId: parent.id,
          toAccountId: input.id,
          role: parent.systemRole,
          reclassBalance: context.parentHasPostings,
        }
      : null;

  const account: Account = {
    id: input.id,
    code: code.value,
    name: name.value,
    type,
    subtype: subtype.value,
    frameworkClass: input.frameworkClass ?? parent?.frameworkClass ?? null,
    parentId: parent?.id ?? null,
    isPostable: true,
    systemRole: takeover?.role ?? null,
    // The role stays as fixed on the sub-account as it was on the parent.
    locked: takeover?.role != null && parent !== null && parent.locked,
    branchPolicy: policy.value.branchPolicy,
    allowedBranchIds: policy.value.allowedBranchIds,
    ownerBranchId,
    currency: currency.value,
    status: 'ACTIVE',
    version: 1,
  };

  const parentChanges =
    parent !== null && (parent.isPostable || takeover?.role != null);
  return ok({
    account,
    parentAfter:
      parent && parentChanges
        ? { ...parent, isPostable: false, systemRole: null }
        : null,
    takeover,
  });
};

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
export const planAccountChange = (
  chart: Chart,
  accountId: string,
  changes: AccountChanges,
  context: AccountChangeContext,
): Result<Account> => {
  const account = accountById(chart, accountId);
  if (!account) return err(notFound());
  if (account.status !== 'ACTIVE') {
    return err(
      fail(
        ACCOUNT_ERRORS.ARCHIVED,
        'This account is archived. Restore it before changing it.',
      ),
    );
  }
  const actingBranchId = context.actingBranchId ?? null;
  if (actingBranchId !== null && account.ownerBranchId !== actingBranchId) {
    return err(
      fail(
        ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED,
        'A branch can change only the accounts it added for itself.',
      ),
    );
  }
  if (changes.type !== undefined && changes.type !== account.type) {
    return err(
      fail(ACCOUNT_ERRORS.TYPE_FIXED, 'An account’s type cannot be changed.'),
    );
  }

  let next: Account = account;

  if (changes.code !== undefined) {
    const code = parseAccountCode(changes.code, context.codePattern);
    if (!code.ok) return code;
    if (code.value !== account.code) {
      if (account.locked) return err(locked());
      if (
        chart.some(
          (other) => other.id !== account.id && other.code === code.value,
        )
      ) {
        return err(
          fail(
            ACCOUNT_ERRORS.CODE_TAKEN,
            'The business already has an account with this code.',
          ),
        );
      }
      next = { ...next, code: code.value };
    }
  }
  if (changes.name !== undefined) {
    const name = parseAccountName(changes.name);
    if (!name.ok) return name;
    next = { ...next, name: name.value };
  }
  if (changes.subtype !== undefined) {
    const subtype = parseSubtype(changes.subtype);
    if (!subtype.ok) return subtype;
    if (subtype.value !== account.subtype) {
      if (account.locked) return err(locked());
      next = { ...next, subtype: subtype.value };
    }
  }
  if (changes.frameworkClass !== undefined) {
    next = { ...next, frameworkClass: changes.frameworkClass };
  }
  if (changes.currency !== undefined) {
    const currency = parseAccountCurrency(changes.currency);
    if (!currency.ok) return currency;
    if (currency.value !== account.currency) {
      if (context.hasPostings) {
        return err(
          fail(
            ACCOUNT_ERRORS.CURRENCY_FIXED,
            'The currency of an account with postings cannot be changed.',
          ),
        );
      }
      const parent =
        account.parentId === null ? null : accountById(chart, account.parentId);
      if (
        parent &&
        parent.currency !== null &&
        currency.value !== parent.currency
      ) {
        return err(
          fail(
            ACCOUNT_ERRORS.CURRENCY_INVALID,
            'A sub-account of an account kept in one currency is kept in that currency.',
          ),
        );
      }
      next = { ...next, currency: currency.value };
    }
  }
  if (
    changes.branchPolicy !== undefined ||
    changes.allowedBranchIds !== undefined
  ) {
    const policy = parseBranchPolicy(
      changes.branchPolicy ?? account.branchPolicy,
      changes.allowedBranchIds === undefined
        ? changes.branchPolicy === undefined ||
          changes.branchPolicy === account.branchPolicy
          ? account.allowedBranchIds
          : null
        : changes.allowedBranchIds,
    );
    if (!policy.ok) return policy;
    const same =
      policy.value.branchPolicy === account.branchPolicy &&
      JSON.stringify(policy.value.allowedBranchIds) ===
        JSON.stringify(account.allowedBranchIds);
    if (!same) {
      if (actingBranchId !== null || account.ownerBranchId !== null) {
        return err(
          fail(
            ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED,
            'A branch’s own account cannot have a branch policy of its own.',
          ),
        );
      }
      // Branch sub-accounts beneath it rely on the policy as it stands.
      if (
        account.branchPolicy === 'BRANCH_EXTENDABLE' &&
        policy.value.branchPolicy !== 'BRANCH_EXTENDABLE' &&
        descendantsOf(chart, account.id).some(
          (item) => item.ownerBranchId !== null,
        )
      ) {
        return err(
          fail(
            ACCOUNT_ERRORS.BRANCH_POLICY_IN_USE,
            'Branches have sub-accounts beneath this account. Archive or remove them first.',
          ),
        );
      }
      next = { ...next, ...policy.value };
    }
  }
  return ok(next);
};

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
export const planRoleAssignment = (
  chart: Chart,
  role: unknown,
  accountId: string | null,
  context: { requiredRoles: readonly SystemRole[] },
): Result<RoleAssignmentPlan> => {
  if (!isSystemRole(role)) {
    return err(
      fail(
        ACCOUNT_ERRORS.ROLE_UNKNOWN,
        'That is not a role an account can hold.',
      ),
    );
  }
  const current = accountWithRole(chart, role) ?? null;
  if (current && current.id === accountId) {
    return ok({ previous: null, holder: null });
  }
  if (current?.locked) {
    return err(
      fail(
        ACCOUNT_ERRORS.ROLE_LOCKED,
        'This role is on a system account and cannot be moved.',
      ),
    );
  }
  const previous = current ? { ...current, systemRole: null } : null;

  if (accountId === null) {
    if (context.requiredRoles.includes(role)) {
      return err(
        fail(
          ACCOUNT_ERRORS.ROLE_REQUIRED,
          'The products this business uses need this role. Move it to another account instead.',
        ),
      );
    }
    return ok({ previous, holder: null });
  }

  const target = accountById(chart, accountId);
  if (!target) return err(notFound());
  if (
    target.status !== 'ACTIVE' ||
    !target.isPostable ||
    activeChildrenOf(chart, target.id).length > 0
  ) {
    return err(
      fail(
        ACCOUNT_ERRORS.ROLE_NEEDS_POSTABLE,
        'A role goes on an active account with no sub-accounts.',
      ),
    );
  }
  if (target.ownerBranchId !== null) {
    return err(
      fail(
        ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED,
        'A role is for the whole business and cannot sit on a branch’s own account.',
      ),
    );
  }
  if (target.systemRole !== null) {
    return err(
      fail(
        ACCOUNT_ERRORS.HOLDS_ROLE,
        'That account already holds another role. An account holds one.',
      ),
    );
  }
  return ok({ previous, holder: { ...target, systemRole: role } });
};

// ── Archiving, restoring and deleting ───────────────────────────────────────

export interface RemovalPlan {
  /** The account as it must be saved. Absent from a deletion's plan. */
  account: Account;
  /** The parent as it must be saved, or null when it does not change. */
  parentAfter: Account | null;
}

/** The parent once `leaving` is no longer an active sub-account of it. */
const parentWithout = (chart: Chart, leaving: Account): Account | null => {
  const parent =
    leaving.parentId === null ? null : accountById(chart, leaving.parentId);
  if (!parent || parent.status !== 'ACTIVE') return null;
  const others = activeChildrenOf(chart, parent.id).filter(
    (item) => item.id !== leaving.id,
  );
  // With no active sub-account left, it can be posted to again.
  return others.length === 0 && !parent.isPostable
    ? { ...parent, isPostable: true }
    : null;
};

const refuseRemoval = (account: Account) => {
  if (account.locked) return locked();
  if (account.systemRole !== null) {
    return fail(
      ACCOUNT_ERRORS.HOLDS_ROLE,
      'This account holds a role. Move the role to another account first.',
    );
  }
  return null;
};

/**
 * Plans archiving an account. It must hold no role, have no active
 * sub-account and have a zero balance. Archiving twice changes nothing.
 */
export const planArchive = (
  chart: Chart,
  accountId: string,
  context: { balanceIsZero: boolean },
): Result<RemovalPlan> => {
  const account = accountById(chart, accountId);
  if (!account) return err(notFound());
  if (account.status === 'ARCHIVED') return ok({ account, parentAfter: null });
  const refused = refuseRemoval(account);
  if (refused) return err(refused);
  if (activeChildrenOf(chart, account.id).length > 0) {
    return err(
      fail(
        ACCOUNT_ERRORS.HAS_CHILDREN,
        'This account has active sub-accounts. Archive them first.',
      ),
    );
  }
  if (!context.balanceIsZero) {
    return err(
      fail(
        ACCOUNT_ERRORS.BALANCE_NOT_ZERO,
        'An account is archived only when its balance is zero.',
      ),
    );
  }
  return ok({
    account: { ...account, status: 'ARCHIVED', isPostable: false },
    parentAfter: parentWithout(chart, account),
  });
};

/**
 * Plans bringing an archived account back. Its parent must be active, and
 * must not have come into use as an account of its own in the meantime.
 */
export const planRestore = (
  chart: Chart,
  accountId: string,
  context: { parentHasPostings: boolean },
): Result<RemovalPlan> => {
  const account = accountById(chart, accountId);
  if (!account) return err(notFound());
  if (account.status === 'ACTIVE') return ok({ account, parentAfter: null });
  const parent =
    account.parentId === null ? null : accountById(chart, account.parentId);
  if (account.parentId !== null && (!parent || parent.status !== 'ACTIVE')) {
    return err(
      fail(
        ACCOUNT_ERRORS.PARENT_ARCHIVED,
        'The account above this one is archived. Restore that one first.',
      ),
    );
  }
  const parentIsLeaf =
    parent !== null &&
    parent !== undefined &&
    activeChildrenOf(chart, parent.id).length === 0;
  if (
    parent &&
    parentIsLeaf &&
    (context.parentHasPostings || parent.systemRole !== null)
  ) {
    return err(
      fail(
        ACCOUNT_ERRORS.PARENT_NEEDS_HEIR,
        'The account above this one has come into use on its own. Add a sub-account to take over its balance and role first.',
        {
          hasPostings: context.parentHasPostings,
          holdsRole: parent.systemRole !== null,
        },
      ),
    );
  }
  return ok({
    account: {
      ...account,
      status: 'ACTIVE',
      isPostable: activeChildrenOf(chart, account.id).length === 0,
    },
    parentAfter:
      parent && parent.isPostable ? { ...parent, isPostable: false } : null,
  });
};

/**
 * Plans deleting an account outright. Only an account that was never used:
 * one with postings is archived, never deleted.
 */
export const planDelete = (
  chart: Chart,
  accountId: string,
  context: { hasPostings: boolean },
): Result<{ parentAfter: Account | null }> => {
  const account = accountById(chart, accountId);
  if (!account) return err(notFound());
  const refused = refuseRemoval(account);
  if (refused) return err(refused);
  if (childrenOf(chart, account.id).length > 0) {
    return err(
      fail(
        ACCOUNT_ERRORS.HAS_CHILDREN,
        'This account has sub-accounts. Remove them first.',
      ),
    );
  }
  if (context.hasPostings) {
    return err(
      fail(
        ACCOUNT_ERRORS.HAS_POSTINGS,
        'An account with postings is never deleted. Archive it instead.',
      ),
    );
  }
  return ok({ parentAfter: parentWithout(chart, account) });
};
