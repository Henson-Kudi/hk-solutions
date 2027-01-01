import type {
  AccessUnitOfWork,
  DirectoryEntry,
  InvitePointer,
  InviteRepository,
  InviteTokenDirectory,
  BusinessScope,
  MembershipDirectory,
  MembershipRepository,
  RoleRepository,
} from '@hk/core/identity/application';
import {
  IDENTITY_ERRORS,
  SYSTEM_ROLE_KEYS,
  type Identifier,
  type Invite,
  type InviteStatus,
  type MemberStatus,
  type HomeFocus,
  type Membership,
  type Role,
  type SystemRoleKey,
} from '@hk/core/identity/domain';
import {
  ScopedRepository,
  requireSystemTransaction,
  requireTenantContext,
  requireTenantTransaction,
  runWithTenantContext,
  withSystemTransaction,
  withTenantTransaction,
  type Database,
  type Row,
} from '@hk/platform/db';
import { DomainError, isDomainError } from '@hk/platform/universal';
import { and, asc, desc, eq, gt, gte, ne, sql, type SQL } from 'drizzle-orm';
import type { AccessTables } from './access-schema';

/**
 * Access repositories on PostgreSQL.
 *
 * Roles and memberships go through ScopedRepository, inside a tenant
 * transaction: every query is filtered by the business in the tenant
 * context, and row-level security refuses anything else. The directory is a
 * global table: written inside the tenant transaction that changes a
 * membership, read inside a system transaction.
 */

const stale = (): DomainError =>
  new DomainError(
    IDENTITY_ERRORS.CHANGED_MEANWHILE,
    'It was changed by someone else. Read it again and retry.',
    { kind: 'conflict' },
  );

/** Turns the platform's "stale" and "not found" into the one answer the ports promise. */
const orStale = async <T>(action: () => Promise<T>): Promise<T> => {
  try {
    return await action();
  } catch (error) {
    if (
      isDomainError(error) &&
      (error.code === 'ROW_STALE_VERSION' || error.code === 'ROW_NOT_FOUND')
    ) {
      throw stale();
    }
    throw error;
  }
};

type RolesTable = AccessTables['roles'];
type MembershipsTable = AccessTables['memberships'];

const toRole = (row: Row<RolesTable>): Role => ({
  id: row.id,
  key: row.key as SystemRoleKey | null,
  name: row.name,
  permissions: row.permissions,
  requiresStrongFactor: row.requiresStrongFactor,
  version: row.version,
});

const toMembership = (row: Row<MembershipsTable>): Membership => ({
  id: row.id,
  userId: row.userId,
  roleId: row.roleId,
  branchIds: row.branchIds,
  status: row.status as MemberStatus,
  joinedAt: row.joinedAt.toISOString(),
  version: row.version,
  ...(row.homeFocus === null ? {} : { homeFocus: row.homeFocus as HomeFocus }),
});

class RoleRows extends ScopedRepository<RolesTable> {
  constructor(table: RolesTable) {
    super(table);
  }

  all = () => this.find();
  byId = (id: string) => this.findById(id);
  byKey = async (key: string) =>
    (await this.find(eq(this.table.key, key), { limit: 1 }))[0];
  add = (role: Role) =>
    this.insert({
      id: role.id,
      key: role.key,
      name: role.name,
      permissions: [...role.permissions],
      requiresStrongFactor: role.requiresStrongFactor,
    });
  change = (role: Role) =>
    this.update(role.id, role.version, {
      name: role.name,
      permissions: [...role.permissions],
      requiresStrongFactor: role.requiresStrongFactor,
    });
  drop = (id: string) => this.delete(id);
}

const systemOrder = (role: Role): number =>
  role.key === null
    ? SYSTEM_ROLE_KEYS.length
    : SYSTEM_ROLE_KEYS.indexOf(role.key);

export class PgRoleRepository implements RoleRepository {
  private readonly rows: RoleRows;

  constructor(tables: AccessTables) {
    this.rows = new RoleRows(tables.roles);
  }

  async list(): Promise<Role[]> {
    // A business has at most fifty roles, so the order is made here.
    return (await this.rows.all())
      .map(toRole)
      .sort(
        (a, b) =>
          systemOrder(a) - systemOrder(b) ||
          (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1),
      );
  }

  async findById(roleId: string): Promise<Role | null> {
    const row = await this.rows.byId(roleId);
    return row ? toRole(row) : null;
  }

  async findByKey(key: SystemRoleKey): Promise<Role | null> {
    const row = await this.rows.byKey(key);
    return row ? toRole(row) : null;
  }

  async create(role: Role): Promise<void> {
    await this.rows.add(role);
  }

  async update(role: Role): Promise<Role> {
    return toRole(await orStale(() => this.rows.change(role)));
  }

