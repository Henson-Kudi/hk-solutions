import type { AuditReadQuery, AuditStore } from '@hk/core/audit/application';
import {
  AUDIT_ERRORS,
  accountAuditScope,
  accountOf,
  type AuditAction,
  type AuditActorType,
  type AuditEvent,
  type AuditScope,
  type ChainHead,
  type JsonObject,
} from '@hk/core/audit/domain';
import { requireSystemTransaction, takeAdvisoryLock } from '@hk/platform/db';
import { DomainError } from '@hk/platform/universal';
import { and, asc, desc, eq, gt, lt } from 'drizzle-orm';
import type { AccountAuditEventsTable } from './account-schema';

/**
 * The audit store for accounts, on PostgreSQL: one chain per account, in a
 * table that belongs to no business.
 *
 * Every method runs inside withSystemTransaction, because what it records
 * (a sign-in, a password change) happens outside any business. Recording in
 * the transaction that makes the change is the point: both are saved, or
 * neither is.
 *
 * It is an AuditStore like the business one, so the same AuditLog records
 * to it and verifies it. It accepts account scopes only (accountAuditScope)
 * and refuses a business's; the business store refuses these. It exposes no
 * update or delete.
 */
export class PgAccountAuditStore implements AuditStore {
  constructor(private readonly table: AccountAuditEventsTable) {}

  /** The account a scope names. A business's scope has no place here. */
  private account(scope: AuditScope): string {
    const userId = accountOf(scope);
    if (userId === null) {
      throw new DomainError(
        AUDIT_ERRORS.SCOPE_MISMATCH,
        'This audit store keeps the trails of accounts, not of businesses.',
        { kind: 'invariant' },
      );
    }
    return userId;
  }

  async head(scope: AuditScope): Promise<ChainHead | null> {
    const userId = this.account(scope);
    const rows = await requireSystemTransaction()
      .select({ sequence: this.table.sequence, hash: this.table.hash })
      .from(this.table)
      .where(eq(this.table.userId, userId))
      .orderBy(desc(this.table.sequence))
      .limit(1);
    const last = rows[0];
    return last ? { sequence: last.sequence, hash: last.hash } : null;
  }

  async append(
    scope: AuditScope,
    seal: (head: ChainHead | null) => AuditEvent,
  ): Promise<AuditEvent> {
    const userId = this.account(scope);
    const transaction = requireSystemTransaction();
    // One writer at a time per account, until this transaction ends, so two
    // transactions cannot read the same head and both claim the next place.
    // The lock is per account: one person's sign-in never waits on another's.
    await takeAdvisoryLock(transaction, this.table, `audit:account:${userId}`);
    const head = await this.head(scope);
    const event = seal(head);

    const expectedSequence = head ? head.sequence + 1 : 1;
    if (accountOf(event) !== userId || event.sequence !== expectedSequence) {
      throw new DomainError(
        AUDIT_ERRORS.SCOPE_MISMATCH,
        'The sealed audit event does not belong at the end of this chain.',
        { kind: 'invariant' },
      );
    }

    await transaction.insert(this.table).values({
      id: event.id,
      userId,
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
    const userId = this.account(scope);
    const before = query.beforeSequence ?? null;
    const rows = await requireSystemTransaction()
      .select()
      .from(this.table)
      .where(
        and(
          eq(this.table.userId, userId),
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
      ...accountAuditScope(row.userId),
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
