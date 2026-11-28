import type {
  PinRepository,
  StepUpAttemptsRepository,
} from '@hk/core/identity/application';
import {
  NO_PASSWORD_ATTEMPTS,
  type Attempts,
  type MemberPin,
  type StepUpSubject,
} from '@hk/core/identity/domain';
import {
  ScopedRepository,
  requireTenantContext,
  type Row,
} from '@hk/platform/db';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { AccessTables } from './access-schema';

/**
 * Approval PINs and the counts of PIN attempts, on PostgreSQL.
 *
 * Both tables are tenant-scoped and go through ScopedRepository, inside a
 * tenant transaction: every query is filtered by the business in the
 * tenant context, and row-level security refuses anything else.
 */

type PinsTable = AccessTables['memberPins'];
type AttemptsTable = AccessTables['stepUpAttempts'];

const toPin = (row: Row<PinsTable>): MemberPin => ({
  membershipId: row.membershipId,
  hash: row.pinHash,
  version: row.pinVersion,
  setAt: row.setAt.toISOString(),
});

class PinRows extends ScopedRepository<PinsTable> {
  constructor(table: PinsTable) {
    super(table);
  }

  byMembership = async (membershipId: string) =>
    (
      await this.find(eq(this.table.membershipId, membershipId), { limit: 1 })
    )[0];

  membershipIds = () =>
    this.transaction
      .select({ membershipId: this.table.membershipId })
      .from(this.table)
      .where(this.scope())
      .orderBy(asc(this.table.membershipId));

  async put(pin: MemberPin, newId: string): Promise<void> {
    const context = requireTenantContext();
    const values = {
      pinHash: pin.hash,
      pinVersion: pin.version,
      setAt: new Date(pin.setAt),
    };
    await this.transaction
      .insert(this.table)
      .values({
        id: newId,
        tenantId: context.tenantId,
        businessId: context.businessId,
        createdBy: context.userId ?? null,
        membershipId: pin.membershipId,
        ...values,
      })
      // One PIN per member: setting it again replaces it. Row-level
      // security lets the update touch only this business's own row.
      .onConflictDoUpdate({
        target: [this.table.businessId, this.table.membershipId],
        set: {
          ...values,
          updatedAt: sql`now()`,
          version: sql`${this.table.version} + 1`,
        },
      });
  }

  async dropFor(membershipId: string): Promise<boolean> {
    const rows = await this.transaction
      .delete(this.table)
      .where(this.scope(eq(this.table.membershipId, membershipId)))
      .returning({ id: this.table.id });
    return rows.length > 0;
  }
}

export class PgPinRepository implements PinRepository {
  private readonly rows: PinRows;

  /** `newId` makes row ids: a UUID v7 generator in production. */
  constructor(
    tables: AccessTables,
    private readonly newId: () => string,
  ) {
    this.rows = new PinRows(tables.memberPins);
  }

  async findByMembership(membershipId: string): Promise<MemberPin | null> {
    const row = await this.rows.byMembership(membershipId);
    return row ? toPin(row) : null;
  }

  async membershipsWithPin(): Promise<string[]> {
    return (await this.rows.membershipIds()).map((row) => row.membershipId);
  }

  save(pin: MemberPin): Promise<void> {
    return this.rows.put(pin, this.newId());
  }

  remove(membershipId: string): Promise<boolean> {
    return this.rows.dropFor(membershipId);
  }
}

const iso = (value: Date | null): string | null =>
  value === null ? null : value.toISOString();

const dateOrNull = (value: string | null): Date | null =>
  value === null ? null : new Date(value);

class AttemptRows extends ScopedRepository<AttemptsTable> {
  constructor(table: AttemptsTable) {
    super(table);
  }

  private matching(subject: StepUpSubject) {
    return this.scope(
      and(
        eq(this.table.subjectKind, subject.kind),
        eq(this.table.subjectId, subject.id),
      ),
    );
  }

  async lockAndRead(subject: StepUpSubject): Promise<Attempts> {
    const context = requireTenantContext();
    // There may be no row to lock yet, so the lock is on the subject's name
    // itself, within its business. It is held until the transaction ends:
    // attempts that arrive together are counted one after the other.
    const name = `identity:step-up:${context.businessId}:${subject.kind}:${subject.id}`;
    await this.transaction.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`,
    );
    const rows = await this.transaction
      .select()
      .from(this.table)
      .where(this.matching(subject))
      .limit(1);
    const row = rows[0];
    return row
      ? {
          count: row.count,
          lastAttemptAt: iso(row.lastAttemptAt),
          lockedUntil: iso(row.lockedUntil),
        }
      : { ...NO_PASSWORD_ATTEMPTS };
  }

  async put(
    subject: StepUpSubject,
    attempts: Attempts,
    newId: string,
  ): Promise<void> {
    const context = requireTenantContext();
    const values = {
      count: attempts.count,
      lastAttemptAt: dateOrNull(attempts.lastAttemptAt),
      lockedUntil: dateOrNull(attempts.lockedUntil),
    };
    await this.transaction
      .insert(this.table)
      .values({
        id: newId,
        tenantId: context.tenantId,
        businessId: context.businessId,
        createdBy: context.userId ?? null,
        subjectKind: subject.kind,
        subjectId: subject.id,
        ...values,
      })
      .onConflictDoUpdate({
        target: [
          this.table.businessId,
          this.table.subjectKind,
          this.table.subjectId,
        ],
        set: {
          ...values,
          updatedAt: sql`now()`,
          version: sql`${this.table.version} + 1`,
        },
      });
  }

  async dropFor(subject: StepUpSubject): Promise<void> {
    await this.transaction.delete(this.table).where(this.matching(subject));
  }
}

export class PgStepUpAttemptsRepository implements StepUpAttemptsRepository {
  private readonly rows: AttemptRows;

  /** `newId` makes row ids: a UUID v7 generator in production. */
  constructor(
    tables: AccessTables,
    private readonly newId: () => string,
  ) {
    this.rows = new AttemptRows(tables.stepUpAttempts);
  }

  read(subject: StepUpSubject): Promise<Attempts> {
    return this.rows.lockAndRead(subject);
  }

  save(subject: StepUpSubject, attempts: Attempts): Promise<void> {
    return this.rows.put(subject, attempts, this.newId());
  }

  clear(subject: StepUpSubject): Promise<void> {
    return this.rows.dropFor(subject);
  }
}
