import type { PendingSignInRepository } from '@hk/core/identity/application';
import type {
  PendingSignIn,
  PendingSignInMethod,
} from '@hk/core/identity/domain';
import { requireSystemTransaction } from '@hk/platform/db';
import { eq, sql } from 'drizzle-orm';
import type { IdentityTables } from './schema';

/**
 * Sign-ins waiting for their second step, on PostgreSQL (ADR 0087, ADR
 * 0088). Global, like the rest of identity's tables, so every method runs
 * in a system transaction (see createPgIdentityUnitOfWork).
 */

type PendingSignInsTable = IdentityTables['pendingSignIns'];

const toPendingSignIn = (
  row: PendingSignInsTable['$inferSelect'],
): PendingSignIn => ({
  id: row.id,
  tokenHash: row.tokenHash,
  userId: row.userId,
  method: row.method as PendingSignInMethod,
  deviceName: row.deviceName,
  checks: row.checks,
  createdAt: row.createdAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
});

export class PgPendingSignInRepository implements PendingSignInRepository {
  constructor(
    private readonly tables: Pick<IdentityTables, 'pendingSignIns'>,
  ) {}

  async create(pending: PendingSignIn): Promise<void> {
    await requireSystemTransaction()
      .insert(this.tables.pendingSignIns)
      .values({
        id: pending.id,
        tokenHash: pending.tokenHash,
        userId: pending.userId,
        method: pending.method,
        deviceName: pending.deviceName,
        checks: pending.checks,
        createdAt: new Date(pending.createdAt),
        expiresAt: new Date(pending.expiresAt),
      });
  }

  async findByTokenHash(tokenHash: string): Promise<PendingSignIn | null> {
    const { pendingSignIns } = this.tables;
    // Locked to the end of the transaction: two answers to one second step
    // are judged one after the other, and the second finds it gone.
    const rows = await requireSystemTransaction()
      .select()
      .from(pendingSignIns)
      .where(eq(pendingSignIns.tokenHash, tokenHash))
      .limit(1)
      .for('update');
    const row = rows[0];
    return row ? toPendingSignIn(row) : null;
  }

  async recordCheck(id: string): Promise<void> {
    const { pendingSignIns } = this.tables;
    await requireSystemTransaction()
      .update(pendingSignIns)
      .set({ checks: sql`${pendingSignIns.checks} + 1` })
      .where(eq(pendingSignIns.id, id));
  }

  async remove(id: string): Promise<boolean> {
    const { pendingSignIns } = this.tables;
    const removed = await requireSystemTransaction()
      .delete(pendingSignIns)
      .where(eq(pendingSignIns.id, id))
      .returning({ id: pendingSignIns.id });
    return removed.length > 0;
  }
}
