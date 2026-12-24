import type {
  StaffAuthenticator,
  StaffInviteRepository,
  StaffPendingSignIn,
  StaffRepository,
  StaffRoleRepository,
  StaffSecretRepository,
  StaffSession,
  StaffSessionEndReason,
  StaffSessionRepository,
  StaffUnitOfWork,
  StoredStaffInvite,
} from '@hk/core/staff/application';
import {
  HK_ADMIN_ROLE_KEY,
  staffRoleNameKey,
  type StaffMember,
  type StaffRole,
  type StaffStatus,
} from '@hk/core/staff/domain';
import { NO_PASSWORD_ATTEMPTS, type Attempts } from '@hk/core/identity/domain';
import {
  requireSystemTransaction,
  takeAdvisoryLock,
  withSystemTransaction,
  type Database,
} from '@hk/platform/db';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  isNull,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import type { StaffTables } from './schema';

/**
 * HK's staff on PostgreSQL (ADR 0120). The tables are global, so every
 * method runs in a system transaction: createPgStaffUnitOfWork opens one.
 *
 * Rows a change depends on are locked to the end of the transaction
 * (`for update`): an authenticator, a pending sign-in, a session found by
 * its refresh token, an invitation found by its token. Two requests that
 * race are then judged one after the other.
 */

const iso = (value: Date | null): string | null =>
  value === null ? null : value.toISOString();
const date = (value: string | null): Date | null =>
  value === null ? null : new Date(value);

export const createPgStaffUnitOfWork = (
  database: Database,
): StaffUnitOfWork => ({
  run: (work) => withSystemTransaction(database, work),
});

type MemberRow = StaffTables['staffMembers']['$inferSelect'];
const toMember = (row: MemberRow): StaffMember => ({
  id: row.id,
  email: row.email,
  name: row.name,
  roleId: row.roleId,
  status: row.status as StaffStatus,
  passwordHash: row.passwordHash,
  createdAt: row.createdAt.toISOString(),
  invitedBy: row.invitedBy,
});

export class PgStaffRepository implements StaffRepository {
  constructor(private readonly tables: StaffTables) {}

  async findById(id: string): Promise<StaffMember | null> {
    const { staffMembers } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(staffMembers)
      .where(eq(staffMembers.id, id))
      .limit(1);
    return rows[0] ? toMember(rows[0]) : null;
  }

  async findByEmail(email: string): Promise<StaffMember | null> {
    const { staffMembers } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(staffMembers)
      .where(
        and(eq(staffMembers.email, email), ne(staffMembers.status, 'removed')),
      )
      .limit(1);
    return rows[0] ? toMember(rows[0]) : null;
  }

  async list(): Promise<StaffMember[]> {
    const { staffMembers } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(staffMembers)
      .orderBy(asc(staffMembers.name), asc(staffMembers.id));
    return rows.map(toMember);
  }

  async countAll(): Promise<number> {
    const { staffMembers } = this.tables;
    const rows = await requireSystemTransaction()
      .select({ n: count() })
      .from(staffMembers);
    return rows[0]?.n ?? 0;
  }

  async countActiveWithRole(roleId: string): Promise<number> {
    const { staffMembers } = this.tables;
    const rows = await requireSystemTransaction()
      .select({ n: count() })
      .from(staffMembers)
      .where(
        and(eq(staffMembers.roleId, roleId), eq(staffMembers.status, 'active')),
      );
    return rows[0]?.n ?? 0;
  }

  async insert(member: StaffMember): Promise<void> {
    await requireSystemTransaction()
      .insert(this.tables.staffMembers)
      .values({
        ...member,
        createdAt: new Date(member.createdAt),
      });
  }

  async save(member: StaffMember): Promise<void> {
    const { staffMembers } = this.tables;
    const saved = await requireSystemTransaction()
      .update(staffMembers)
      .set({
        email: member.email,
        name: member.name,
        roleId: member.roleId,
        status: member.status,
        passwordHash: member.passwordHash,
      })
      .where(eq(staffMembers.id, member.id))
      .returning({ id: staffMembers.id });
    if (saved.length === 0) throw new Error('No such staff member.');
  }

