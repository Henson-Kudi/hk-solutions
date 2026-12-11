import type {
  StepUpLockoutRepository,
  StepUpStartRepository,
} from '@hk/core/identity/application';
import {
  NO_PASSWORD_ATTEMPTS,
  type Attempts,
  type StepUpFactor,
  type StepUpStart,
} from '@hk/core/identity/domain';
import { requireSystemTransaction, takeAdvisoryLock } from '@hk/platform/db';
import { and, count, desc, eq, gte, isNotNull, notInArray } from 'drizzle-orm';
import type { IdentityTables } from './schema';

/**
 * Step-up starts and lockouts on PostgreSQL (ADR 0086). Like the rest of
 * identity's tables they belong to no business, so every method runs in a
 * system transaction (see createPgIdentityUnitOfWork).
 */

type StartsTable = IdentityTables['stepUpStarts'];

const toStart = (row: StartsTable['$inferSelect']): StepUpStart => ({
  id: row.id,
  userId: row.userId,
  sessionId: row.sessionId,
  businessId: row.businessId,
  action: row.action,
  service: row.service,
  requestHash: row.requestHash,
  idempotencyKey: row.idempotencyKey,
  factor: row.factor as StepUpFactor,
  passkeyChallenge: row.passkeyChallenge,
  codeHash: row.codeHash,
  answers: row.answers,
  createdAt: row.createdAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
});

export class PgStepUpStartRepository implements StepUpStartRepository {
  constructor(private readonly tables: Pick<IdentityTables, 'stepUpStarts'>) {}

  async create(start: StepUpStart): Promise<void> {
    await requireSystemTransaction()
      .insert(this.tables.stepUpStarts)
      .values({
        ...start,
        createdAt: new Date(start.createdAt),
        expiresAt: new Date(start.expiresAt),
      });
  }

  async find(id: string): Promise<StepUpStart | null> {
    const { stepUpStarts } = this.tables;
    // Locked until the transaction ends: answers to one start that arrive
    // together are counted one after the other.
    const rows = await requireSystemTransaction()
      .select()
      .from(stepUpStarts)
      .where(eq(stepUpStarts.id, id))
      .limit(1)
      .for('update');
    const row = rows[0];
    return row ? toStart(row) : null;
  }

  async recordAnswer(id: string, answers: number): Promise<void> {
    const { stepUpStarts } = this.tables;
    await requireSystemTransaction()
      .update(stepUpStarts)
      .set({ answers })
      .where(eq(stepUpStarts.id, id));
  }

  async remove(id: string): Promise<boolean> {
    const { stepUpStarts } = this.tables;
    // Of two removals at the same moment, the database gives the row to one.
    const rows = await requireSystemTransaction()
      .delete(stepUpStarts)
      .where(eq(stepUpStarts.id, id))
      .returning({ id: stepUpStarts.id });
    return rows.length > 0;
  }

  async keepNewest(userId: string, keep: number): Promise<void> {
    const { stepUpStarts } = this.tables;
    const transaction = requireSystemTransaction();
    // A person's starts made at once wait for each other here, so the
    // number kept holds, and so does the count of codes after it.
    await takeAdvisoryLock(
      transaction,
      stepUpStarts,
      `identity:step-up-starts:${userId}`,
    );
    const newest = transaction
      .select({ id: stepUpStarts.id })
      .from(stepUpStarts)
      .where(eq(stepUpStarts.userId, userId))
      .orderBy(desc(stepUpStarts.createdAt), desc(stepUpStarts.id))
      .limit(Math.max(0, keep));
    await transaction
      .delete(stepUpStarts)
      .where(
        and(
          eq(stepUpStarts.userId, userId),
          notInArray(stepUpStarts.id, newest),
        ),
      );
  }

  async codeStartsSince(userId: string, since: string): Promise<number> {
    const { stepUpStarts } = this.tables;
    const transaction = requireSystemTransaction();
    await takeAdvisoryLock(
      transaction,
      stepUpStarts,
      `identity:step-up-starts:${userId}`,
    );
    const rows = await transaction
      .select({ total: count() })
      .from(stepUpStarts)
      .where(
        and(
          eq(stepUpStarts.userId, userId),
          isNotNull(stepUpStarts.codeHash),
          gte(stepUpStarts.createdAt, new Date(since)),
        ),
      );
    return Number(rows[0]?.total ?? 0);
  }
}

export class PgStepUpLockoutRepository implements StepUpLockoutRepository {
  constructor(
    private readonly tables: Pick<IdentityTables, 'stepUpLockouts'>,
  ) {}

  async read(userId: string): Promise<Attempts> {
    const { stepUpLockouts } = this.tables;
    const transaction = requireSystemTransaction();
    // There may be no row to lock yet, so the lock is on the person's id.
    await takeAdvisoryLock(
      transaction,
      stepUpLockouts,
      `identity:step-up-lockouts:${userId}`,
    );
    const rows = await transaction
      .select()
      .from(stepUpLockouts)
      .where(eq(stepUpLockouts.userId, userId))
      .limit(1);
    const row = rows[0];
    return row
      ? {
          count: row.count,
          lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
          lockedUntil: row.lockedUntil?.toISOString() ?? null,
        }
      : { ...NO_PASSWORD_ATTEMPTS };
  }

  async save(userId: string, attempts: Attempts): Promise<void> {
    const { stepUpLockouts } = this.tables;
    const values = {
      count: attempts.count,
      lastAttemptAt:
        attempts.lastAttemptAt === null
          ? null
          : new Date(attempts.lastAttemptAt),
      lockedUntil:
        attempts.lockedUntil === null ? null : new Date(attempts.lockedUntil),
    };
    await requireSystemTransaction()
      .insert(stepUpLockouts)
      .values({ userId, ...values })
      .onConflictDoUpdate({ target: stepUpLockouts.userId, set: values });
  }
}
