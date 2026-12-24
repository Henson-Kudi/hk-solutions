import type { ChainReader } from '@hk/core/audit/application';
import {
  isAccountAuditScope,
  isPlatformAuditScope,
  type AuditEvent,
  type AuditScope,
} from '@hk/core/audit/domain';
import {
  runWithTenantContext,
  withSystemTransaction,
  withTenantTransaction,
  type Database,
} from '@hk/platform/db';
import type { AccountAuditEventsTable } from './account-schema';
import { PgAccountAuditStore } from './pg-account-audit-store';
import { PgAuditStore } from './pg-audit-store';
import { PgPlatformAuditStore } from './pg-platform-audit-store';
import type { PlatformAuditEventsTable } from './platform-schema';
import type { AuditChainsTable, AuditEventsTable } from './schema';

/**
 * Reads a chain for core's worker (ADR 0075), each read in its own
 * transaction: a business's in that business's tenant transaction, so
 * row-level security still decides what is seen; an account's, and the
 * platform's, in a system transaction, as their stores require. Nothing is held open between pages.
 */
export class PgChainReader implements ChainReader {
  private readonly businesses: PgAuditStore;
  private readonly accounts: PgAccountAuditStore;
  private readonly platform: PgPlatformAuditStore;

  constructor(
    tables: {
      auditEvents: AuditEventsTable;
      auditChains: AuditChainsTable;
      accountAuditEvents: AccountAuditEventsTable;
      platformAuditEvents: PlatformAuditEventsTable;
    },
    private readonly database: Database,
  ) {
    this.businesses = new PgAuditStore(tables.auditEvents, tables.auditChains);
    this.accounts = new PgAccountAuditStore(tables.accountAuditEvents);
    this.platform = new PgPlatformAuditStore(tables.platformAuditEvents);
  }

  read(
    scope: AuditScope,
    query: { afterSequence: number; limit: number },
  ): Promise<AuditEvent[]> {
    if (isPlatformAuditScope(scope)) {
      return withSystemTransaction(this.database, () =>
        this.platform.read(scope, query),
      );
    }
    if (isAccountAuditScope(scope)) {
      return withSystemTransaction(this.database, () =>
        this.accounts.read(scope, query),
      );
    }
    return runWithTenantContext(scope, () =>
      withTenantTransaction(this.database, () =>
        this.businesses.read(scope, query),
      ),
    );
  }
}
