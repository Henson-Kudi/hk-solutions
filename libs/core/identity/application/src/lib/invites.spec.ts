import type { SystemRoleKey } from '@hk/contracts/permissions';
import {
  createFakeEmailSender,
  createFakeSmsSender,
  createFakeWhatsAppSender,
  createMessenger,
} from '@hk/core/comms/application';
import {
  SMS_MAX_SEGMENTS,
  smsLength,
  validateMessage,
  type OutgoingMessage,
} from '@hk/core/comms/domain';
import {
  IDENTITY_ERRORS,
  INVITE_RULES,
  type Identifier,
  type Invite,
  type Role,
} from '@hk/core/identity/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { FixedClock, isDomainError } from '@hk/platform/universal';
import { createAccess, type AccessService, type Acting } from './access';
import {
  createInMemoryIdentityStore,
  createTestTokenCodec,
  type InMemoryIdentityStore,
} from './in-memory';
import {
  createFixedEntitlements,
  createInMemoryAccessStore,
  createRecordingAccessAudit,
  createRecordingMemberSessions,
  type InMemoryAccessStore,
} from './in-memory-access';
import {
  inviteRepositoryConformance,
  inviteTokenDirectoryConformance,
} from './invite-conformance';
import {
  INVITE_BUSINESS_NAME_MAX,
  INVITE_WHATSAPP_TEMPLATE,
  businessNameForMessage,
  inviteMessage,
} from './invite-messages';
import {
  INVITE_USE_CASES,
  createInvites,
  type InvitesService,
} from './invites';
import type { AccessAudit, BusinessScope } from './ports';

// Every name, phone number, email and id in this file is invented.

const START = '2026-11-28T09:00:00.000Z';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const TENANT = '018f0000-0000-7000-8000-00000000f001';
const SHOP: BusinessScope = {
  tenantId: TENANT,
  businessId: '018f0000-0000-7000-8000-00000000b001',
};
const DEPOT: BusinessScope = {
  tenantId: TENANT,
  businessId: '018f0000-0000-7000-8000-00000000b002',
};
const BRANCH_1 = '018f0000-0000-7000-8000-00000000bb01';
const BRANCH_2 = '018f0000-0000-7000-8000-00000000bb02';
const LINK = 'https://app.example.test/invite/';

const CY_PHONE = '+237600000500';
const CY: Identifier = { kind: 'phone', value: CY_PHONE };
const CY_EMAIL: Identifier = { kind: 'email', value: 'cy@example.test' };

const failure = async (action: () => Promise<unknown>) => {
  try {
    await action();
  } catch (error) {
    if (isDomainError(error)) return error;
    throw error;
  }
  throw new Error('nothing was thrown');
};

const codeOf = async (action: () => Promise<unknown>): Promise<string> =>
  (await failure(action)).code;

describe('invite storage in memory', () => {
  const subject = () => createInMemoryAccessStore();

  describe('InviteRepository conformance', () => {
    for (const testCase of inviteRepositoryConformance) {
      it(testCase.name, () => testCase.run(subject()));
    }
  });

  describe('InviteTokenDirectory conformance', () => {
    for (const testCase of inviteTokenDirectoryConformance) {
      it(testCase.name, () => testCase.run(subject()));
    }
  });
});

describe('invite messages', () => {
  const base = {
    link: `${LINK}hki_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG`,
    businessName: 'Ada Shop',
    appName: 'HK',
    days: 7,
  };

  it('writes an SMS with the business, the link and how long it lasts', () => {
    expect(
      inviteMessage({
        ...base,
        channel: 'sms',
        identifier: CY,
        locale: 'en',
      }),
    ).toEqual({
      channel: 'sms',
      to: CY_PHONE,
      text: `HK: Ada Shop invites you to join their team. Open ${base.link} to accept. Valid for 7 days.`,
      sensitive: true,
    });
  });

  it('writes it in French for a French speaker, and in English for Arabic for now', () => {
    const french = inviteMessage({
      ...base,
      channel: 'sms',
      identifier: CY,
      locale: 'fr',
    }) as { text: string };
    expect(french.text).toBe(
      `HK : Ada Shop vous invite à rejoindre son équipe. Ouvrez ${base.link} pour accepter. Valable 7 jours.`,
    );
    const arabic = inviteMessage({
      ...base,
      channel: 'sms',
      identifier: CY,
      locale: 'ar',
    }) as { text: string };
    expect(arabic.text).toContain('invites you to join their team');
  });

  it('writes an email to an email address', () => {
    const message = inviteMessage({
      ...base,
      channel: 'email',
      identifier: CY_EMAIL,
      locale: 'en',
    });
    expect(message).toMatchObject({
      channel: 'email',
      to: 'cy@example.test',
      subject: 'Ada Shop invites you to join their team on HK',
      sensitive: true,
    });
    expect((message as { text: string }).text).toContain(`\n${base.link}\n`);
    expect((message as { text: string }).text).toContain('valid for 7 days');
  });

  it('fills the WhatsApp template with the business, the link and the days', () => {
    expect(
      inviteMessage({
        ...base,
        channel: 'whatsapp',
        identifier: CY,
        locale: 'fr',
      }),
    ).toEqual({
      channel: 'whatsapp',
      to: CY_PHONE,
      template: INVITE_WHATSAPP_TEMPLATE,
      language: 'fr',
      parameters: ['Ada Shop', base.link, '7'],
      sensitive: true,
    });
  });

  it('builds nothing for a channel that cannot reach the identifier', () => {
    expect(
      inviteMessage({
        ...base,
        channel: 'sms',
        identifier: CY_EMAIL,
        locale: 'en',
      }),
    ).toBeNull();
    expect(
      inviteMessage({
        ...base,
        channel: 'whatsapp',
        identifier: CY_EMAIL,
        locale: 'en',
      }),
    ).toBeNull();
    expect(
      inviteMessage({
        ...base,
        channel: 'email',
        identifier: CY,
        locale: 'en',
      }),
    ).toBeNull();
  });

  it('says "A business" when the name is not known', () => {
    for (const businessName of [null, '', '   ', '\n\t']) {
      const message = inviteMessage({
        ...base,
        businessName,
        channel: 'sms',
        identifier: CY,
        locale: 'en',
      }) as { text: string };
      expect(message.text).toMatch(/^HK: A business invites you/);
    }
    const french = inviteMessage({
      ...base,
      businessName: null,
      channel: 'sms',
      identifier: CY,
      locale: 'fr',
    }) as { text: string };
    expect(french.text).toMatch(/^HK : Une entreprise vous invite/);
  });

  it('puts a business name on one line and cuts it at forty characters', () => {
    expect(businessNameForMessage('  Ada\n\nShop\t &  Sons ')).toBe(
      'Ada Shop & Sons',
    );
    const long = 'Établissements Généraux du Littoral et du Grand Ouest';
    const cut = businessNameForMessage(long) as string;
    expect(Array.from(cut).length).toBeLessThanOrEqual(
      INVITE_BUSINESS_NAME_MAX,
    );
    expect(long.startsWith(cut)).toBe(true);
    // A cut never leaves a space at the end.
    expect(businessNameForMessage(`${'x'.repeat(39)} yz`)).toBe('x'.repeat(39));
  });

  it('does not let a business name fill in the link', () => {
    const message = inviteMessage({
      ...base,
      businessName: '{link} {app}',
      channel: 'sms',
      identifier: CY,
      locale: 'en',
    }) as { text: string };
    expect(message.text).toBe(
      `HK: {link} {app} invites you to join their team. Open ${base.link} to accept. Valid for 7 days.`,
    );
  });

  it('stays a message the senders accept, even with the longest name in another alphabet', () => {
    for (const locale of ['en', 'fr'] as const) {
      for (const [channel, identifier] of [
        ['sms', CY],
        ['whatsapp', CY],
        ['email', CY_EMAIL],
      ] as const) {
        const message = inviteMessage({
          ...base,
          // Forty characters outside the SMS alphabet: the costliest case.
          businessName: 'شركة'.repeat(10),
          channel,
          identifier,
          locale,
        }) as OutgoingMessage;
        expect(validateMessage(message).ok).toBe(true);
        if (message.channel === 'sms') {
          expect(smsLength(message.text).segments).toBeLessThanOrEqual(
            SMS_MAX_SEGMENTS,
          );
        }
      }
    }
  });

  it('fits an ordinary invite in two SMS', () => {
    const message = inviteMessage({
      ...base,
      channel: 'sms',
      identifier: CY,
      locale: 'fr',
    }) as { text: string };
    expect(smsLength(message.text).segments).toBeLessThanOrEqual(2);
  });
});

