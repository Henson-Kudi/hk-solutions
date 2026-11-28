import {
  byCode,
  type AccountRepository,
  type AccountsUnitOfWork,
} from '@hk/core/accounts/application';
import { ACCOUNT_ERRORS, type Account } from '@hk/core/accounts/domain';
import {
  ScopedRepository,
  requireTenantContext,
  runWithTenantContext,
  withTenantTransaction,
  type Database,
  type Row,
} from '@hk/platform/db';
import {
  DomainError,
  isDomainError,
  localizedText,
} from '@hk/platform/universal';
import { and, eq, sql } from 'drizzle-orm';
import type { AccountsTables } from './schema';

/**
 * The chart of accounts on PostgreSQL.
 *
 * It goes through ScopedRepository, inside a tenant transaction: every
 * query is filtered by the business in the tenant context, and row-level
 * security refuses anything else.
 *
 * "One code, one role" is decided by the unique indexes and "a parent of
 * this business" by the parent key, not by a read before the write. The
 * constraint that refused says which rule was broken.
 */

type AccountsTable = AccountsTables['accounts'];

const conflict = (code: string, message: string): DomainError =>
  new DomainError(code, message, { kind: 'conflict' });

const stale = (): DomainError =>
  conflict(
    ACCOUNT_ERRORS.CHANGED_MEANWHILE,
    'It was changed by someone else. Read it again and retry.',
  );

const chartInvalid = {
  code: ACCOUNT_ERRORS.CHART_INVALID,
  message:
    'The chart would break a rule: a role on two accounts, or a parent that is not in it.',
};

/** The constraint that refused a write, and the error for the rule it keeps. */
const WRITE_RULES: Readonly<Record<string, { code: string; message: string }>> =
  {
    accounts_business_code_uq: {
      code: ACCOUNT_ERRORS.CODE_TAKEN,
      message: 'The business already has an account with this code.',
    },
    accounts_business_role_uq: chartInvalid,
    accounts_parent_fk: chartInvalid,
    // The same id twice: in one batch, or one that is already stored.
    accounts_pkey: chartInvalid,
    accounts_business_id_uq: chartInvalid,
  };

/** When a removal is refused, the parent key means something else. */
const REMOVE_RULES: Readonly<
  Record<string, { code: string; message: string }>
> = {
  accounts_parent_fk: {
    code: ACCOUNT_ERRORS.HAS_CHILDREN,
    message: 'Other accounts still sit beneath this one.',
  },
};

/** PostgreSQL's codes for "a unique index refused" and "a foreign key refused". */
const REFUSALS = ['23505', '23503'];

/** The constraint that refused a write, or null when the error is something else. */
const refusedBy = (error: unknown): string | null => {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const { code, constraint, cause } = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (
      typeof code === 'string' &&
      REFUSALS.includes(code) &&
      typeof constraint === 'string'
    ) {
      return constraint;
    }
    current = cause;
  }
  return null;
};

/**
 * Runs a write, turning the platform's "stale" into the port's answer and a
 * constraint's refusal into the error for the rule that constraint keeps.
 */
const writing = async <T>(
  action: () => Promise<T>,
  rules: Readonly<Record<string, { code: string; message: string }>>,
): Promise<T> => {
  try {
    return await action();
  } catch (error) {
    if (
      isDomainError(error) &&
      (error.code === 'ROW_STALE_VERSION' || error.code === 'ROW_NOT_FOUND')
    ) {
      throw stale();
    }
    const rule = rules[refusedBy(error) ?? ''];
    if (rule) throw conflict(rule.code, rule.message);
    throw error;
  }
};

const toAccount = (row: Row<AccountsTable>): Account => ({
  id: row.id,
  code: row.code,
  name: localizedText(row.nameEn, row.nameFr, row.nameAr ?? undefined),
  type: row.type as Account['type'],
  subtype: row.subtype,
  frameworkClass: row.frameworkClass,
  parentId: row.parentId,
  isPostable: row.isPostable,
  systemRole: row.systemRole,
  locked: row.locked,
  branchPolicy: row.branchPolicy as Account['branchPolicy'],
  allowedBranchIds: row.allowedBranchIds,
  ownerBranchId: row.ownerBranchId,
  currency: row.currency,
  status: row.status as Account['status'],
  version: row.version,
});