  remove(roleId: string): Promise<boolean> {
    return this.rows.drop(roleId);
  }
}

class MembershipRows extends ScopedRepository<MembershipsTable> {
  constructor(table: MembershipsTable) {
    super(table);
  }

  byId = (id: string) => this.findById(id);
  byUser = async (userId: string) =>
    (await this.find(eq(this.table.userId, userId), { limit: 1 }))[0];

  all = () =>
    this.transaction
      .select()
      .from(this.table)
      .where(this.scope())
      .orderBy(asc(this.table.joinedAt), asc(this.table.id));

  async countWithRole(roleId: string): Promise<number> {
    const rows = await this.transaction
      .select({ n: sql<number>`count(*)::int` })
      .from(this.table)
      .where(
        this.scope(
          and(eq(this.table.roleId, roleId), ne(this.table.status, 'removed')),
        ),
      );
    return rows[0]?.n ?? 0;
  }

  /** Inserts, unless the person already has a membership here. */
  async addUnlessPresent(membership: Membership): Promise<boolean> {
    const context = requireTenantContext();
    const rows = await this.transaction
      .insert(this.table)
      .values({
        id: membership.id,
        tenantId: context.tenantId,
        businessId: context.businessId,
        createdBy: context.userId ?? null,
        userId: membership.userId,
        roleId: membership.roleId,
        branchIds:
          membership.branchIds === null ? null : [...membership.branchIds],
        status: membership.status,
        joinedAt: new Date(membership.joinedAt),
        homeFocus: membership.homeFocus ?? null,
      })
      // The unique index decides, so two additions of one person at the
      // same moment cannot both succeed.
      .onConflictDoNothing({
        target: [this.table.businessId, this.table.userId],
      })
      .returning({ id: this.table.id });
    return rows.length > 0;
  }

  change = (membership: Membership) =>
    this.update(membership.id, membership.version, {
      roleId: membership.roleId,
      branchIds:
        membership.branchIds === null ? null : [...membership.branchIds],
      status: membership.status,
      joinedAt: new Date(membership.joinedAt),
      homeFocus: membership.homeFocus ?? null,
    });
}

export class PgMembershipRepository implements MembershipRepository {
  private readonly rows: MembershipRows;

  constructor(tables: AccessTables) {
    this.rows = new MembershipRows(tables.memberships);
  }

  async findById(membershipId: string): Promise<Membership | null> {
    const row = await this.rows.byId(membershipId);
    return row ? toMembership(row) : null;
  }

  async findByUser(userId: string): Promise<Membership | null> {
    const row = await this.rows.byUser(userId);
    return row ? toMembership(row) : null;
  }

  async list(): Promise<Membership[]> {
    return (await this.rows.all()).map(toMembership);
  }

  countWithRole(roleId: string): Promise<number> {
    return this.rows.countWithRole(roleId);
  }

  async create(membership: Membership): Promise<void> {
    if (!(await this.rows.addUnlessPresent(membership))) {
      throw new DomainError(
        IDENTITY_ERRORS.MEMBER_EXISTS,
        'This person is already a member of the business.',
        { kind: 'conflict' },
      );
    }
  }

  async update(membership: Membership): Promise<Membership> {
    return toMembership(await orStale(() => this.rows.change(membership)));
  }
}

export class PgMembershipDirectory implements MembershipDirectory {
  constructor(private readonly tables: AccessTables) {}

  async set(entry: DirectoryEntry): Promise<void> {
    const { userBusinesses } = this.tables;
    // Written in the tenant transaction that changes the membership, and
    // only for that business: the line can never be about another one.
    const transaction = requireTenantTransaction();
    const context = requireTenantContext();
    if (
      entry.tenantId !== context.tenantId ||
      entry.businessId !== context.businessId
    ) {
      throw new DomainError(
        'DIRECTORY_SCOPE_MISMATCH',
        'A directory line can only be written for the business this work is running for.',
        { kind: 'invariant' },
      );
    }
    await transaction
      .insert(userBusinesses)
      .values({
        userId: entry.userId,
        businessId: entry.businessId,
        tenantId: entry.tenantId,
        active: entry.active,
        strongFactorRequired: entry.strongFactorRequired,
      })
      .onConflictDoUpdate({
        target: [userBusinesses.userId, userBusinesses.businessId],
        set: {
          tenantId: entry.tenantId,
          active: entry.active,
          strongFactorRequired: entry.strongFactorRequired,
          updatedAt: sql`now()`,
        },
      });
  }

  async find(
    userId: string,
    businessId: string,
  ): Promise<DirectoryEntry | null> {
    const { userBusinesses } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(userBusinesses)
      .where(
        and(
          eq(userBusinesses.userId, userId),
          eq(userBusinesses.businessId, businessId),
        ),
      )
      .limit(1);
    const row = rows[0];
    return row
      ? {
          userId: row.userId,
          tenantId: row.tenantId,
          businessId: row.businessId,
          active: row.active,
          strongFactorRequired: row.strongFactorRequired,
        }
      : null;
  }

