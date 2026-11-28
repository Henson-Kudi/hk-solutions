import type {
  AccountRepository,
  AccountsUnitOfWork,
} from '@hk/core/accounts/application';
import type { Account } from '@hk/core/accounts/domain';
import type { Database } from '@hk/platform/db';
import { notImplemented } from './not-implemented';
import type { AccountsTables } from './schema';

/**
 * The chart of accounts on PostgreSQL.
 *
 * It goes through ScopedRepository, inside a tenant transaction: every
 * query is filtered by the business in the tenant context, and row-level
 * security refuses anything else.
 */
export class PgAccountRepository implements AccountRepository {
  constructor(tables: AccountsTables) {
    void tables;
  }

  list(): Promise<Account[]> {
    return notImplemented();
  }

  findById(): Promise<Account | null> {
    return notImplemented();
  }

  insertMany(): Promise<void> {
    return notImplemented();
  }

  update(): Promise<Account> {
    return notImplemented();
  }

  remove(): Promise<void> {
    return notImplemented();
  }

  lock(): Promise<void> {
    return notImplemented();
  }
}

export const createPgAccountsUnitOfWork: (
  database: Database,
) => AccountsUnitOfWork = () => ({ tenant: () => notImplemented() });
