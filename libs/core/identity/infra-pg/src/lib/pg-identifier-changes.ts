import type { IdentifierChangeRepository } from '@hk/core/identity/application';
import type {
  Identifier,
  IdentifierChange,
  IdentifierChangeStatus,
  IdentifierKind,
} from '@hk/core/identity/domain';
import { requireSystemTransaction } from '@hk/platform/db';
import { and, desc, eq, gt, type SQL } from 'drizzle-orm';
import type { IdentityTables } from './schema';

/**
 * Changes of phone number or email on PostgreSQL (ADR 0087, ADR 0092).
 * Global, like the rest of identity's tables, so every method runs in a
 * system transaction (see createPgIdentityUnitOfWork).
 */

type IdentifierChangesTable = IdentityTables['identifierChanges'];

const toChange = (
  row: IdentifierChangesTable['$inferSelect'],
): IdentifierChange => ({
  id: row.id,
  userId: row.userId,
  kind: row.kind as IdentifierKind,
  oldValue: row.oldValue,
  newValue: row.newValue,
  cancelTokenHash: row.cancelTokenHash,
  status: row.status as IdentifierChangeStatus,
  madeAt: row.madeAt.toISOString(),
  settlesAt: row.settlesAt.toISOString(),
  cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
});

export class PgIdentifierChangeRepository implements IdentifierChangeRepository {
  constructor(
    private readonly tables: Pick<
      IdentityTables,
      'identifierChanges' | 'users'
    >,
  ) {}

  /** The newest change matching `where` that is made and settles after `now`. */
  private async unsettled(
    now: string,
    where: SQL | undefined,
  ): Promise<IdentifierChange | null> {
    const { identifierChanges } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(identifierChanges)
      .where(
        and(
          where,
          eq(identifierChanges.status, 'made'),
          gt(identifierChanges.settlesAt, new Date(now)),
        ),
      )
      .orderBy(desc(identifierChanges.madeAt))
      .limit(1);
    const row = rows[0];
    return row ? toChange(row) : null;
  }

  async create(change: IdentifierChange): Promise<void> {
    await requireSystemTransaction()
      .insert(this.tables.identifierChanges)
      .values({
        id: change.id,
        userId: change.userId,
        kind: change.kind,
        oldValue: change.oldValue,
        newValue: change.newValue,
        cancelTokenHash: change.cancelTokenHash,
        status: change.status,
        madeAt: new Date(change.madeAt),
        settlesAt: new Date(change.settlesAt),
        cancelledAt: change.cancelledAt ? new Date(change.cancelledAt) : null,
      });
  }

  async findUnsettledFor(
    userId: string,
    kind: IdentifierKind,
    now: string,
  ): Promise<IdentifierChange | null> {
    const { identifierChanges, users } = this.tables;
    // The person's row is locked to the end of the transaction first: two
    // changes made at once are taken one after the other, and the second
    // finds the first.
    await requireSystemTransaction()
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    return this.unsettled(
      now,
      and(
        eq(identifierChanges.userId, userId),
        eq(identifierChanges.kind, kind),
      ),
    );
  }

  findUnsettledTo(
    identifier: Identifier,
    now: string,
  ): Promise<IdentifierChange | null> {
    const { identifierChanges } = this.tables;
    return this.unsettled(
      now,
      and(
        eq(identifierChanges.kind, identifier.kind),
        eq(identifierChanges.newValue, identifier.value),
      ),
    );
  }

  findUnsettledFrom(
    identifier: Identifier,
    now: string,
  ): Promise<IdentifierChange | null> {
    const { identifierChanges } = this.tables;
    return this.unsettled(
      now,
      and(
        eq(identifierChanges.kind, identifier.kind),
        eq(identifierChanges.oldValue, identifier.value),
      ),
    );
  }

  async findByCancelTokenHash(hash: string): Promise<IdentifierChange | null> {
    const { identifierChanges } = this.tables;
    // Locked: two taps on the link are taken one after the other.
    const rows = await requireSystemTransaction()
      .select()
      .from(identifierChanges)
      .where(eq(identifierChanges.cancelTokenHash, hash))
      .limit(1)
      .for('update');
    const row = rows[0];
    return row ? toChange(row) : null;
  }

  async cancel(id: string, at: string): Promise<boolean> {
    const { identifierChanges } = this.tables;
    const rows = await requireSystemTransaction()
      .update(identifierChanges)
      .set({ status: 'cancelled', cancelledAt: new Date(at) })
      .where(
        and(eq(identifierChanges.id, id), eq(identifierChanges.status, 'made')),
      )
      .returning({ id: identifierChanges.id });
    return rows.length > 0;
  }
}