  async listActive(userId: string): Promise<DirectoryEntry[]> {
    const { userBusinesses } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(userBusinesses)
      .where(
        and(eq(userBusinesses.userId, userId), eq(userBusinesses.active, true)),
      )
      .orderBy(asc(userBusinesses.businessId));
    return rows.map((row) => ({
      userId: row.userId,
      tenantId: row.tenantId,
      businessId: row.businessId,
      active: row.active,
      strongFactorRequired: row.strongFactorRequired,
    }));
  }

  async requiresStrongFactor(userId: string): Promise<boolean> {
    const { userBusinesses } = this.tables;
    const rows = await requireSystemTransaction()
      .select({ userId: userBusinesses.userId })
      .from(userBusinesses)
      .where(
        and(
          eq(userBusinesses.userId, userId),
          eq(userBusinesses.active, true),
          eq(userBusinesses.strongFactorRequired, true),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async listBusinesses(input: {
    afterBusinessId?: string | null;
    limit: number;
  }): Promise<BusinessScope[]> {
    const { userBusinesses } = this.tables;
    const after = input.afterBusinessId ?? null;
    return requireSystemTransaction()
      .selectDistinct({
        tenantId: userBusinesses.tenantId,
        businessId: userBusinesses.businessId,
      })
      .from(userBusinesses)
      .where(after === null ? undefined : gt(userBusinesses.businessId, after))
      .orderBy(userBusinesses.businessId)
      .limit(input.limit);
  }
}

type InvitesTable = AccessTables['invites'];

const toInvite = (row: Row<InvitesTable>): Invite => ({
  id: row.id,
  identifier: {
    kind: row.identifierKind as Identifier['kind'],
    value: row.identifierValue,
  },
  roleId: row.roleId,
  branchIds: row.branchIds,
  status: row.status as InviteStatus,
  invitedBy: row.invitedBy,
  tokenHash: row.tokenHash,
  createdAt: row.invitedAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
  lastSentAt: row.lastSentAt ? row.lastSentAt.toISOString() : null,
  sendCount: row.sendCount,
  acceptedBy: row.acceptedBy,
  acceptedAt: row.acceptedAt ? row.acceptedAt.toISOString() : null,
  version: row.version,
});

const dateOrNull = (value: string | null): Date | null =>
  value === null ? null : new Date(value);

class InviteRows extends ScopedRepository<InvitesTable> {
  constructor(table: InvitesTable) {
    super(table);
  }

  byId = (id: string) => this.findById(id);

  pendingFor = async (identifier: Identifier) =>
    (
      await this.find(
        and(
          eq(this.table.identifierKind, identifier.kind),
          eq(this.table.identifierValue, identifier.value),
          eq(this.table.status, 'pending'),
        ),
        { limit: 1 },
      )
    )[0];

  all = () =>
    this.transaction
      .select()
      .from(this.table)
      .where(this.scope())
      .orderBy(desc(this.table.invitedAt), desc(this.table.id));

  private async count(condition: SQL | undefined): Promise<number> {
    const rows = await this.transaction
      .select({ n: sql<number>`count(*)::int` })
      .from(this.table)
      .where(this.scope(condition));
    return rows[0]?.n ?? 0;
  }

  countWaiting = (now: string) =>
    this.count(
      and(
        eq(this.table.status, 'pending'),
        gte(this.table.expiresAt, new Date(now)),
      ),
    );

  countCreatedSince = (since: string) =>
    this.count(gte(this.table.invitedAt, new Date(since)));

  /** Inserts, unless a pending invite for the identifier is already there. */
  async addUnlessWaiting(invite: Invite): Promise<boolean> {
    const context = requireTenantContext();
    const rows = await this.transaction
      .insert(this.table)
      .values({
        id: invite.id,
        tenantId: context.tenantId,
        businessId: context.businessId,
        createdBy: context.userId ?? null,
        identifierKind: invite.identifier.kind,
        identifierValue: invite.identifier.value,
        roleId: invite.roleId,
        branchIds: invite.branchIds === null ? null : [...invite.branchIds],
        status: invite.status,
        invitedBy: invite.invitedBy,
        tokenHash: invite.tokenHash,
        invitedAt: new Date(invite.createdAt),
        expiresAt: new Date(invite.expiresAt),
        lastSentAt: dateOrNull(invite.lastSentAt),
        sendCount: invite.sendCount,
        acceptedBy: invite.acceptedBy,
        acceptedAt: dateOrNull(invite.acceptedAt),
      })
      // The partial unique index decides, so two invites to one person at
      // the same moment cannot both be stored.
      .onConflictDoNothing({
        target: [
          this.table.businessId,
          this.table.identifierKind,
          this.table.identifierValue,
        ],
        where: sql`${this.table.status} = 'pending'`,
      })
      .returning({ id: this.table.id });
    return rows.length > 0;
  }

  change = (invite: Invite) =>
    this.update(invite.id, invite.version, {
      status: invite.status,
      invitedBy: invite.invitedBy,
      tokenHash: invite.tokenHash,
      expiresAt: new Date(invite.expiresAt),
      lastSentAt: dateOrNull(invite.lastSentAt),
      sendCount: invite.sendCount,
      acceptedBy: invite.acceptedBy,
      acceptedAt: dateOrNull(invite.acceptedAt),
    });
}

export class PgInviteRepository implements InviteRepository {
  private readonly rows: InviteRows;

  constructor(tables: AccessTables) {
    this.rows = new InviteRows(tables.invites);
  }

  async create(invite: Invite): Promise<void> {
    if (!(await this.rows.addUnlessWaiting(invite))) {
      throw new DomainError(
        IDENTITY_ERRORS.INVITE_EXISTS,
        'An invite to this phone number or email is already waiting.',
        { kind: 'conflict' },
      );
    }
  }

  async findById(inviteId: string): Promise<Invite | null> {
    const row = await this.rows.byId(inviteId);
    return row ? toInvite(row) : null;
  }

  async findPendingFor(identifier: Identifier): Promise<Invite | null> {
    const row = await this.rows.pendingFor(identifier);
    return row ? toInvite(row) : null;
  }

  async list(): Promise<Invite[]> {
    return (await this.rows.all()).map(toInvite);
  }

  countWaiting(now: string): Promise<number> {
    return this.rows.countWaiting(now);
  }

  countCreatedSince(since: string): Promise<number> {
    return this.rows.countCreatedSince(since);
  }

  async update(invite: Invite): Promise<Invite> {
    return toInvite(await orStale(() => this.rows.change(invite)));
  }
}

export class PgInviteTokenDirectory implements InviteTokenDirectory {
  constructor(private readonly tables: AccessTables) {}

  async put(pointer: InvitePointer): Promise<void> {
    const { inviteTokens } = this.tables;
    // Written in the tenant transaction that stores the invite, and only
    // for that business: a pointer can never lead into another one.
    const transaction = requireTenantTransaction();
    const context = requireTenantContext();
    if (
      pointer.tenantId !== context.tenantId ||
      pointer.businessId !== context.businessId
    ) {
      throw new DomainError(
        'DIRECTORY_SCOPE_MISMATCH',
        'An invite pointer can only be written for the business this work is running for.',
        { kind: 'invariant' },
      );
    }
    // A token hash that is already there for another invite is refused by
    // the primary key: one token leads to one invite.
    await transaction
      .insert(inviteTokens)
      .values({
        tokenHash: pointer.tokenHash,
        tenantId: pointer.tenantId,
        businessId: pointer.businessId,
        inviteId: pointer.inviteId,
      })
      .onConflictDoUpdate({
        target: inviteTokens.inviteId,
        set: { tokenHash: pointer.tokenHash, createdAt: sql`now()` },
        // Only ever this business's own pointer.
        setWhere: and(
          eq(inviteTokens.tenantId, context.tenantId),
          eq(inviteTokens.businessId, context.businessId),
        ),
      });
  }

  async removeForInvite(inviteId: string): Promise<void> {
    const { inviteTokens } = this.tables;
    const transaction = requireTenantTransaction();
    const context = requireTenantContext();
    await transaction
      .delete(inviteTokens)
      .where(
        and(
          eq(inviteTokens.inviteId, inviteId),
          eq(inviteTokens.tenantId, context.tenantId),
          eq(inviteTokens.businessId, context.businessId),
        ),
      );
  }

  async find(tokenHash: string): Promise<InvitePointer | null> {
    const { inviteTokens } = this.tables;
    const rows = await requireSystemTransaction()
      .select()
      .from(inviteTokens)
      .where(eq(inviteTokens.tokenHash, tokenHash))
      .limit(1);
    const row = rows[0];
    return row
      ? {
          tokenHash: row.tokenHash,
          tenantId: row.tenantId,
          businessId: row.businessId,
          inviteId: row.inviteId,
        }
      : null;
  }
}

/**
 * The access unit of work on PostgreSQL. `tenant` sets the tenant context
 * and opens a tenant transaction (or joins the one open for the same
 * business); `system` opens a transaction with no tenant.
 */
export const createPgAccessUnitOfWork = (
  database: Database,
): AccessUnitOfWork => ({
  tenant: (scope, action) =>
    runWithTenantContext(
      { tenantId: scope.tenantId, businessId: scope.businessId },
      () => withTenantTransaction(database, action),
    ),
  system: (action) => withSystemTransaction(database, action),
});
