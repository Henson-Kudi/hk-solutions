import type { AuditReadQuery, AuditStore } from '@hk/core/audit/application';
import {
  AUDIT_ERRORS,
  isAccountAuditScope,
  isPlatformAuditScope,
  type AuditAction,
  type AuditActorType,
  type AuditEvent,
  type AuditScope,
  type ChainHead,
  type JsonObject,
} from '@hk/core/audit/domain';
import {
  requireTenantContext,
  ScopedRepository,
  takeAdvisoryLock,
  type Row,
} from '@hk/platform/db';
import { DomainError } from '@hk/platform/universal';
import { and, asc, desc, gt, lt } from 'drizzle-orm';
import type { AuditChainsTable, AuditEventsTable } from './schema';

/**
 * The audit store on PostgreSQL.
 *
 * Every method runs inside withTenantTransaction, for the business of the
 * tenant context. Recording an event in the transaction that makes the change
 * is the point: both are saved, or neither is.
 *
 * It extends ScopedRepository for its tenant filter and insert, and exposes
 * no update or delete.
 *
 * With a business's first event it also adds the business to
 * `audit_chains`, in the same transaction, so that core's worker can find
 * the chain to check it (ADR 0075).
 */
export class PgAuditStore
  extends ScopedRepository<AuditEventsTable>
  implements AuditStore
{
  constructor(
    table: AuditEventsTable,
    private readonly chains: AuditChainsTable,
  ) {
    super(table);
  }

  /**
   * The scope is passed by the caller and also known from the tenant context.
   * They must agree: a caller cannot name one business while running as
   * another.
   */
  private assertScope(scope: AuditScope): void {
    const context = requireTenantContext();
    if (
      // An account's chain is kept elsewhere (PgAccountAuditStore), and
      // the platform's too (PgPlatformAuditStore).
      isAccountAuditScope(scope) ||
      isPlatformAuditScope(scope) ||
      scope.tenantId !== context.tenantId ||
      scope.businessId !== context.businessId
    ) {
      throw new DomainError(
        AUDIT_ERRORS.SCOPE_MISMATCH,
        'The audit scope is not the business this work is running for.',
        { kind: 'invariant' },
      );
    }
  }

  async head(scope: AuditScope): Promise<ChainHead | null> {
    this.assertScope(scope);
    const rows = await this.transaction
      .select({ sequence: this.table.sequence, hash: this.table.hash })
      .from(this.table)
      .where(this.scope())
      .orderBy(desc(this.table.sequence))
      .limit(1);
    const last = rows[0];
    return last ? { sequence: last.sequence, hash: last.hash } : null;
  }

  async append(
    scope: AuditScope,
    seal: (head: ChainHead | null) => AuditEvent,
  ): Promise<AuditEvent> {
    this.assertScope(scope);
    // One writer at a time per business, until this transaction ends. Without
    // it two transactions would read the same head and both claim the next
    // sequence. The unique index would refuse the second; the lock makes it
    // wait its turn instead of failing.
    await takeAdvisoryLock(
      this.transaction,
      this.table,
      `audit:${scope.businessId}`,
    );
    const head = await this.head(scope);
    const event = seal(head);

    const expectedSequence = head ? head.sequence + 1 : 1;
    if (
      event.tenantId !== scope.tenantId ||
      event.businessId !== scope.businessId ||
      event.sequence !== expectedSequence
    ) {
      throw new DomainError(
        AUDIT_ERRORS.SCOPE_MISMATCH,
        'The sealed audit event does not belong at the end of this chain.',
        { kind: 'invariant' },
      );
    }

    await this.insert({
      id: event.id,
      sequence: event.sequence,
      occurredAt: new Date(event.occurredAt),
      actorType: event.actor.type,
      actorId: event.actor.id,
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId,
      details: event.details,
      requestId: event.requestId,
      previousHash: event.previousHash,
      hash: event.hash,
    });
    if (head === null) {
      // Global, so not behind the tenant filter: the scope was checked above.
      await this.transaction
        .insert(this.chains)
        .values({ tenantId: scope.tenantId, businessId: scope.businessId })
        .onConflictDoNothing();
    }
    return event;
  }

  async read(scope: AuditScope, query: AuditReadQuery): Promise<AuditEvent[]> {
    this.assertScope(scope);
    const before = query.beforeSequence ?? null;
    const rows = await this.transaction
      .select()
      .from(this.table)
      .where(
        this.scope(
          and(
            gt(this.table.sequence, query.afterSequence),
            before === null ? undefined : lt(this.table.sequence, before),
          ),
        ),
      )
      .orderBy(
        query.order === 'desc'
          ? desc(this.table.sequence)
          : asc(this.table.sequence),
      )
      .limit(query.limit);
    return rows.map(toEvent);
  }
}

const toEvent = (row: Row<AuditEventsTable>): AuditEvent => ({
  tenantId: row.tenantId,
  businessId: row.businessId,
  sequence: row.sequence,
  previousHash: row.previousHash,
  id: row.id,
  occurredAt: row.occurredAt.toISOString(),
  actor: { type: row.actorType as AuditActorType, id: row.actorId },
  action: row.action as AuditAction,
  entityType: row.entityType,
  entityId: row.entityId,
  details: row.details as JsonObject,
  requestId: row.requestId,
  hash: row.hash,
});