/** What an update may change. Type, parent and owning branch are not here. */
const changeable = (account: Account) => ({
  code: account.code,
  nameEn: account.name.en,
  nameFr: account.name.fr,
  nameAr: account.name.ar ?? null,
  subtype: account.subtype,
  frameworkClass: account.frameworkClass,
  isPostable: account.isPostable,
  systemRole: account.systemRole,
  locked: account.locked,
  branchPolicy: account.branchPolicy,
  allowedBranchIds:
    account.allowedBranchIds === null ? null : [...account.allowedBranchIds],
  currency: account.currency,
  status: account.status,
});

/**
 * Parents before their sub-accounts, so the parent key holds after every
 * statement however the batch is cut. Accounts whose parent is not in the
 * batch come first.
 */
const parentsFirst = (accounts: readonly Account[]): Account[] => {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const depth = (account: Account): number => {
    let levels = 0;
    let parentId = account.parentId;
    const seen = new Set([account.id]);
    while (parentId !== null && byId.has(parentId) && !seen.has(parentId)) {
      seen.add(parentId);
      levels += 1;
      parentId = byId.get(parentId)?.parentId ?? null;
    }
    return levels;
  };
  return accounts
    .map((account) => ({ account, depth: depth(account) }))
    .sort((a, b) => a.depth - b.depth)
    .map((item) => item.account);
};

/** How many rows one insert statement carries: well under the parameter limit. */
const BATCH = 500;

class AccountRows extends ScopedRepository<AccountsTable> {
  constructor(table: AccountsTable) {
    super(table);
  }

  all = () => this.find();
  byId = (id: string) => this.findById(id);

  async addAll(accounts: readonly Account[]): Promise<void> {
    const context = requireTenantContext();
    const rows = parentsFirst(accounts).map((account) => ({
      ...changeable(account),
      id: account.id,
      tenantId: context.tenantId,
      businessId: context.businessId,
      createdBy: context.userId ?? null,
      type: account.type,
      parentId: account.parentId,
      ownerBranchId: account.ownerBranchId,
    }));
    for (let start = 0; start < rows.length; start += BATCH) {
      await this.transaction
        .insert(this.table)
        .values(rows.slice(start, start + BATCH));
    }
  }

  change = (account: Account) =>
    this.update(account.id, account.version, changeable(account));

  async drop(id: string, version: number): Promise<boolean> {
    const rows = await this.transaction
      .delete(this.table)
      .where(
        this.scope(and(eq(this.table.id, id), eq(this.table.version, version))),
      )
      .returning({ id: this.table.id });
    return rows.length > 0;
  }

  async lock(): Promise<void> {
    const context = requireTenantContext();
    // There may be no account to lock yet, so the lock is on the business's
    // chart as a whole. It is held until the transaction ends.
    const name = `accounts:chart:${context.businessId}`;
    await this.transaction.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`,
    );
  }
}

export class PgAccountRepository implements AccountRepository {
  private readonly rows: AccountRows;

  constructor(tables: AccountsTables) {
    this.rows = new AccountRows(tables.accounts);
  }

  async list(): Promise<Account[]> {
    return (await this.rows.all()).map(toAccount).sort(byCode);
  }

  async findById(accountId: string): Promise<Account | null> {
    const row = await this.rows.byId(accountId);
    return row ? toAccount(row) : null;
  }

  insertMany(accounts: readonly Account[]): Promise<void> {
    return writing(() => this.rows.addAll(accounts), WRITE_RULES);
  }

  async update(account: Account): Promise<Account> {
    return toAccount(
      await writing(() => this.rows.change(account), WRITE_RULES),
    );
  }

  async remove(accountId: string, version: number): Promise<void> {
    const removed = await writing(
      () => this.rows.drop(accountId, version),
      REMOVE_RULES,
    );
    if (!removed) throw stale();
  }

  lock(): Promise<void> {
    return this.rows.lock();
  }
}

export const createPgAccountsUnitOfWork = (
  database: Database,
): AccountsUnitOfWork => ({
  tenant: (scope, action) =>
    runWithTenantContext(
      { tenantId: scope.tenantId, businessId: scope.businessId },
      () => withTenantTransaction(database, action),
    ),
});