  async lockDirectory(): Promise<void> {
    await takeAdvisoryLock(
      requireSystemTransaction(),
      this.tables.staffMembers,
      'staff:directory',
    );
  }
}

type RoleRow = StaffTables['staffRoles']['$inferSelect'];
const toRole = (row: RoleRow): StaffRole => ({
  id: row.id,
  key: row.key,
  name: row.name,
  permissions: row.permissions as StaffRole['permissions'],
  createdAt: row.createdAt.toISOString(),
});

export class PgStaffRoleRepository implements StaffRoleRepository {
  constructor(private readonly tables: StaffTables) {}

  async list(): Promise<StaffRole[]> {
    const { staffRoles } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(staffRoles)
      .orderBy(
        sql`(${staffRoles.key} is not distinct from ${HK_ADMIN_ROLE_KEY}) desc`,
        asc(staffRoles.name),
        asc(staffRoles.id),
      );
    return rows.map(toRole);
  }

  private async one(where: ReturnType<typeof eq>): Promise<StaffRole | null> {
    const rows = await requireSystemTransaction()
      .select()
      .from(this.tables.staffRoles)
      .where(where)
      .limit(1);
    return rows[0] ? toRole(rows[0]) : null;
  }

  findById(id: string): Promise<StaffRole | null> {
    return this.one(eq(this.tables.staffRoles.id, id));
  }

  findByKey(key: string): Promise<StaffRole | null> {
    return this.one(eq(this.tables.staffRoles.key, key));
  }

  findByName(name: string): Promise<StaffRole | null> {
    return this.one(eq(this.tables.staffRoles.nameKey, staffRoleNameKey(name)));
  }

  async insert(role: StaffRole): Promise<void> {
    await requireSystemTransaction()
      .insert(this.tables.staffRoles)
      .values({
        ...role,
        nameKey: staffRoleNameKey(role.name),
        createdAt: new Date(role.createdAt),
      });
  }

  async save(role: StaffRole): Promise<void> {
    const { staffRoles } = this.tables;
    const saved = await requireSystemTransaction()
      .update(staffRoles)
      .set({
        name: role.name,
        nameKey: staffRoleNameKey(role.name),
        permissions: role.permissions,
      })
      .where(eq(staffRoles.id, role.id))
      .returning({ id: staffRoles.id });
    if (saved.length === 0) throw new Error('No such role.');
  }

  async delete(id: string): Promise<void> {
    await requireSystemTransaction()
      .delete(this.tables.staffRoles)
      .where(eq(this.tables.staffRoles.id, id));
  }

  async countUses(id: string, now: string): Promise<number> {
    const { staffMembers, staffInvites } = this.tables;
    const transaction = requireSystemTransaction();
    const members = await transaction
      .select({ n: count() })
      .from(staffMembers)
      .where(eq(staffMembers.roleId, id));
    const invites = await transaction
      .select({ n: count() })
      .from(staffInvites)
      .where(and(eq(staffInvites.roleId, id), openInvite(this.tables, now)));
    return (members[0]?.n ?? 0) + (invites[0]?.n ?? 0);
  }
}

const openInvite = (tables: StaffTables, now: string) =>
  and(
    isNull(tables.staffInvites.acceptedAt),
    isNull(tables.staffInvites.revokedAt),
    gt(tables.staffInvites.expiresAt, new Date(now)),
  );

type InviteRow = StaffTables['staffInvites']['$inferSelect'];
const toInvite = (row: InviteRow): StoredStaffInvite => ({
  id: row.id,
  email: row.email,
  name: row.name,
  roleId: row.roleId,
  tokenHash: row.tokenHash,
  invitedBy: row.invitedBy,
  createdAt: row.createdAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
  acceptedAt: iso(row.acceptedAt),
  revokedAt: iso(row.revokedAt),
  setupSecret:
    row.setupSecretCiphertext === null || row.setupSecretKeyId === null
      ? null
      : { ciphertext: row.setupSecretCiphertext, keyId: row.setupSecretKeyId },
});

