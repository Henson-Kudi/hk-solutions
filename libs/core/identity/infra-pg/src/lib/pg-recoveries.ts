import type { RecoveryRepository } from '@hk/core/identity/application';
import type {
  IdentifierKind,
  RecoveryCanceller,
  RecoveryRequest,
  RecoveryStatus,
} from '@hk/core/identity/domain';
import { requireSystemTransaction } from '@hk/platform/db';
import { and, count, desc, eq, gte } from 'drizzle-orm';
import type { IdentityTables } from './schema';

/**
 * Tier 2 recoveries on PostgreSQL (ADR 0087, ADR 0090). Global, like the
 * rest of identity's tables, so every method runs in a system transaction
 * (see createPgIdentityUnitOfWork). A partial unique index keeps one open
 * recovery per person.
 */

type RecoveryRequestsTable = IdentityTables['recoveryRequests'];

const toRecovery = (
  row: RecoveryRequestsTable['$inferSelect'],
): RecoveryRequest => ({
  id: row.id,
  userId: row.userId,
  identifier: {
    kind: row.identifierKind as IdentifierKind,
    value: row.identifierValue,
  },
  cancelTokenHash: row.cancelTokenHash,
  status: row.status as RecoveryStatus,
  startedAt: row.startedAt.toISOString(),
  readyAt: row.readyAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
  endedAt: row.endedAt ? row.endedAt.toISOString() : null,
  cancelledBy: row.cancelledBy as RecoveryCanceller | null,
});

export class PgRecoveryRepository implements RecoveryRepository {
  constructor(
    private readonly tables: Pick<IdentityTables, 'recoveryRequests'>,
  ) {}

  async create(recovery: RecoveryRequest): Promise<void> {
    await requireSystemTransaction()
      .insert(this.tables.recoveryRequests)
      .values({
        id: recovery.id,
        userId: recovery.userId,
        identifierKind: recovery.identifier.kind,
        identifierValue: recovery.identifier.value,
        cancelTokenHash: recovery.cancelTokenHash,
        status: recovery.status,
        startedAt: new Date(recovery.startedAt),
        readyAt: new Date(recovery.readyAt),
        expiresAt: new Date(recovery.expiresAt),
        endedAt: recovery.endedAt ? new Date(recovery.endedAt) : null,
        cancelledBy: recovery.cancelledBy,
      });
  }

  async findOpen(userId: string): Promise<RecoveryRequest | null> {
    const { recoveryRequests } = this.tables;
    // Locked to the end of the transaction: a cancel and a completion that
    // arrive together are taken one after the other.
    const rows = await requireSystemTransaction()
      .select()
      .from(recoveryRequests)
      .where(
        and(
          eq(recoveryRequests.userId, userId),
          eq(recoveryRequests.status, 'open'),
        ),
      )
      .limit(1)
      .for('update');
    const row = rows[0];
    return row ? toRecovery(row) : null;
  }

  async findByCancelTokenHash(hash: string): Promise<RecoveryRequest | null> {
    const { recoveryRequests } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(recoveryRequests)
      .where(eq(recoveryRequests.cancelTokenHash, hash))
      .limit(1)
      .for('update');
    const row = rows[0];
    return row ? toRecovery(row) : null;
  }

  async lastCancelledAt(userId: string): Promise<string | null> {
    const { recoveryRequests } = this.tables;
    const rows = await requireSystemTransaction()
      .select({ endedAt: recoveryRequests.endedAt })
      .from(recoveryRequests)
      .where(
        and(
          eq(recoveryRequests.userId, userId),
          eq(recoveryRequests.status, 'cancelled'),
        ),
      )
      .orderBy(desc(recoveryRequests.endedAt))
      .limit(1);
    const endedAt = rows[0]?.endedAt;
    return endedAt ? endedAt.toISOString() : null;
  }

  async countStartedSince(userId: string, since: string): Promise<number> {
    const { recoveryRequests } = this.tables;
    const rows = await requireSystemTransaction()
      .select({ started: count() })
      .from(recoveryRequests)
      .where(
        and(
          eq(recoveryRequests.userId, userId),
          gte(recoveryRequests.startedAt, new Date(since)),
        ),
      );
    return rows[0]?.started ?? 0;
  }

  async end(
    id: string,
    ending: Parameters<RecoveryRepository['end']>[1],
  ): Promise<boolean> {
    const { recoveryRequests } = this.tables;
    const ended = await requireSystemTransaction()
      .update(recoveryRequests)
      .set({
        status: ending.status,
        endedAt: new Date(ending.at),
        cancelledBy: ending.cancelledBy,
      })
      .where(
        and(eq(recoveryRequests.id, id), eq(recoveryRequests.status, 'open')),
      )
      .returning({ id: recoveryRequests.id });
    return ended.length > 0;
  }
}
