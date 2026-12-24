import type { ChainDirectory } from '@hk/core/audit/application';
import {
  ACCOUNT_AUDIT_TENANT_ID,
  PLATFORM_AUDIT_SCOPE,
  accountAuditScope,
  type AuditScope,
} from '@hk/core/audit/domain';
import type { Database } from '@hk/platform/db';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import type { AccountAuditEventsTable } from './account-schema';
import type { PlatformAuditEventsTable } from './platform-schema';
import type { AuditChainsTable } from './schema';

/**
 * The chains there are to check, on PostgreSQL (ADR 0075): the platform
 * trail once it has an event (ADR 0120), then every account that has an
 * audit event, then every business in `audit_chains`. The tables are
 * global, so this reads them outside any business, for core's worker.
 *
 * The platform comes first, then accounts, because their chains are filed
 * under the nil uuid (ACCOUNT_AUDIT_TENANT_ID), which sorts before every
 * tenant, and the platform's has the nil uuid as its business too, which
 * sorts before every account, as compareChains and PostgreSQL both order
 * uuids.
 */
export class PgChainDirectory implements ChainDirectory {
  constructor(
    private readonly tables: {
      auditChains: AuditChainsTable;
      accountAuditEvents: AccountAuditEventsTable;
      platformAuditEvents: PlatformAuditEventsTable;
    },
    private readonly database: Database,
  ) {}

  async list(after: AuditScope | null, limit: number): Promise<AuditScope[]> {
    const db = this.database.drizzle;
    const listed: AuditScope[] = [];

    if (after === null) {
      const platform = this.tables.platformAuditEvents;
      const first = await db
        .select({ sequence: platform.sequence })
        .from(platform)
        .where(eq(platform.sequence, 1))
        .limit(1);
      if (first.length > 0) {
        listed.push(PLATFORM_AUDIT_SCOPE);
        if (listed.length === limit) {
          return listed;
        }
      }
    }

    // After the platform's chain (nil, nil), every account's id is greater.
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
        .limit(limit - listed.length);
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