const inviteValues = (invite: StoredStaffInvite) => ({
  email: invite.email,
  name: invite.name,
  roleId: invite.roleId,
  tokenHash: invite.tokenHash,
  invitedBy: invite.invitedBy,
  createdAt: new Date(invite.createdAt),
  expiresAt: new Date(invite.expiresAt),
  acceptedAt: date(invite.acceptedAt),
  revokedAt: date(invite.revokedAt),
  setupSecretCiphertext: invite.setupSecret?.ciphertext ?? null,
  setupSecretKeyId: invite.setupSecret?.keyId ?? null,
});

export class PgStaffInviteRepository implements StaffInviteRepository {
  constructor(private readonly tables: StaffTables) {}

  async findById(id: string): Promise<StoredStaffInvite | null> {
    const { staffInvites } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(staffInvites)
      .where(eq(staffInvites.id, id))
      .limit(1)
      .for('update');
    return rows[0] ? toInvite(rows[0]) : null;
  }

  async findByTokenHash(hash: string): Promise<StoredStaffInvite | null> {
    const { staffInvites } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(staffInvites)
      .where(eq(staffInvites.tokenHash, hash))
      .limit(1)
      .for('update');
    return rows[0] ? toInvite(rows[0]) : null;
  }

  async listOpen(now: string): Promise<StoredStaffInvite[]> {
    const { staffInvites } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(staffInvites)
      .where(openInvite(this.tables, now))
      .orderBy(desc(staffInvites.createdAt), desc(staffInvites.id));
    return rows.map(toInvite);
  }

  async findOpenByEmail(
    email: string,
    now: string,
  ): Promise<StoredStaffInvite | null> {
    const { staffInvites } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(staffInvites)
      .where(and(eq(staffInvites.email, email), openInvite(this.tables, now)))
      .limit(1);
    return rows[0] ? toInvite(rows[0]) : null;
  }

  async insert(invite: StoredStaffInvite): Promise<void> {
    await requireSystemTransaction()
      .insert(this.tables.staffInvites)
      .values({ id: invite.id, ...inviteValues(invite) });
  }

  async save(invite: StoredStaffInvite): Promise<void> {
    const { staffInvites } = this.tables;
    const saved = await requireSystemTransaction()
      .update(staffInvites)
      .set(inviteValues(invite))
      .where(eq(staffInvites.id, invite.id))
      .returning({ id: staffInvites.id });
    if (saved.length === 0) throw new Error('No such invite.');
  }
}

export class PgStaffSecretRepository implements StaffSecretRepository {
  constructor(private readonly tables: StaffTables) {}

  async findAuthenticator(staffId: string): Promise<StaffAuthenticator | null> {
    const { staffAuthenticators } = this.tables;
    // Locked: two codes sent together are judged one after the other, and
    // the second is refused as used.
    const rows = await requireSystemTransaction()
      .select()
      .from(staffAuthenticators)
      .where(eq(staffAuthenticators.staffId, staffId))
      .limit(1)
      .for('update');
    const row = rows[0];
    return row
      ? {
          staffId: row.staffId,
          secret: { ciphertext: row.secretCiphertext, keyId: row.secretKeyId },
          lastStep: row.lastStep,
        }
      : null;
  }

  async saveAuthenticator(authenticator: StaffAuthenticator): Promise<void> {
    const { staffAuthenticators } = this.tables;
    const values = {
      secretCiphertext: authenticator.secret.ciphertext,
      secretKeyId: authenticator.secret.keyId,
      lastStep: authenticator.lastStep,
    };
    await requireSystemTransaction()
      .insert(staffAuthenticators)
      .values({ staffId: authenticator.staffId, ...values })
      .onConflictDoUpdate({ target: staffAuthenticators.staffId, set: values });
  }