describe('invites', () => {
  let people: InMemoryIdentityStore;
  let store: InMemoryAccessStore;
  let entitlements: ReturnType<typeof createFixedEntitlements>;
  let audit: ReturnType<typeof createRecordingAccessAudit>;
  let clock: FixedClock;
  let tokens: ReturnType<typeof createTestTokenCodec>;
  let sms: ReturnType<typeof createFakeSmsSender>;
  let whatsapp: ReturnType<typeof createFakeWhatsAppSender>;
  let email: ReturnType<typeof createFakeEmailSender>;
  let names: Map<string, string>;
  let access: AccessService;
  let invites: InvitesService;
  let newId: () => string;
  let owner: string;
  let phones: number;

  /** An account. Every identifier is verified unless `verified` says otherwise. */
  const account = async (
    name: string,
    identifiers: readonly Identifier[],
    verified: readonly Identifier[] = identifiers,
    locale: 'en' | 'fr' = 'en',
  ): Promise<string> => {
    const created = await people.users.create({
      id: newId(),
      name,
      locale,
      identifiers,
      passwordHash: null,
      createdAt: START,
    });
    for (const identifier of verified) {
      await people.users.markIdentifierVerified(created.id, identifier, START);
    }
    return created.id;
  };

  /** An account with a phone number of its own, verified. */
  const person = (
    name: string,
    locale: 'en' | 'fr' = 'en',
  ): Promise<string> => {
    phones += 1;
    return account(
      name,
      [
        {
          kind: 'phone',
          value: `+2376000000${String(phones).padStart(2, '0')}`,
        },
      ],
      undefined,
      locale,
    );
  };

  const as = (actorUserId: string, scope: BusinessScope = SHOP): Acting => ({
    scope,
    actorUserId,
  });

  const roleByKey = async (
    key: SystemRoleKey,
    scope: BusinessScope = SHOP,
  ): Promise<Role> =>
    (await store.unitOfWork.tenant(scope, () =>
      store.roles.findByKey(key),
    )) as Role;

  const member = async (name: string, key: SystemRoleKey) => {
    const userId = await person(name);
    const membership = await access.addMember({
      ...as(owner),
      userId,
      roleId: (await roleByKey(key)).id,
    });
    return { userId, membershipId: membership.id };
  };

  /** A member holding a custom role with exactly these permissions. */
  const memberWith = async (name: string, permissions: readonly string[]) => {
    const role = await access.createRole({ ...as(owner), name, permissions });
    const userId = await person(name);
    const membership = await access.addMember({
      ...as(owner),
      userId,
      roleId: role.id,
    });
    return { userId, membershipId: membership.id, role };
  };

  const lastToken = (): string => tokens.issued[tokens.issued.length - 1] ?? '';

  /** Invites Cy (or another identifier) as the owner. Returns the result and the token sent. */
  const invite = async (
    identifier: string = CY_PHONE,
    key: SystemRoleKey = 'cashier',
    extra: { branchIds?: readonly string[] | null; by?: string } = {},
  ) => {
    const result = await invites.inviteMember({
      ...as(extra.by ?? owner),
      identifier,
      roleId: (await roleByKey(key)).id,
      branchIds: extra.branchIds,
    });
    return { ...result, token: lastToken() };
  };

  const stored = (inviteId: string, scope: BusinessScope = SHOP) =>
    store.unitOfWork.tenant(scope, () =>
      store.invites.findById(inviteId),
    ) as Promise<Invite>;

  const membershipOf = (userId: string, scope: BusinessScope = SHOP) =>
    store.unitOfWork.tenant(scope, () => store.memberships.findByUser(userId));

  const pointerFor = (token: string) =>
    store.unitOfWork.system(() => store.inviteTokens.find(tokens.hash(token)));

  const inviteEvents = () =>
    audit.events.filter((event) => event.entityType === 'core.invite');

  const build = (auditSink: AccessAudit = audit): InvitesService =>
    createInvites({
      users: people.users,
      roles: store.roles,
      memberships: store.memberships,
      directory: store.directory,
      invites: store.invites,
      inviteTokens: store.inviteTokens,
      unitOfWork: store.unitOfWork,
      entitlements,
      audit: auditSink,
      tokenCodec: tokens,
      messenger: createMessenger({ sms, whatsapp, email }),
      businesses: {
        nameOf: async (scope) => names.get(scope.businessId) ?? null,
      },
      clock,
      newId,
      appName: 'HK',
      inviteLink: (token) => `${LINK}${token}`,
    });

  beforeEach(async () => {
    people = createInMemoryIdentityStore();
    store = createInMemoryAccessStore();
    entitlements = createFixedEntitlements([
      'accounting',
      'sales',
      'inventory',
      'pos',
      'payroll',
    ]);
    audit = createRecordingAccessAudit();
    clock = new FixedClock(START);
    tokens = createTestTokenCodec();
    sms = createFakeSmsSender(clock);
    whatsapp = createFakeWhatsAppSender(clock);
    email = createFakeEmailSender(clock);
    names = new Map([
      [SHOP.businessId, 'Ada Shop'],
      [DEPOT.businessId, 'Dee Depot'],
    ]);
    newId = sequentialIds(7);
    phones = 0;
    access = createAccess({
      users: people.users,
      roles: store.roles,
      memberships: store.memberships,
      directory: store.directory,
      unitOfWork: store.unitOfWork,
      entitlements,
      memberSessions: createRecordingMemberSessions(),
      audit,
      clock,
      newId,
    });
    invites = build();
    owner = await person('Ada Owner');
    await access.provisionBusiness({ scope: SHOP, ownerUserId: owner });
    audit.events.length = 0;
  });

  it('declares that no invite use case runs offline', () => {
    for (const useCase of Object.values(INVITE_USE_CASES)) {
      expect(useCase.offline).toBe(false);
      expect(useCase.name).toMatch(/^core\.identity\.[a-z_]+$/);
    }
    expect(Object.keys(INVITE_USE_CASES)).toHaveLength(6);
  });

  describe('inviting someone', () => {
    it('stores the invite and sends the link by SMS', async () => {
      const cashier = await roleByKey('cashier');
      const {
        invite: summary,
        sent,
        token,
      } = await invite(CY_PHONE, 'cashier', {
        branchIds: [BRANCH_1],
      });
      expect(summary).toEqual({
        id: summary.id,
        identifier: CY,
        roleId: cashier.id,
        branchIds: [BRANCH_1],
        status: 'pending',
        invitedBy: owner,
        createdAt: START,
        expiresAt: '2026-12-05T09:00:00.000Z',
        expired: false,
        sendCount: 1,
        lastSentAt: START,
      });
      expect(sent).toEqual({
        kind: 'phone',
        destination: '+237•••••500',
        channel: 'sms',
      });
      expect(sms.sent).toHaveLength(1);
      expect(sms.last()).toEqual({
        channel: 'sms',
        to: CY_PHONE,
        text: `HK: Ada Shop invites you to join their team. Open ${LINK}${token} to accept. Valid for 7 days.`,
        sensitive: true,
      });
      expect(whatsapp.sent).toHaveLength(0);
    });

    it('keeps only a hash of the token, never the token', async () => {
      const { invite: summary, token } = await invite();
      const raw = await stored(summary.id);
      expect(raw.tokenHash).toBe(tokens.hash(token));
      expect(JSON.stringify(raw)).not.toContain(token);
      expect(JSON.stringify(summary)).not.toContain(token);
      // What the business is given back does not carry the hash either.
      expect(summary).not.toHaveProperty('tokenHash');
    });

    it('reads the phone number as people type it', async () => {
      const { invite: summary } = await invite('+237 600-000-500');
      expect(summary.identifier).toEqual(CY);
    });

    it('sends an email to an email address, in lower case', async () => {
      const { invite: summary, sent, token } = await invite('Cy@Example.Test');
      expect(summary.identifier).toEqual(CY_EMAIL);
      expect(sent).toEqual({
        kind: 'email',
        destination: 'c•••@example.test',
        channel: 'email',
      });
      expect(email.last()?.text).toContain(`${LINK}${token}`);
      expect(sms.sent).toHaveLength(0);
    });

    it('writes in the sender’s language, or the one asked for', async () => {
      const french = await person('Fatou Gérante', 'fr');
      await access.addMember({
        ...as(owner),
        userId: french,
        roleId: (
          await access.createRole({
            ...as(owner),
            name: 'Inviter',
            permissions: ['members:invite', 'members:view'],
          })
        ).id,
      });
      const viewer = await roleByKey('viewer');
      await access.updateRole({
        ...as(owner),
        roleId: viewer.id,
        permissions: [],
      });
      await invites.inviteMember({
        ...as(french),
        identifier: CY_PHONE,
        roleId: viewer.id,
      });
      expect(sms.last()?.text).toMatch(/^HK : Ada Shop vous invite/);
      await invites.inviteMember({
        ...as(french),
        identifier: '+237600000501',
        roleId: viewer.id,
        locale: 'en',
      });
      expect(sms.last()?.text).toMatch(/^HK: Ada Shop invites you/);
    });

    it('falls back to WhatsApp when the SMS cannot be sent', async () => {
      sms.failNext('unavailable');
      const { sent, token } = await invite();
      expect(sent?.channel).toBe('whatsapp');
      expect(whatsapp.last()?.parameters).toEqual([
        'Ada Shop',
        `${LINK}${token}`,
        '7',
      ]);
    });

    it('keeps the invite when no channel takes it, and lets it be sent again at once', async () => {
      sms.failNext('unavailable');
      whatsapp.failNext('timeout');
      const { invite: summary, sent } = await invite();
      expect(sent).toBeNull();
      expect(summary).toMatchObject({
        status: 'pending',
        sendCount: 1,
        lastSentAt: null,
      });
      expect((await stored(summary.id)).lastSentAt).toBeNull();
      // No minute to wait: nobody received anything.
      const again = await invites.resendInvite({
        ...as(owner),
        inviteId: summary.id,
      });
      expect(again.sent?.channel).toBe('sms');
      expect(again.invite.sendCount).toBe(2);
    });

    it('still invites when the business’s name cannot be read', async () => {
      names.delete(SHOP.businessId);
      await invite();
      expect(sms.last()?.text).toMatch(/^HK: A business invites you/);

      const broken = createInvites({
        users: people.users,
        roles: store.roles,
        memberships: store.memberships,
        directory: store.directory,
        invites: store.invites,
        inviteTokens: store.inviteTokens,
        unitOfWork: store.unitOfWork,
        entitlements,
        tokenCodec: tokens,
        messenger: createMessenger({ sms, whatsapp, email }),
        businesses: {
          nameOf: async () => {
            throw new Error('tenancy is down');
          },
        },
        clock,
        newId,
        appName: 'HK',
        inviteLink: (token) => `${LINK}${token}`,
      });
      const result = await broken.inviteMember({
        ...as(owner),
        identifier: '+237600000501',
        roleId: (await roleByKey('cashier')).id,
      });
      expect(result.sent?.channel).toBe('sms');
      expect(sms.last()?.text).toMatch(/^HK: A business invites you/);
    });

    it('records it in the audit trail without the phone number', async () => {
      const cashier = await roleByKey('cashier');
      const { invite: summary, token } = await invite();
      expect(inviteEvents()).toEqual([
        {
          scope: SHOP,
          actorUserId: owner,
          action: 'create',
          entityType: 'core.invite',
          entityId: summary.id,
          details: { kind: 'phone', roleId: cashier.id },
        },
      ]);
      const written = JSON.stringify(audit.events);
      expect(written).not.toContain(CY_PHONE);
      expect(written).not.toContain(token);
      expect(written).not.toContain(tokens.hash(token));
    });

    it('refuses something that is neither a phone number nor an email', async () => {
      for (const identifier of ['', 'cy', '0600000500', 'cy@', '+237']) {
        expect(await codeOf(() => invite(identifier))).toBe(
          IDENTITY_ERRORS.IDENTIFIER_INVALID,
        );
      }
      expect(sms.sent).toHaveLength(0);
    });

    it('refuses an empty list of branches', async () => {
      expect(
        await codeOf(() => invite(CY_PHONE, 'cashier', { branchIds: [] })),
      ).toBe(IDENTITY_ERRORS.BRANCH_SCOPE_INVALID);
    });

    it('cannot be done without the permission, and sends nothing', async () => {
      const cashier = await member('Kofi Cashier', 'cashier');
      // A manager may see the members, and still may not invite.
      const manager = await member('Mina Manager', 'manager');
      const stranger = await person('Sam Stranger');
      expect(await invites.listInvites(as(manager.userId))).toEqual([]);
      for (const by of [cashier.userId, manager.userId, stranger]) {
        expect(await codeOf(() => invite(CY_PHONE, 'viewer', { by }))).toBe(
          IDENTITY_ERRORS.ACCESS_DENIED,
        );
      }
      expect(sms.sent).toHaveLength(0);
      expect(await invites.listInvites(as(owner))).toEqual([]);
      expect(inviteEvents()).toEqual([]);
    });

    it('cannot offer a role greater than the sender’s own', async () => {
      const inviter = await memberWith('Ivy Inviter', [
        'members:invite',
        'members:view',
        'stock:view',
      ]);
      expect(
        await codeOf(() => invite(CY_PHONE, 'manager', { by: inviter.userId })),
      ).toBe(IDENTITY_ERRORS.PERMISSION_EXCEEDS_OWN);
      // A role within their own access is fine.
      const small = await access.createRole({
        ...as(owner),
        name: 'Stock looker',
        permissions: ['stock:view'],
      });
      const result = await invites.inviteMember({
        ...as(inviter.userId),
        identifier: CY_PHONE,
        roleId: small.id,
      });
      expect(result.invite.invitedBy).toBe(inviter.userId);
    });

    it('never offers the owner role, or a role that does not exist', async () => {
      expect(await codeOf(() => invite(CY_PHONE, 'owner'))).toBe(
        IDENTITY_ERRORS.OWNER_PROTECTED,
      );
      expect(
        await codeOf(() =>
          invites.inviteMember({
            ...as(owner),
            identifier: CY_PHONE,
            roleId: newId(),
          }),
        ),
      ).toBe(IDENTITY_ERRORS.ROLE_NOT_FOUND);
      expect(sms.sent).toHaveLength(0);
    });

    it('refuses someone who is already a member, suspended ones too', async () => {
      const cy = await account('Cy Cashier', [CY]);
      const membership = await access.addMember({
        ...as(owner),
        userId: cy,
        roleId: (await roleByKey('cashier')).id,
      });
      expect(await codeOf(() => invite())).toBe(IDENTITY_ERRORS.MEMBER_EXISTS);
      await access.suspendMember({
        ...as(owner),
        membershipId: membership.id,
      });
      expect(await codeOf(() => invite())).toBe(IDENTITY_ERRORS.MEMBER_EXISTS);
      expect(sms.sent).toHaveLength(0);
    });

    it('can invite back someone who was removed', async () => {
      const cy = await account('Cy Cashier', [CY]);
      const membership = await access.addMember({
        ...as(owner),
        userId: cy,
        roleId: (await roleByKey('cashier')).id,
      });
      await access.removeMember({ ...as(owner), membershipId: membership.id });
      const { sent } = await invite();
      expect(sent?.channel).toBe('sms');
    });

    it('keeps one waiting invite per phone number, and tells the sender to send it again', async () => {
      await invite();
      expect(await codeOf(() => invite(CY_PHONE, 'viewer'))).toBe(
        IDENTITY_ERRORS.INVITE_EXISTS,
      );
      expect(sms.sent).toHaveLength(1);
      // The same person can be invited to another business.
      const dee = await person('Dee Depot');
      await access.provisionBusiness({ scope: DEPOT, ownerUserId: dee });
      const other = await invites.inviteMember({
        ...as(dee, DEPOT),
        identifier: CY_PHONE,
        roleId: (await roleByKey('cashier', DEPOT)).id,
      });
      expect(other.sent?.channel).toBe('sms');
      expect(sms.last()?.text).toMatch(/^HK: Dee Depot invites you/);
    });

    it('replaces a waiting invite that has expired', async () => {
      const first = await invite();
      clock.advance(7 * DAY + 1);
      const second = await invite(CY_PHONE, 'viewer');
      expect(second.invite.id).not.toBe(first.invite.id);
      expect((await stored(first.invite.id)).status).toBe('cancelled');
      expect(
        await codeOf(() => invites.previewInvite({ token: first.token })),
      ).toBe(IDENTITY_ERRORS.INVITE_INVALID);
      expect(
        (await invites.listInvites(as(owner))).map((item) => item.id),
      ).toEqual([second.invite.id]);
      expect(
        inviteEvents().map((event) => [event.action, event.details['change']]),
      ).toEqual([
        ['create', undefined],
        ['delete', 'replace_expired'],
        ['create', undefined],
      ]);
    });

    const phoneNumber = (n: number): string => `+23760000${String(1000 + n)}`;

    it('stops at fifty waiting invites, and frees a place when one is cancelled', async () => {
      // Spread over three days, so the daily limit is not what stops it.
      const ids: string[] = [];
      for (let n = 0; n < INVITE_RULES.maxPendingPerBusiness; n += 1) {
        if (n === 20 || n === 40) clock.advance(DAY + MINUTE);
        ids.push((await invite(phoneNumber(n))).invite.id);
      }
      const refusedBy = await failure(() => invite(phoneNumber(99)));
      expect(refusedBy.code).toBe(IDENTITY_ERRORS.INVITE_LIMIT);
      expect(refusedBy.details).toEqual({ max: 50 });
      await invites.cancelInvite({ ...as(owner), inviteId: ids[0] as string });
      expect((await invite(phoneNumber(99))).sent?.channel).toBe('sms');
    });

    it('stops at fifty new invites in a day, cancelled ones included', async () => {
      for (let n = 0; n < INVITE_RULES.maxCreatedPerDay; n += 1) {
        const made = await invite(phoneNumber(n));
        // Cancelled at once: none is left waiting, and it still counts.
        await invites.cancelInvite({ ...as(owner), inviteId: made.invite.id });
      }
      const refusedBy = await failure(() => invite(phoneNumber(99)));
      expect(refusedBy.code).toBe(IDENTITY_ERRORS.INVITE_LIMIT);
      expect(refusedBy.details).toEqual({ maxPerDay: 50 });
      expect(sms.sent).toHaveLength(50);
      // A day after the first one, there is room again.
      clock.advance(DAY + 1);
      expect((await invite(phoneNumber(99))).sent?.channel).toBe('sms');
    });
  });

  describe('sending an invite again', () => {
    it('sends a new link, kills the old one and starts the seven days again', async () => {
      const first = await invite();
      clock.advance(3 * DAY);
      const again = await invites.resendInvite({
        ...as(owner),
        inviteId: first.invite.id,
      });
      const token = lastToken();
      expect(token).not.toBe(first.token);
      expect(again.invite).toMatchObject({
        id: first.invite.id,
        sendCount: 2,
        lastSentAt: '2026-12-01T09:00:00.000Z',
        expiresAt: '2026-12-08T09:00:00.000Z',
        createdAt: START,
      });
      expect(sms.last()?.text).toContain(`${LINK}${token} `);
      expect(
        await codeOf(() => invites.previewInvite({ token: first.token })),
      ).toBe(IDENTITY_ERRORS.INVITE_INVALID);
      expect((await invites.previewInvite({ token })).destination).toBe(
        '+237•••••500',
      );
      expect(inviteEvents()[1]).toMatchObject({
        action: 'update',
        entityId: first.invite.id,
        details: { change: 'resend', sendCount: 2 },
      });
    });

    it('makes the sender wait a minute between sends', async () => {
      const { invite: summary } = await invite();
      clock.advance(59_000);
      const tooSoon = await failure(() =>
        invites.resendInvite({ ...as(owner), inviteId: summary.id }),
      );
      expect(tooSoon.code).toBe(IDENTITY_ERRORS.INVITE_RESEND_TOO_SOON);
      expect(tooSoon.details).toEqual({ retryAfterSeconds: 1 });
      expect(sms.sent).toHaveLength(1);
      clock.advance(1000);
      await invites.resendInvite({ ...as(owner), inviteId: summary.id });
      expect(sms.sent).toHaveLength(2);
    });

    it('stops after five sends', async () => {
      const { invite: summary } = await invite();
      for (let n = 0; n < 4; n += 1) {
        clock.advance(MINUTE);
        await invites.resendInvite({ ...as(owner), inviteId: summary.id });
      }
      clock.advance(MINUTE);
      const stopped = await failure(() =>
        invites.resendInvite({ ...as(owner), inviteId: summary.id }),
      );
      expect(stopped.code).toBe(IDENTITY_ERRORS.INVITE_RESEND_LIMIT);
      expect(stopped.details).toEqual({ max: 5 });
      expect(sms.sent).toHaveLength(5);
    });

    it('brings an expired invite back to life', async () => {
      const first = await invite();
      clock.advance(30 * DAY);
      expect((await invites.listInvites(as(owner)))[0]?.expired).toBe(true);
      const again = await invites.resendInvite({
        ...as(owner),
        inviteId: first.invite.id,
      });
      expect(again.invite.expired).toBe(false);
      expect((await invites.previewInvite({ token: lastToken() })).kind).toBe(
        'phone',
      );
    });

    it('makes whoever sends it again answer for it, if they could give the role', async () => {
      const first = await invite(CY_PHONE, 'manager');
      const inviter = await memberWith('Ivy Inviter', [
        'members:invite',
        'stock:view',
      ]);
      clock.advance(MINUTE);
      expect(
        await codeOf(() =>
          invites.resendInvite({
            ...as(inviter.userId),
            inviteId: first.invite.id,
          }),
        ),
      ).toBe(IDENTITY_ERRORS.PERMISSION_EXCEEDS_OWN);
      expect((await stored(first.invite.id)).invitedBy).toBe(owner);

      const small = await invite('+237600000501', 'viewer');
      await access.updateRole({
        ...as(owner),
        roleId: (await roleByKey('viewer')).id,
        permissions: ['stock:view'],
      });
      clock.advance(MINUTE);
      const again = await invites.resendInvite({
        ...as(inviter.userId),
        inviteId: small.invite.id,
      });
      expect(again.invite.invitedBy).toBe(inviter.userId);
    });

    it('refuses an invite that is unknown, another business’s, cancelled or used', async () => {
      const first = await invite();
      const dee = await person('Dee Depot');
      await access.provisionBusiness({ scope: DEPOT, ownerUserId: dee });
      clock.advance(MINUTE);
      expect(
        await codeOf(() =>
          invites.resendInvite({ ...as(owner), inviteId: newId() }),
        ),
      ).toBe(IDENTITY_ERRORS.INVITE_NOT_FOUND);
      expect(
        await codeOf(() =>
          invites.resendInvite({
            ...as(dee, DEPOT),
            inviteId: first.invite.id,
          }),
        ),
      ).toBe(IDENTITY_ERRORS.INVITE_NOT_FOUND);
      await invites.cancelInvite({ ...as(owner), inviteId: first.invite.id });
      expect(
        await codeOf(() =>
          invites.resendInvite({ ...as(owner), inviteId: first.invite.id }),
        ),
      ).toBe(IDENTITY_ERRORS.INVITE_INVALID);
      expect(sms.sent).toHaveLength(1);
    });

    it('cannot be done without the permission', async () => {
      const { invite: summary } = await invite();
      const cashier = await member('Kofi Cashier', 'cashier');
      const manager = await member('Mina Manager', 'manager');
      clock.advance(MINUTE);
      for (const userId of [cashier.userId, manager.userId]) {
        expect(
          await codeOf(() =>
            invites.resendInvite({ ...as(userId), inviteId: summary.id }),
          ),
        ).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
      }
      expect(sms.sent).toHaveLength(1);
    });
  });

  describe('cancelling an invite', () => {
    it('kills the link, and can be done twice', async () => {
      const first = await invite();
      expect((await pointerFor(first.token))?.inviteId).toBe(first.invite.id);
      await invites.cancelInvite({ ...as(owner), inviteId: first.invite.id });
      await invites.cancelInvite({ ...as(owner), inviteId: first.invite.id });
      expect((await stored(first.invite.id)).status).toBe('cancelled');
      // The pointer is gone too, not only the status changed.
      expect(await pointerFor(first.token)).toBeNull();
      const cy = await account('Cy Cashier', [CY]);
      expect(
        await codeOf(() =>
          invites.acceptInvite({ token: first.token, userId: cy }),
        ),
      ).toBe(IDENTITY_ERRORS.INVITE_INVALID);
      expect(await membershipOf(cy)).toBeNull();
      expect(
        inviteEvents().map((event) => [event.action, event.details['change']]),
      ).toEqual([
        ['create', undefined],
        ['delete', 'cancel'],
      ]);
      // The person can now be invited afresh.
      expect((await invite()).sent?.channel).toBe('sms');
    });

    it('refuses an invite that is unknown, or already used', async () => {
      const first = await invite();
      const cy = await account('Cy Cashier', [CY]);
      await invites.acceptInvite({ token: first.token, userId: cy });
      expect(
        await codeOf(() =>
          invites.cancelInvite({ ...as(owner), inviteId: first.invite.id }),
        ),
      ).toBe(IDENTITY_ERRORS.INVITE_INVALID);
      expect(
        await codeOf(() =>
          invites.cancelInvite({ ...as(owner), inviteId: newId() }),
        ),
      ).toBe(IDENTITY_ERRORS.INVITE_NOT_FOUND);
      expect((await membershipOf(cy))?.status).toBe('active');
    });

    it('cannot be done without the permission', async () => {
      const first = await invite();
      const cashier = await member('Kofi Cashier', 'cashier');
      const manager = await member('Mina Manager', 'manager');
      for (const userId of [cashier.userId, manager.userId]) {
        expect(
          await codeOf(() =>
            invites.cancelInvite({ ...as(userId), inviteId: first.invite.id }),
          ),
        ).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
      }
      expect((await stored(first.invite.id)).status).toBe('pending');
    });
  });

  describe('listing invites', () => {
    it('shows the waiting ones, newest first, to those who may see members', async () => {
      const first = await invite();
      clock.advance(MINUTE);
      const second = await invite('cy@example.test', 'viewer');
      clock.advance(MINUTE);
      const third = await invite('+237600000501');
      await invites.cancelInvite({ ...as(owner), inviteId: third.invite.id });
      const manager = await member('Mina Manager', 'manager');

      const listed = await invites.listInvites(as(manager.userId));
      expect(listed.map((item) => item.id)).toEqual([
        second.invite.id,
        first.invite.id,
      ]);
      expect(listed[0]).toEqual(second.invite);
      expect(JSON.stringify(listed)).not.toContain(tokens.hash(first.token));
    });

    it('is refused to someone who may not see members', async () => {
      const cashier = await member('Kofi Cashier', 'cashier');
      const stranger = await person('Sam Stranger');
      for (const userId of [cashier.userId, stranger]) {
        expect(await codeOf(() => invites.listInvites(as(userId)))).toBe(
          IDENTITY_ERRORS.ACCESS_DENIED,
        );
      }
    });

    it('never shows another business’s invites', async () => {
      await invite();
      const dee = await person('Dee Depot');
      await access.provisionBusiness({ scope: DEPOT, ownerUserId: dee });
      expect(await invites.listInvites(as(dee, DEPOT))).toEqual([]);
    });
  });

  describe('looking at an invite link', () => {
    it('shows who invites, as what, and a masked destination, without an account', async () => {
      const { token } = await invite();
      expect(await invites.previewInvite({ token })).toEqual({
        businessName: 'Ada Shop',
        role: { id: (await roleByKey('cashier')).id, name: 'Cashier' },
        kind: 'phone',
        destination: '+237•••••500',
        expiresAt: '2026-12-05T09:00:00.000Z',
      });
    });

    it('gives one answer for a link that leads nowhere', async () => {
      const first = await invite();
      for (const token of ['', 'nonsense', `${first.token}x`]) {
        expect(await codeOf(() => invites.previewInvite({ token }))).toBe(
          IDENTITY_ERRORS.INVITE_INVALID,
        );
      }
    });

    it('says so when the invite has expired', async () => {
      const { token } = await invite();
      clock.advance(7 * DAY);
      expect((await invites.previewInvite({ token })).kind).toBe('phone');
      clock.advance(1);
      expect(await codeOf(() => invites.previewInvite({ token }))).toBe(
        IDENTITY_ERRORS.INVITE_EXPIRED,
      );
    });

    it('shows nothing once the role is gone', async () => {
      const role = await access.createRole({
        ...as(owner),
        name: 'Helper',
        permissions: ['stock:view'],
      });
      await invites.inviteMember({
        ...as(owner),
        identifier: CY_PHONE,
        roleId: role.id,
      });
      await access.deleteRole({ ...as(owner), roleId: role.id });
      expect(
        await codeOf(() => invites.previewInvite({ token: lastToken() })),
      ).toBe(IDENTITY_ERRORS.INVITE_INVALID);
    });
  });

  describe('accepting an invite', () => {
    it('makes the person a member with the role and branches offered', async () => {
      const first = await invite(CY_PHONE, 'cashier', {
        branchIds: [BRANCH_1],
      });
      const cy = await account('Cy Cashier', [CY]);
      clock.advance(2 * DAY);
      const membership = await invites.acceptInvite({
        token: first.token,
        userId: cy,
      });
      expect(membership).toEqual({
        id: membership.id,
        userId: cy,
        roleId: (await roleByKey('cashier')).id,
        branchIds: [BRANCH_1],
        status: 'active',
        joinedAt: '2026-11-30T09:00:00.000Z',
        version: 1,
      });
      const granted = await access.authorize({
        userId: cy,
        businessId: SHOP.businessId,
        branchId: BRANCH_1,
      });
      expect(granted.roleKey).toBe('cashier');
      expect(await access.listBusinesses({ userId: cy })).toEqual([SHOP]);
      expect(await stored(first.invite.id)).toMatchObject({
        status: 'accepted',
        acceptedBy: cy,
        acceptedAt: '2026-11-30T09:00:00.000Z',
      });
    });

    it('works once', async () => {
      const first = await invite();
      const cy = await account('Cy Cashier', [CY]);
      await invites.acceptInvite({ token: first.token, userId: cy });
      expect(await pointerFor(first.token)).toBeNull();
      expect(
        await codeOf(() =>
          invites.acceptInvite({ token: first.token, userId: cy }),
        ),
      ).toBe(IDENTITY_ERRORS.INVITE_INVALID);
      expect(
        await codeOf(() => invites.previewInvite({ token: first.token })),
      ).toBe(IDENTITY_ERRORS.INVITE_INVALID);
      expect(await invites.listInvites(as(owner))).toEqual([]);
    });

    it('records who joined, and through which invite', async () => {
      const first = await invite();
      const cy = await account('Cy Cashier', [CY]);
      audit.events.length = 0;
      const membership = await invites.acceptInvite({
        token: first.token,
        userId: cy,
      });
      expect(audit.events).toEqual([
        {
          scope: SHOP,
          actorUserId: cy,
          action: 'create',
          entityType: 'core.membership',
          entityId: membership.id,
          details: {
            userId: cy,
            roleId: membership.roleId,
            inviteId: first.invite.id,
          },
        },
        {
          scope: SHOP,
          actorUserId: cy,
          action: 'update',
          entityType: 'core.invite',
          entityId: first.invite.id,
          details: { change: 'accept', userId: cy },
        },
      ]);
    });

    it('is refused to an account that does not hold the invited phone number', async () => {
      const first = await invite();
      const other = await person('Olu Other');
      const refusedBy = await failure(() =>
        invites.acceptInvite({ token: first.token, userId: other }),
      );
      expect(refusedBy.code).toBe(IDENTITY_ERRORS.INVITE_NOT_FOR_YOU);
      expect(refusedBy.details).toEqual({ kind: 'phone' });
      // The error says which kind, never the number.
      expect(refusedBy.message).not.toContain('500');
      expect(await membershipOf(other)).toBeNull();
      // The invite is still there for the right person.
      const cy = await account('Cy Cashier', [CY]);
      expect(
        (await invites.acceptInvite({ token: first.token, userId: cy })).userId,
      ).toBe(cy);
    });

    it('needs the invited email to be verified, not just typed in', async () => {
      const first = await invite('cy@example.test');
      // Cy signed up with a phone number and this email, and has verified
      // only the phone number.
      const cy = await account('Cy Cashier', [CY, CY_EMAIL], [CY]);
      expect(
        await codeOf(() =>
          invites.acceptInvite({ token: first.token, userId: cy }),
        ),
      ).toBe(IDENTITY_ERRORS.INVITE_NOT_FOR_YOU);
      await people.users.markIdentifierVerified(cy, CY_EMAIL, START);
      expect(
        (await invites.acceptInvite({ token: first.token, userId: cy })).status,
      ).toBe('active');
    });

    it('is refused once expired, and works again after it is sent again', async () => {
      const first = await invite();
      const cy = await account('Cy Cashier', [CY]);
      clock.advance(7 * DAY + 1);
      expect(
        await codeOf(() =>
          invites.acceptInvite({ token: first.token, userId: cy }),
        ),
      ).toBe(IDENTITY_ERRORS.INVITE_EXPIRED);
      expect(await membershipOf(cy)).toBeNull();
      await invites.resendInvite({ ...as(owner), inviteId: first.invite.id });
      expect(
        (await invites.acceptInvite({ token: lastToken(), userId: cy })).status,
      ).toBe('active');
    });

    it('gives one answer for a token that leads nowhere', async () => {
      const cy = await account('Cy Cashier', [CY]);
      for (const token of ['', 'nonsense']) {
        expect(
          await codeOf(() => invites.acceptInvite({ token, userId: cy })),
        ).toBe(IDENTITY_ERRORS.INVITE_INVALID);
      }
    });

    it('is refused to an account that may not sign in', async () => {
      const first = await invite();
      const unverified = await account('Cy Cashier', [CY], []);
      for (const userId of [unverified, newId()]) {
        expect(
          await codeOf(() =>
            invites.acceptInvite({ token: first.token, userId }),
          ),
        ).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
      }
    });

    it('lets the invite decide, not the pointer that led to it', async () => {
      const first = await invite();
      const cy = await account('Cy Cashier', [CY]);
      // A pointer that leads a different token to Cy's invite.
      await store.unitOfWork.tenant(SHOP, () =>
        store.inviteTokens.put({
          tokenHash: tokens.hash('a-token-nobody-was-sent'),
          tenantId: SHOP.tenantId,
          businessId: SHOP.businessId,
          inviteId: first.invite.id,
        }),
      );
      expect(
        await codeOf(() =>
          invites.acceptInvite({
            token: 'a-token-nobody-was-sent',
            userId: cy,
          }),
        ),
      ).toBe(IDENTITY_ERRORS.INVITE_INVALID);
      expect(await membershipOf(cy)).toBeNull();
    });

    describe('offers only the branches its sender has (ADR 0097)', () => {
      let sender: { userId: string; membershipId: string; role: Role };
      const limitTo = (branchIds: readonly string[] | null) =>
        access.setMemberBranches({
          ...as(owner),
          membershipId: sender.membershipId,
          branchIds,
        });
      const send = (branchIds: readonly string[] | null) =>
        invites.inviteMember({
          ...as(sender.userId),
          identifier: CY_PHONE,
          roleId: sender.role.id,
          branchIds,
        });

      beforeEach(async () => {
        sender = await memberWith('Bo Branch', ['members:invite']);
      });

      it('when it is made', async () => {
        await limitTo([BRANCH_1]);
        for (const branchIds of [null, [BRANCH_2], [BRANCH_1, BRANCH_2]]) {
          expect(await codeOf(() => send(branchIds))).toBe(
            IDENTITY_ERRORS.BRANCHES_EXCEED_OWN,
          );
        }
        expect((await send([BRANCH_1])).invite.branchIds).toEqual([BRANCH_1]);
      });

      it('when it is sent again', async () => {
        const made = await invite(CY_PHONE, 'viewer');
        await limitTo([BRANCH_1]);
        await access.updateRole({
          ...as(owner),
          roleId: sender.role.id,
          permissions: [
            'members:invite',
            ...(await roleByKey('viewer')).permissions,
          ],
        });
        clock.advance(DAY);
        expect(
          await codeOf(() =>
            invites.resendInvite({
              ...as(sender.userId),
              inviteId: made.invite.id,
            }),
          ),
        ).toBe(IDENTITY_ERRORS.BRANCHES_EXCEED_OWN);
      });

      it('when it is accepted: the sender may have lost some since', async () => {
        await send(null);
        const token = lastToken();
        await limitTo([BRANCH_1]);
        const cy = await account('Cy Cashier', [CY]);
        expect(
          await codeOf(() => invites.acceptInvite({ token, userId: cy })),
        ).toBe(IDENTITY_ERRORS.INVITE_INVALID);
        expect(await membershipOf(cy)).toBeNull();
      });
    });

    describe('is only as good as the member who sent it', () => {
      let inviter: { userId: string; membershipId: string; role: Role };
      let small: Role;
      let token: string;
      let inviteId: string;
      let cy: string;

      beforeEach(async () => {
        inviter = await memberWith('Ivy Inviter', [
          'members:invite',
          'members:view',
          'stock:view',
        ]);
        small = await access.createRole({
          ...as(owner),
          name: 'Stock looker',
          permissions: ['stock:view'],
        });
        const result = await invites.inviteMember({
          ...as(inviter.userId),
          identifier: CY_PHONE,
          roleId: small.id,
        });
        inviteId = result.invite.id;
        token = lastToken();
        cy = await account('Cy Cashier', [CY]);
      });

      const accept = () => invites.acceptInvite({ token, userId: cy });

      const expectDeadThenRevived = async () => {
        expect(await codeOf(accept)).toBe(IDENTITY_ERRORS.INVITE_INVALID);
        expect(await membershipOf(cy)).toBeNull();
        // Nothing was used up: the invite is still waiting, and the owner
        // can take it over by sending it again.
        expect((await stored(inviteId)).status).toBe('pending');
        clock.advance(MINUTE);
        await invites.resendInvite({ ...as(owner), inviteId });
        token = lastToken();
        expect((await accept()).status).toBe('active');
      };

      it('works while the sender is in good standing', async () => {
        expect((await accept()).roleId).toBe(small.id);
      });

      it('dies when the sender is suspended', async () => {
        await access.suspendMember({
          ...as(owner),
          membershipId: inviter.membershipId,
        });
        await expectDeadThenRevived();
      });

      it('dies when the sender is removed', async () => {
        await access.removeMember({
          ...as(owner),
          membershipId: inviter.membershipId,
        });
        await expectDeadThenRevived();
      });

      it('dies when the sender may no longer invite', async () => {
        await access.updateRole({
          ...as(owner),
          roleId: inviter.role.id,
          permissions: ['members:view', 'stock:view'],
        });
        await expectDeadThenRevived();
      });

      it('dies when the role has grown beyond what the sender holds', async () => {
        await access.updateRole({
          ...as(owner),
          roleId: small.id,
          permissions: ['stock:view', 'stock:adjust'],
        });
        await expectDeadThenRevived();
      });

      it('dies when the role is deleted', async () => {
        await access.deleteRole({ ...as(owner), roleId: small.id });
        expect(await codeOf(accept)).toBe(IDENTITY_ERRORS.INVITE_INVALID);
        expect(await membershipOf(cy)).toBeNull();
      });
    });

    it('does not reinstate a suspended member', async () => {
      const first = await invite();
      const cy = await account('Cy Cashier', [CY]);
      const membership = await access.addMember({
        ...as(owner),
        userId: cy,
        roleId: (await roleByKey('viewer')).id,
      });
      await access.suspendMember({
        ...as(owner),
        membershipId: membership.id,
      });
      expect(
        await codeOf(() =>
          invites.acceptInvite({ token: first.token, userId: cy }),
        ),
      ).toBe(IDENTITY_ERRORS.MEMBER_EXISTS);
      expect((await membershipOf(cy))?.status).toBe('suspended');
      expect(
        await codeOf(() =>
          access.authorize({ userId: cy, businessId: SHOP.businessId }),
        ),
      ).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
    });

    it('gives a removed member their old membership back', async () => {
      const cy = await account('Cy Cashier', [CY]);
      const before = await access.addMember({
        ...as(owner),
        userId: cy,
        roleId: (await roleByKey('viewer')).id,
      });
      await access.removeMember({ ...as(owner), membershipId: before.id });
      const first = await invite(CY_PHONE, 'cashier');
      const after = await invites.acceptInvite({
        token: first.token,
        userId: cy,
      });
      expect(after.id).toBe(before.id);
      expect(after).toMatchObject({
        status: 'active',
        roleId: (await roleByKey('cashier')).id,
      });
    });

    it('admits into the business that invited, and no other', async () => {
      const dee = await person('Dee Depot');
      await access.provisionBusiness({ scope: DEPOT, ownerUserId: dee });
      const first = await invite();
      const cy = await account('Cy Cashier', [CY]);
      await invites.acceptInvite({ token: first.token, userId: cy });
      expect(await membershipOf(cy, DEPOT)).toBeNull();
      expect(
        await codeOf(() =>
          access.authorize({ userId: cy, businessId: DEPOT.businessId }),
        ),
      ).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
    });

    it('uses up nothing when the membership cannot be recorded', async () => {
      const first = await invite();
      const cy = await account('Cy Cashier', [CY]);
      const failing = build({
        record: async () => {
          throw new Error('the audit log is down');
        },
      });
      await expect(
        failing.acceptInvite({ token: first.token, userId: cy }),
      ).rejects.toThrow('the audit log is down');
      expect(await membershipOf(cy)).toBeNull();
      expect(await access.listBusinesses({ userId: cy })).toEqual([]);
      expect((await stored(first.invite.id)).status).toBe('pending');
      // The same link still works once things are back.
      expect(
        (await invites.acceptInvite({ token: first.token, userId: cy })).status,
      ).toBe('active');
    });
  });
});
