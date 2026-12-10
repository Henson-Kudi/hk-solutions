import type { ChainDirectory } from '@hk/core/audit/application';
import {
  ACCOUNT_AUDIT_TENANT_ID,
  accountAuditScope,
  type AuditScope,
} from '@hk/core/audit/domain';
import type { Database } from '@hk/platform/db';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import type { AccountAuditEventsTable } from './account-schema';
import type { AuditChainsTable } from './schema';

/**
 * The chains there are to check, on PostgreSQL (ADR 0075): every account
 * that has an audit event, then every business in `audit_chains`. Both
 * tables are global, so this reads them outside any business, for core's
 * worker.
 *
 * Accounts come first because their chains are filed under the nil uuid
 * (ACCOUNT_AUDIT_TENANT_ID), which sorts before every tenant, as
 * compareChains and PostgreSQL both order uuids.
 */
export class PgChainDirectory implements ChainDirectory {
  constructor(
    private readonly tables: {
      auditChains: AuditChainsTable;
      accountAuditEvents: AccountAuditEventsTable;
    },
    private readonly database: Database,
  ) {}

  async list(after: AuditScope | null, limit: number): Promise<AuditScope[]> {
    const db = this.database.drizzle;
    const listed: AuditScope[] = [];

    if (after === null || after.tenantId === ACCOUNT_AUDIT_TENANT_ID) {
      const events = this.tables.accountAuditEvents;
      // Every account chain has an event 1, and the unique index on
      // (user_id, sequence) gives them in order.
      const accounts = await db
        .select({ userId: events.userId })
        .from(events)
        .where(
          and(
            eq(events.sequence, 1),
            after === null ? undefined : gt(events.userId, after.businessId),
          ),
        )
        .orderBy(asc(events.userId))
        .limit(limit);
      listed.push(...accounts.map((row) => accountAuditScope(row.userId)));
      if (listed.length === limit) {
        return listed;
      }
    }

    const chains = this.tables.auditChains;
    const businesses = await db
      .select({ tenantId: chains.tenantId, businessId: chains.businessId })
      .from(chains)
      .where(
        after === null || after.tenantId === ACCOUNT_AUDIT_TENANT_ID
          ? undefined
          : sql`(${chains.tenantId}, ${chains.businessId}) > (${after.tenantId}::uuid, ${after.businessId}::uuid)`,
      )
      .orderBy(asc(chains.tenantId), asc(chains.businessId))
      .limit(limit - listed.length);
    listed.push(...businesses);
    return listed;
  }
}