  async replaceBackupCodes(
    staffId: string,
    hashes: readonly string[],
    at: string,
  ): Promise<void> {
    const { staffBackupCodes } = this.tables;
    const transaction = requireSystemTransaction();
    await transaction
      .delete(staffBackupCodes)
      .where(eq(staffBackupCodes.staffId, staffId));
    if (hashes.length > 0) {
      await transaction.insert(staffBackupCodes).values(
        hashes.map((codeHash) => ({
          staffId,
          codeHash,
          createdAt: new Date(at),
        })),
      );
    }
  }

  async useBackupCode(
    staffId: string,
    hash: string,
    at: string,
  ): Promise<boolean> {
    const { staffBackupCodes } = this.tables;
    const used = await requireSystemTransaction()
      .update(staffBackupCodes)
      .set({ usedAt: new Date(at) })
      .where(
        and(
          eq(staffBackupCodes.staffId, staffId),
          eq(staffBackupCodes.codeHash, hash),
          isNull(staffBackupCodes.usedAt),
        ),
      )
      .returning({ staffId: staffBackupCodes.staffId });
    return used.length > 0;
  }

  async backupCodesLeft(staffId: string): Promise<number> {
    const { staffBackupCodes } = this.tables;
    const rows = await requireSystemTransaction()
      .select({ n: count() })
      .from(staffBackupCodes)
      .where(
        and(
          eq(staffBackupCodes.staffId, staffId),
          isNull(staffBackupCodes.usedAt),
        ),
      );
    return rows[0]?.n ?? 0;
  }

  async attempts(
    staffId: string,
    kind: 'password' | 'code',
  ): Promise<Attempts> {
    const { staffAttempts } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(staffAttempts)
      .where(
        and(eq(staffAttempts.staffId, staffId), eq(staffAttempts.kind, kind)),
      )
      .limit(1)
      .for('update');
    const row = rows[0];
    return row
      ? {
          count: row.count,
          lastAttemptAt: iso(row.lastAttemptAt),
          lockedUntil: iso(row.lockedUntil),
        }
      : { ...NO_PASSWORD_ATTEMPTS };
  }

  async saveAttempts(
    staffId: string,
    kind: 'password' | 'code',
    attempts: Attempts,
  ): Promise<void> {
    const { staffAttempts } = this.tables;
    const values = {
      count: attempts.count,
      lastAttemptAt: date(attempts.lastAttemptAt),
      lockedUntil: date(attempts.lockedUntil),
    };
    await requireSystemTransaction()
      .insert(staffAttempts)
      .values({ staffId, kind, ...values })
      .onConflictDoUpdate({
        target: [staffAttempts.staffId, staffAttempts.kind],
        set: values,
      });
  }
}

type SessionRow = StaffTables['staffSessions']['$inferSelect'];
const toSession = (row: SessionRow): StaffSession => ({
  id: row.id,
  staffId: row.staffId,
  startedAt: row.startedAt.toISOString(),
  endsAt: row.endsAt.toISOString(),
  secondStep: row.secondStep as StaffSession['secondStep'],
  accessHash: row.accessHash,
  accessExpiresAt: row.accessExpiresAt.toISOString(),
  refreshHash: row.refreshHash,
  previousRefreshHash: row.previousRefreshHash,
  rotatedAt: iso(row.rotatedAt),
  endedAt: iso(row.endedAt),
  endReason: row.endReason as StaffSessionEndReason | null,
});

const sessionValues = (session: StaffSession) => ({
  staffId: session.staffId,
  startedAt: new Date(session.startedAt),
  endsAt: new Date(session.endsAt),
  secondStep: session.secondStep,
  accessHash: session.accessHash,
  accessExpiresAt: new Date(session.accessExpiresAt),
  refreshHash: session.refreshHash,
  previousRefreshHash: session.previousRefreshHash,
  rotatedAt: date(session.rotatedAt),
  endedAt: date(session.endedAt),
  endReason: session.endReason,
});

