import { createAuditLog } from '@hk/core/audit/application';
import {
  PgAuditStore,
  auditChainsTable,
  auditEventsTable,
  nodeSha256,
  type AuditChainsTable,
  type AuditEventsTable,
} from '@hk/core/audit/infra-pg';
import {
  createFakeEmailSender,
  createFakeSmsSender,
  createFakeWhatsAppSender,
  createMessenger,
} from '@hk/core/comms/application';
import {
  createAccess,
  createAccessAudit,
  createFixedEntitlements,
  createInvites,
  inviteRepositoryConformance,
  inviteTokenDirectoryConformance,
  type AccessAudit,
  type AccessService,
  type AccessUnitOfWork,
  type BusinessScope,
  type InviteStorageSubject,
  type InvitesService,
  createRecordingMemberSessions,
} from '@hk/core/identity/application';
import { IDENTITY_ERRORS, type Identifier } from '@hk/core/identity/domain';
import {
  createDatabase,
  requireSystemTransaction,
  requireTenantTransaction,
  withSystemTransaction,
  type Database,
} from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import {
  FixedClock,
  createUuidV7Generator,
  isDomainError,
} from '@hk/platform/universal';
import { sql } from 'drizzle-orm';
import { accessTables, type AccessTables } from './access-schema';
import { TOKEN_PREFIXES, createNodeTokenCodec } from './node-crypto';
import {
  PgInviteRepository,
  PgInviteTokenDirectory,
  PgMembershipDirectory,
  PgMembershipRepository,
  PgRoleRepository,
  createPgAccessUnitOfWork,
} from './pg-access';
import { PgUserRepository } from './pg-repositories';
import { identityTables, type IdentityTables } from './schema';

