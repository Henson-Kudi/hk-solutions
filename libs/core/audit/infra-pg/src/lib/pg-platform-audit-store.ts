import type { AuditReadQuery, AuditStore } from '@hk/core/audit/application';
import {
  AUDIT_ERRORS,
  PLATFORM_AUDIT_SCOPE,
  isPlatformAuditScope,
  type AuditAction,
  type AuditActorType,
  type AuditEvent,
  type AuditScope,
  type ChainHead,
  type JsonObject,
} from '@hk/core/audit/domain';
import { requireOpenTransaction, takeAdvisoryLock } from '@hk/platform/db';
import { DomainError } from '@hk/platform/universal';
import { and, asc, desc, gt, lt } from 'drizzle-orm';
import type { PlatformAuditEventsTable } from './platform-schema';

/**
 * The platform trail on PostgreSQL (ADR 0120): one chain, what HK's staff
 * do, in a table that belongs to no business.
 *
 * Every method runs in the transaction that is open, of either kind. Most
 * staff work is the platform's, in withSystemTransaction. A staff action on
 * a business (a grant, a move to new prices) is saved in that business's
 * tenant transaction, and its platform entry is written there too (ADR
 * 0125). The table belongs to no business and has no tenant policy, so a
 * business's transaction may write it. Recording in the transaction that
 * makes the change is the point: both are saved, or neither is.
 *
 * It is an AuditStore like the others, so the same AuditLog records to it
 * and verifies it. It accepts PLATFORM_AUDIT_SCOPE only, and only a staff
 * member or the system as the actor. It exposes no update or delete.
 */
export class PgPlatformAuditStore implements AuditStore {
  constructor(private readonly table: PlatformAuditEventsTable) {}

  private platform(scope: AuditScope): void {
    if (!isPlatformAuditScope(scope)) {
      throw new DomainError(
        AUDIT_ERRORS.SCOPE_MISMATCH,
        'This audit store keeps the platform trail, not a business’s or an account’s.',
        { kind: 'invariant' },
      );
    }
  }

  async head(scope: AuditScope): Promise<ChainHead | null> {
    this.platform(scope);
    const rows = await requireOpenTransaction()
      .select({ sequence: this.table.sequence, hash: this.table.hash })
      .from(this.table)
      .orderBy(desc(this.table.sequence))
      .limit(1);
    const last = rows[0];
    return last ? { sequence: last.sequence, hash: last.hash } : null;
  }

  async append(
    scope: AuditScope,
    seal: (head: ChainHead | null) => AuditEvent,
  ): Promise<AuditEvent> {
    this.platform(scope);
    const transaction = requireOpenTransaction();
    // One writer at a time, until this transaction ends, so two transactions
    // cannot read the same head and both claim the next place.
    await takeAdvisoryLock(transaction, this.table, 'audit:platform');
    const head = await this.head(scope);
    const event = seal(head);

    const expectedSequence = head ? head.sequence + 1 : 1;
    if (
      !isPlatformAuditScope(event) ||
      event.sequence !== expectedSequence ||
      (event.actor.type !== 'staff' && event.actor.type !== 'system')
    ) {
      throw new DomainError(
        AUDIT_ERRORS.SCOPE_MISMATCH,
        'The sealed audit event does not belong at the end of the platform trail.',
        { kind: 'invariant' },
      );
    }

    await transaction.insert(this.table).values({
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
    return event;
  }

  async read(scope: AuditScope, query: AuditReadQuery): Promise<AuditEvent[]> {
    this.platform(scope);
    const before = query.beforeSequence ?? null;
    const rows = await requireOpenTransaction()
      .select()
      .from(this.table)
      .where(
        and(
          gt(this.table.sequence, query.afterSequence),
          before === null ? undefined : lt(this.table.sequence, before),
        ),
      )
      .orderBy(
        query.order === 'desc'
          ? desc(this.table.sequence)
          : asc(this.table.sequence),
      )
      .limit(query.limit);
    return rows.map((row) => ({
      ...PLATFORM_AUDIT_SCOPE,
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
    }));
  }
}