type PendingRow = StaffTables['staffPendingSignIns']['$inferSelect'];
const toPending = (row: PendingRow): StaffPendingSignIn => ({
  id: row.id,
  staffId: row.staffId,
  tokenHash: row.tokenHash,
  expiresAt: row.expiresAt.toISOString(),
  usedAt: iso(row.usedAt),
});

export class PgStaffSessionRepository implements StaffSessionRepository {
  constructor(private readonly tables: StaffTables) {}

  async insertPendingSignIn(pending: StaffPendingSignIn): Promise<void> {
    await requireSystemTransaction()
      .insert(this.tables.staffPendingSignIns)
      .values({
        ...pending,
        expiresAt: new Date(pending.expiresAt),
        usedAt: date(pending.usedAt),
      });
  }

  async findPendingSignIn(
    tokenHash: string,
  ): Promise<StaffPendingSignIn | null> {
    const { staffPendingSignIns } = this.tables;
    // Locked: two second steps with one sign-in token start one session.
    const rows = await requireSystemTransaction()
      .select()
      .from(staffPendingSignIns)
      .where(eq(staffPendingSignIns.tokenHash, tokenHash))
      .limit(1)
      .for('update');
    return rows[0] ? toPending(rows[0]) : null;
  }

  async savePendingSignIn(pending: StaffPendingSignIn): Promise<void> {
    const { staffPendingSignIns } = this.tables;
    await requireSystemTransaction()
      .update(staffPendingSignIns)
      .set({
        expiresAt: new Date(pending.expiresAt),
        usedAt: date(pending.usedAt),
      })
      .where(eq(staffPendingSignIns.id, pending.id));
  }

  async insert(session: StaffSession): Promise<void> {
    await requireSystemTransaction()
      .insert(this.tables.staffSessions)
      .values({ id: session.id, ...sessionValues(session) });
  }

  async save(session: StaffSession): Promise<void> {
    const { staffSessions } = this.tables;
    const saved = await requireSystemTransaction()
      .update(staffSessions)
      .set(sessionValues(session))
      .where(eq(staffSessions.id, session.id))
      .returning({ id: staffSessions.id });
    if (saved.length === 0) throw new Error('No such session.');
  }

  async findByAccessHash(hash: string): Promise<StaffSession | null> {
    const { staffSessions } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(staffSessions)
      .where(eq(staffSessions.accessHash, hash))
      .limit(1);
    return rows[0] ? toSession(rows[0]) : null;
  }

  async findByRefreshHash(hash: string): Promise<StaffSession | null> {
    const { staffSessions } = this.tables;
    // Locked: two refreshes with one token rotate the pair once.
    const rows = await requireSystemTransaction()
      .select()
      .from(staffSessions)
      .where(
        or(
          eq(staffSessions.refreshHash, hash),
          eq(staffSessions.previousRefreshHash, hash),
        ),
      )
      .limit(1)
      .for('update');
    return rows[0] ? toSession(rows[0]) : null;
  }

  async endAll(
    staffId: string,
    reason: StaffSessionEndReason,
    at: string,
  ): Promise<void> {
    const { staffSessions } = this.tables;
    await requireSystemTransaction()
      .update(staffSessions)
      .set({ endedAt: new Date(at), endReason: reason })
      .where(
        and(eq(staffSessions.staffId, staffId), isNull(staffSessions.endedAt)),
      );
  }
}

/** Every staff store over one set of tables. */
export const createPgStaffStore = (
  tables: StaffTables,
  database: Database,
) => ({
  staff: new PgStaffRepository(tables),
  roles: new PgStaffRoleRepository(tables),
  invites: new PgStaffInviteRepository(tables),
  secrets: new PgStaffSecretRepository(tables),
  sessions: new PgStaffSessionRepository(tables),
  unitOfWork: createPgStaffUnitOfWork(database),
});