// Every name, phone number and id in this file is invented.

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const START = '2026-11-28T09:00:00.000Z';
const TENANT = '018f0000-0000-7000-8000-00000000f001';
const SHOP: BusinessScope = {
  tenantId: TENANT,
  businessId: '018f0000-0000-7000-8000-00000000b001',
};
const DEPOT: BusinessScope = {
  tenantId: TENANT,
  businessId: '018f0000-0000-7000-8000-00000000b002',
};
const LINK = 'https://app.example.test/invite/';
const CY_PHONE = '+237600000500';
const CY: Identifier = { kind: 'phone', value: CY_PHONE };

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describe('invite tokens', () => {
  it('start with their own prefix, and are long and all different', () => {
    const codec = createNodeTokenCodec();
    const made = Array.from({ length: 50 }, () => codec.generate('invite'));
    expect(TOKEN_PREFIXES.invite).toBe('hki_');
    for (const token of made) {
      expect(token).toMatch(/^hki_[A-Za-z0-9_-]{43}$/);
    }
    expect(new Set(made).size).toBe(50);
    expect(codec.hash(made[0] as string)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describeWithPostgres('invites on PostgreSQL', () => {
  let schema: TestSchema<
    IdentityTables &
      AccessTables & {
        auditEvents: AuditEventsTable;
        auditChains: AuditChainsTable;
      }
  >;
  let database: Database;
  let unitOfWork: AccessUnitOfWork;
  let storage: InviteStorageSubject;
  let users: PgUserRepository;

  const table = (name: string) => sql.raw(`${schema.name}.${name}`);

  const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
    try {
      await action();
    } catch (error) {
      if (isDomainError(error)) return error.code;
      const cause = (error as { cause?: { message?: string } }).cause;
      return cause?.message ?? (error as Error).message;
    }
    return 'nothing was thrown';
  };

  /** Runs raw SQL as the app role inside one business, as a service would. */
  const inBusiness = <Row extends Record<string, unknown>>(
    scope: BusinessScope,
    statement: ReturnType<typeof sql>,
  ): Promise<Row[]> =>
    unitOfWork.tenant(scope, async () => {
      const result = await requireTenantTransaction().execute<Row>(statement);
      return result.rows as unknown as Row[];
    });

  /** Reads as the database superuser: past row-level security, for checking. */
  const asAdmin = async <Row extends Record<string, unknown>>(
    query: string,
  ): Promise<Row[]> => (await schema.admin.query(query)).rows as Row[];

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'invites',
      define: (pgSchema) => ({
        ...identityTables(pgSchema),
        ...accessTables(pgSchema),
        auditEvents: auditEventsTable(pgSchema),
        auditChains: auditChainsTable(pgSchema),
      }),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'invites-spec',
      maxConnections: 12,
    });
    unitOfWork = createPgAccessUnitOfWork(database);
    storage = {
      invites: new PgInviteRepository(schema.tables),
      inviteTokens: new PgInviteTokenDirectory(schema.tables),
      unitOfWork,
    };
    users = new PgUserRepository(schema.tables);
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.truncate(
      'roles',
      'memberships',
      'user_businesses',
      'invites',
      'invite_tokens',
      'audit_events',
    );
    await schema.admin.query(`delete from ${schema.name}.users`);
  });

  describe('PgInviteRepository conformance', () => {
    for (const testCase of inviteRepositoryConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  describe('PgInviteTokenDirectory conformance', () => {
    for (const testCase of inviteTokenDirectoryConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  describe('the tables', () => {
    const INVITE_1 = '018f0000-0000-7000-8000-000000008001';
    const INVITE_2 = '018f0000-0000-7000-8000-000000008002';
    const ROLE = '018f0000-0000-7000-8000-000000006001';
    const USER = '018f0000-0000-7000-8000-0000000000a1';

    /** A raw insert with every column valid unless overridden. */
    const insertInvite = (
      scope: BusinessScope,
      id: string,
      overrides: Partial<{
        tenantId: string;
        businessId: string;
        kind: string;
        value: string;
        status: string;
        sendCount: number;
        branches: string | null;
        acceptedBy: string | null;
        acceptedAt: string | null;
      }> = {},
    ) => {
      const row = {
        tenantId: scope.tenantId,
        businessId: scope.businessId,
        kind: 'phone',
        value: CY_PHONE,
        status: 'pending',
        sendCount: 1,
        branches: null,
        acceptedBy: null,
        acceptedAt: null,
        ...overrides,
      };
      return inBusiness(
        scope,
        sql`insert into ${table('invites')}
              (id, tenant_id, business_id, identifier_kind, identifier_value,
               role_id, branch_ids, status, invited_by, token_hash, invited_at,
               expires_at, send_count, accepted_by, accepted_at)
            values (${id}, ${row.tenantId}, ${row.businessId}, ${row.kind},
                    ${row.value}, ${ROLE}, ${row.branches}::uuid[],
                    ${row.status}, ${USER}, ${`hash-${id}`}, ${START},
                    '2026-12-05T09:00:00.000Z', ${row.sendCount},
                    ${row.acceptedBy}, ${row.acceptedAt})`,
      );
    };

    it('show a business only its own invites, whatever the SQL says', async () => {
      await insertInvite(SHOP, INVITE_1);
      // No WHERE clause at all: row-level security is what filters.
      const count = sql`select count(*)::int as n from ${table('invites')}`;
      expect(await inBusiness<{ n: number }>(SHOP, count)).toEqual([{ n: 1 }]);
      expect(await inBusiness<{ n: number }>(DEPOT, count)).toEqual([{ n: 0 }]);
      // Outside any business, nothing at all.
      const outside = await withSystemTransaction(database, async () => {
        const result = await requireSystemTransaction().execute<{
          n: number;
        }>(count);
        return result.rows;
      });
      expect(outside).toEqual([{ n: 0 }]);
      // Another business can neither change nor delete it.
      await inBusiness(
        DEPOT,
        sql`update ${table('invites')} set status = 'cancelled'`,
      );
      await inBusiness(DEPOT, sql`delete from ${table('invites')}`);
      expect(
        await asAdmin(`select status from ${schema.name}.invites`),
      ).toEqual([{ status: 'pending' }]);
    });

    it('refuse an invite written for another business, or moved to one', async () => {
      expect(
        await errorOf(() =>
          insertInvite(SHOP, INVITE_1, { businessId: DEPOT.businessId }),
        ),
      ).toMatch(/row-level security/);
      expect(
        await errorOf(() =>
          insertInvite(SHOP, INVITE_1, {
            tenantId: '018f0000-0000-7000-8000-00000000f002',
          }),
        ),
      ).toMatch(/row-level security/);
      await insertInvite(SHOP, INVITE_1);
      expect(
        await errorOf(() =>
          inBusiness(
            SHOP,
            sql`update ${table('invites')} set business_id = ${DEPOT.businessId}`,
          ),
        ),
      ).toMatch(/row-level security/);
    });

    it('keep one waiting invite per identifier in a business', async () => {
      await insertInvite(SHOP, INVITE_1);
      expect(await errorOf(() => insertInvite(SHOP, INVITE_2))).toMatch(
        /invites_business_pending_uq/,
      );
      // Another business may invite the same number.
      await insertInvite(DEPOT, INVITE_2);
    });

    it.each([
      ['an unknown status', { status: 'expired' }, /invites_status/],
      ['an unknown kind', { kind: 'username' }, /invites_identifier_kind/],
      ['no sends', { sendCount: 0 }, /invites_send_count/],
      ['an empty list of branches', { branches: '{}' }, /invites_branches/],
      [
        'accepted by nobody',
        { status: 'accepted', acceptedAt: START },
        /invites_accepted/,
      ],
      [
        'accepted at no time',
        { status: 'accepted', acceptedBy: USER },
        /invites_accepted/,
      ],
      [
        'pending yet accepted by someone',
        { acceptedBy: USER, acceptedAt: START },
        /invites_accepted/,
      ],
    ])('refuse an invite with %s', async (_what, overrides, constraint) => {
      expect(
        await errorOf(() => insertInvite(SHOP, INVITE_1, overrides)),
      ).toMatch(constraint);
    });

    it('keep nothing about the person in the global table', async () => {
      const columns = await asAdmin<{ column_name: string }>(
        `select column_name from information_schema.columns
          where table_schema = '${schema.name}' and table_name = 'invite_tokens'
          order by column_name`,
      );
      expect(columns.map((column) => column.column_name)).toEqual([
        'business_id',
        'created_at',
        'invite_id',
        'tenant_id',
        'token_hash',
      ]);
    });
  });

  describe('the invite use cases, on the real database', () => {
    let access: AccessService;
    let invites: InvitesService;
    let newId: () => string;
    let clock: FixedClock;
    let sms: ReturnType<typeof createFakeSmsSender>;
    let owner: string;
    let phones: number;

    const account = async (
      name: string,
      identifier: Identifier,
    ): Promise<string> => {
      const id = newId();
      await withSystemTransaction(database, async () => {
        await users.create({
          id,
          name,
          locale: 'en',
          identifiers: [identifier],
          passwordHash: null,
          createdAt: START,
        });
        await users.markIdentifierVerified(id, identifier, START);
      });
      return id;
    };

    const person = (name: string): Promise<string> => {
      phones += 1;
      return account(name, {
        kind: 'phone',
        value: `+2376000000${String(phones).padStart(2, '0')}`,
      });
    };

    const accessStorage = () => ({
      users,
      roles: new PgRoleRepository(schema.tables),
      memberships: new PgMembershipRepository(schema.tables),
      directory: new PgMembershipDirectory(schema.tables),
      unitOfWork,
      entitlements: createFixedEntitlements(['sales', 'pos', 'inventory']),
      clock,
      newId,
    });

    const makeInvites = (audit?: AccessAudit): InvitesService =>
      createInvites({
        ...accessStorage(),
        invites: storage.invites,
        inviteTokens: storage.inviteTokens,
        audit,
        tokenCodec: createNodeTokenCodec(),
        messenger: createMessenger({
          sms,
          whatsapp: createFakeWhatsAppSender(clock),
          email: createFakeEmailSender(clock),
        }),
        businesses: { nameOf: async () => 'Ada Shop' },
        appName: 'HK',
        inviteLink: (token) => `${LINK}${token}`,
      });

    const roleId = async (key: 'cashier' | 'manager'): Promise<string> =>
      (
        await unitOfWork.tenant(SHOP, () =>
          new PgRoleRepository(schema.tables).findByKey(key),
        )
      )?.id as string;

    /** The token in the last SMS. */
    const sentToken = (): string =>
      /invite\/(hki_[A-Za-z0-9_-]+)/.exec(sms.last()?.text ?? '')?.[1] ?? '';

    const inviteCy = async (service: InvitesService = invites) => {
      const result = await service.inviteMember({
        scope: SHOP,
        actorUserId: owner,
        identifier: CY_PHONE,
        roleId: await roleId('cashier'),
      });
      return { ...result, token: sentToken() };
    };

    const memberCount = async (userId: string): Promise<number> =>
      (
        await asAdmin<{ n: number }>(
          `select count(*)::int as n from ${schema.name}.memberships
            where user_id = '${userId}'`,
        )
      )[0]?.n ?? 0;

    beforeEach(async () => {
      newId = createUuidV7Generator();
      clock = new FixedClock(START);
      sms = createFakeSmsSender(clock);
      phones = 0;
      access = createAccess({
        ...accessStorage(),
        memberSessions: createRecordingMemberSessions(),
      });
      invites = makeInvites();
      owner = await person('Ada Owner');
      await access.provisionBusiness({ scope: SHOP, ownerUserId: owner });
    });

    it('invites a person, shows them the invite, and admits them', async () => {
      const { invite, sent, token } = await inviteCy();
      expect(sent).toEqual({
        kind: 'phone',
        destination: '+237•••••500',
        channel: 'sms',
      });
      expect(token).toMatch(/^hki_/);
      expect(await invites.previewInvite({ token })).toMatchObject({
        businessName: 'Ada Shop',
        role: { name: 'Cashier' },
        destination: '+237•••••500',
      });
      const cy = await account('Cy Cashier', CY);
      const membership = await invites.acceptInvite({ token, userId: cy });
      expect(membership.userId).toBe(cy);
      const granted = await access.authorize({
        userId: cy,
        businessId: SHOP.businessId,
      });
      expect(granted.roleKey).toBe('cashier');
      expect(
        await asAdmin(
          `select status, accepted_by from ${schema.name}.invites
            where id = '${invite.id}'`,
        ),
      ).toEqual([{ status: 'accepted', accepted_by: cy }]);
      // Used once: the link is gone.
      expect(await errorOf(() => invites.previewInvite({ token }))).toBe(
        IDENTITY_ERRORS.INVITE_INVALID,
      );
      expect(
        await asAdmin(`select 1 from ${schema.name}.invite_tokens`),
      ).toEqual([]);
    });

    it('stores a hash of the token and never the token', async () => {
      const { token } = await inviteCy();
      const everything = JSON.stringify([
        await asAdmin(`select * from ${schema.name}.invites`),
        await asAdmin(`select * from ${schema.name}.invite_tokens`),
      ]);
      expect(everything).not.toContain(token);
      expect(everything).toContain(createNodeTokenCodec().hash(token));
    });

    it('admits a person once when they accept twice at the same moment', async () => {
      const { token } = await inviteCy();
      const cy = await account('Cy Cashier', CY);
      const results = await Promise.allSettled([
        invites.acceptInvite({ token, userId: cy }),
        invites.acceptInvite({ token, userId: cy }),
        invites.acceptInvite({ token, userId: cy }),
      ]);
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect(
            isDomainError(result.reason) ? result.reason.code : result.reason,
          ).toBe(IDENTITY_ERRORS.INVITE_INVALID);
        }
      }
      expect(await memberCount(cy)).toBe(1);
    });

    it('stores one invite when the same person is invited twice at the same moment', async () => {
      const cashier = await roleId('cashier');
      const results = await Promise.allSettled(
        [1, 2, 3].map(() =>
          invites.inviteMember({
            scope: SHOP,
            actorUserId: owner,
            identifier: CY_PHONE,
            roleId: cashier,
          }),
        ),
      );
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect(
            isDomainError(result.reason) ? result.reason.code : result.reason,
          ).toBe(IDENTITY_ERRORS.INVITE_EXISTS);
        }
      }
      expect(
        await asAdmin(`select count(*)::int as n from ${schema.name}.invites`),
      ).toEqual([{ n: 1 }]);
      expect(
        await asAdmin(
          `select count(*)::int as n from ${schema.name}.invite_tokens`,
        ),
      ).toEqual([{ n: 1 }]);
      // Only the invite that was stored was sent.
      expect(sms.sent).toHaveLength(1);
    });

    it('uses up nothing when admitting fails half-way', async () => {
      const { invite, token } = await inviteCy();
      const cy = await account('Cy Cashier', CY);
      const failing = makeInvites({
        record: async () => {
          throw new Error('the audit log is down');
        },
      });
      expect(
        await errorOf(() => failing.acceptInvite({ token, userId: cy })),
      ).toBe('the audit log is down');
      expect(await memberCount(cy)).toBe(0);
      expect(
        await asAdmin(`select 1 from ${schema.name}.user_businesses
                        where user_id = '${cy}'`),
      ).toEqual([]);
      expect(
        await asAdmin(
          `select status from ${schema.name}.invites where id = '${invite.id}'`,
        ),
      ).toEqual([{ status: 'pending' }]);
      // The same link works once things are back.
      expect((await invites.acceptInvite({ token, userId: cy })).status).toBe(
        'active',
      );
    });

    it('kills the old link when the invite is sent again, and the link when it is cancelled', async () => {
      const first = await inviteCy();
      clock.advance(60_000);
      await invites.resendInvite({
        scope: SHOP,
        actorUserId: owner,
        inviteId: first.invite.id,
      });
      const second = sentToken();
      expect(second).not.toBe(first.token);
      expect(
        await errorOf(() => invites.previewInvite({ token: first.token })),
      ).toBe(IDENTITY_ERRORS.INVITE_INVALID);
      expect((await invites.previewInvite({ token: second })).kind).toBe(
        'phone',
      );
      await invites.cancelInvite({
        scope: SHOP,
        actorUserId: owner,
        inviteId: first.invite.id,
      });
      expect(
        await errorOf(() => invites.previewInvite({ token: second })),
      ).toBe(IDENTITY_ERRORS.INVITE_INVALID);
      expect(
        await asAdmin(`select 1 from ${schema.name}.invite_tokens`),
      ).toEqual([]);
    });

    it('does not let one business’s link admit into another', async () => {
      const dee = await person('Dee Depot');
      await access.provisionBusiness({ scope: DEPOT, ownerUserId: dee });
      const { token } = await inviteCy();
      const cy = await account('Cy Cashier', CY);
      await invites.acceptInvite({ token, userId: cy });
      expect(
        await asAdmin(
          `select business_id from ${schema.name}.memberships
            where user_id = '${cy}'`,
        ),
      ).toEqual([{ business_id: SHOP.businessId }]);
      expect(
        await errorOf(() =>
          access.authorize({ userId: cy, businessId: DEPOT.businessId }),
        ),
      ).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
    });

    it('records the invite and the joining in the business’s audit chain, without the phone number', async () => {
      const log = createAuditLog({
        store: new PgAuditStore(
          schema.tables.auditEvents,
          schema.tables.auditChains,
        ),
        sha256: nodeSha256,
        clock,
        newId,
      });
      const audited = makeInvites(createAccessAudit(log));
      const { invite, token } = await inviteCy(audited);
      const cy = await account('Cy Cashier', CY);
      const membership = await audited.acceptInvite({ token, userId: cy });

      const events = await unitOfWork.tenant(SHOP, () => log.list(SHOP));
      expect(
        events.map((event) => [
          event.entityType,
          event.action,
          event.actor,
          event.entityId,
        ]),
      ).toEqual([
        ['core.invite', 'create', { type: 'user', id: owner }, invite.id],
        ['core.membership', 'create', { type: 'user', id: cy }, membership.id],
        ['core.invite', 'update', { type: 'user', id: cy }, invite.id],
      ]);
      const check = await unitOfWork.tenant(SHOP, () => log.verify(SHOP));
      expect(check.ok).toBe(true);
      const written = JSON.stringify(events);
      expect(written).not.toMatch(/\+237|Cy Cashier/);
      expect(written).not.toContain(token);
    });
  });
});
