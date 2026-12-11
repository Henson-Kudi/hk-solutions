import type {
  AuthenticatorRepository,
  BackupCodeRepository,
} from '@hk/core/identity/application';
import type {
  Authenticator,
  AuthenticatorStatus,
} from '@hk/core/identity/domain';
import { requireSystemTransaction } from '@hk/platform/db';
import { and, count, eq, isNull, min } from 'drizzle-orm';
import type { IdentityTables } from './schema';

/**
 * Authenticators and backup codes on PostgreSQL (ADR 0087). Global, like
 * the rest of identity's tables, so every method runs in a system
 * transaction (see createPgIdentityUnitOfWork).
 */

type AuthenticatorsTable = IdentityTables['authenticators'];

const iso = (value: Date | null): string | null =>
  value === null ? null : value.toISOString();
const date = (value: string | null): Date | null =>
  value === null ? null : new Date(value);

const toAuthenticator = (
  row: AuthenticatorsTable['$inferSelect'],
): Authenticator => ({
  userId: row.userId,
  status: row.status as AuthenticatorStatus,
  secret: { ciphertext: row.secretCiphertext, keyId: row.secretKeyId },
  checkedAt: iso(row.checkedAt),
  checks: row.checks,
  lastStep: row.lastStep,
  createdAt: row.createdAt.toISOString(),
  confirmedAt: iso(row.confirmedAt),
  expiresAt: iso(row.expiresAt),
});

export class PgAuthenticatorRepository implements AuthenticatorRepository {
  constructor(
    private readonly tables: Pick<IdentityTables, 'authenticators'>,
  ) {}

  async find(userId: string): Promise<Authenticator | null> {
    const { authenticators } = this.tables;
    // Locked to the end of the transaction: two codes sent together are
    // judged one after the other, and the second is refused as used.
    const rows = await requireSystemTransaction()
      .select()
      .from(authenticators)
      .where(eq(authenticators.userId, userId))
      .limit(1)
      .for('update');
    const row = rows[0];
    return row ? toAuthenticator(row) : null;
  }

  async save(authenticator: Authenticator): Promise<void> {
    const { authenticators } = this.tables;
    const values = {
      status: authenticator.status,
      secretCiphertext: authenticator.secret.ciphertext,
      secretKeyId: authenticator.secret.keyId,
      checkedAt: date(authenticator.checkedAt),
      checks: authenticator.checks,
      lastStep: authenticator.lastStep,
      createdAt: new Date(authenticator.createdAt),
      confirmedAt: date(authenticator.confirmedAt),
      expiresAt: date(authenticator.expiresAt),
    };
    await requireSystemTransaction()
      .insert(authenticators)
      .values({ userId: authenticator.userId, ...values })
      .onConflictDoUpdate({ target: authenticators.userId, set: values });
  }

  async remove(userId: string): Promise<boolean> {
    const { authenticators } = this.tables;
    const removed = await requireSystemTransaction()
      .delete(authenticators)
      .where(eq(authenticators.userId, userId))
      .returning({ userId: authenticators.userId });
    return removed.length > 0;
  }
}

/**
 * Backup codes. The use case locks the person's authenticator row first,
 * so changes to one person's codes never run side by side; `use` is a
 * single statement besides, so a code is used once even without that.
 */
export class PgBackupCodeRepository implements BackupCodeRepository {
  constructor(private readonly tables: Pick<IdentityTables, 'backupCodes'>) {}

  async prepare(
    userId: string,
    hashes: readonly string[],
    at: string,
  ): Promise<void> {
    const { backupCodes } = this.tables;
    const transaction = requireSystemTransaction();
    await transaction
      .delete(backupCodes)
      .where(
        and(eq(backupCodes.userId, userId), eq(backupCodes.codeSet, 'pending')),
      );
    if (hashes.length === 0) return;
    await transaction.insert(backupCodes).values(
      hashes.map((codeHash) => ({
        userId,
        codeSet: 'pending',
        codeHash,
        createdAt: new Date(at),
        usedAt: null,
      })),
    );
  }

  async pendingSince(userId: string): Promise<string | null> {
    const { backupCodes } = this.tables;
    const rows = await requireSystemTransaction()
      .select({ since: min(backupCodes.createdAt) })
      .from(backupCodes)
      .where(
        and(eq(backupCodes.userId, userId), eq(backupCodes.codeSet, 'pending')),
      );
    return iso(rows[0]?.since ?? null);
  }

  async activate(userId: string): Promise<void> {
    const { backupCodes } = this.tables;
    const transaction = requireSystemTransaction();
    await transaction
      .delete(backupCodes)
      .where(
        and(eq(backupCodes.userId, userId), eq(backupCodes.codeSet, 'active')),
      );
    await transaction
      .update(backupCodes)
      .set({ codeSet: 'active' })
      .where(
        and(eq(backupCodes.userId, userId), eq(backupCodes.codeSet, 'pending')),
      );
  }

  async use(userId: string, hash: string, at: string): Promise<boolean> {
    const { backupCodes } = this.tables;
    const used = await requireSystemTransaction()
      .update(backupCodes)
      .set({ usedAt: new Date(at) })
      .where(
        and(
          eq(backupCodes.userId, userId),
          eq(backupCodes.codeSet, 'active'),
          eq(backupCodes.codeHash, hash),
          isNull(backupCodes.usedAt),
        ),
      )
      .returning({ userId: backupCodes.userId });
    return used.length > 0;
  }

  async left(userId: string): Promise<number> {
    const { backupCodes } = this.tables;
    const rows = await requireSystemTransaction()
      .select({ left: count() })
      .from(backupCodes)
      .where(
        and(
          eq(backupCodes.userId, userId),
          eq(backupCodes.codeSet, 'active'),
          isNull(backupCodes.usedAt),
        ),
      );
    return rows[0]?.left ?? 0;
  }

  async removeAll(userId: string): Promise<void> {
    const { backupCodes } = this.tables;
    await requireSystemTransaction()
      .delete(backupCodes)
      .where(eq(backupCodes.userId, userId));
  }
}
