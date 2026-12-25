import type { StaffMember, StaffRole } from '@hk/core/staff/domain';
import { expectEqual, type ConformanceCase } from '@hk/platform/test-kit';
import type {
  StaffInviteRepository,
  StaffRepository,
  StaffRoleRepository,
  StaffSecretRepository,
  StaffSession,
  StaffSessionRepository,
  StoredStaffInvite,
} from './ports';

/**
 * What every storage of HK's staff must do (ADR 0120). Each adapter's test
 * file runs these against itself; every case starts with empty storage.
 * Every id, email, name and hash here is invented.
 */
export interface StaffStoreSubject {
  staff: StaffRepository;
  roles: StaffRoleRepository;
  invites: StaffInviteRepository;
  secrets: StaffSecretRepository;
  sessions: StaffSessionRepository;
  within: <T>(action: () => Promise<T>) => Promise<T>;
}

type StaffCase = ConformanceCase<StaffStoreSubject>;

const T0 = '2026-12-24T10:00:00.000Z';
const id = (n: number): string =>
  `019400a0-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const roleOf = (n: number, overrides: Partial<StaffRole> = {}): StaffRole => ({
  id: id(0x100 + n),
  key: null,
  name: `Role ${n}`,
  permissions: ['platform:staff.view'],
  createdAt: T0,
  ...overrides,
});

const memberOf = (
  n: number,
  roleId: string,
  overrides: Partial<StaffMember> = {},
): StaffMember => ({
  id: id(0x200 + n),
  email: `staff${n}@example.test`,
  name: `Staff ${n}`,
  roleId,
  status: 'active',
  passwordHash: `hash-${n}`,
  createdAt: T0,
  invitedBy: null,
  ...overrides,
});

const inviteOf = (
  n: number,
  roleId: string,
  overrides: Partial<StoredStaffInvite> = {},
): StoredStaffInvite => ({
  id: id(0x300 + n),
  email: `invited${n}@example.test`,
  name: `Invited ${n}`,
  roleId,
  tokenHash: `invite-hash-${n}`,
  invitedBy: null,
  createdAt: `2026-12-24T10:0${n}:00.000Z`,
  expiresAt: '2026-12-27T10:00:00.000Z',
  acceptedAt: null,
  revokedAt: null,
  setupSecret: null,
  ...overrides,
});

const sessionOf = (
  n: number,
  staffId: string,
  overrides: Partial<StaffSession> = {},
): StaffSession => ({
  id: id(0x400 + n),
  staffId,
  startedAt: T0,
  endsAt: '2026-12-24T22:00:00.000Z',
  secondStep: 'authenticator',
  accessHash: `access-hash-${n}`,
  accessExpiresAt: '2026-12-24T10:10:00.000Z',
  refreshHash: `refresh-hash-${n}`,
  previousRefreshHash: null,
  rotatedAt: null,
  endedAt: null,
  endReason: null,
  ...overrides,
});

export const staffConformance: readonly StaffCase[] = [
  {
    name: 'a staff member is found by id, and by email only while not removed',
    run: async ({ staff, roles, within }) => {
      const role = roleOf(1);
      const ada = memberOf(1, role.id);
      await within(async () => {
        await roles.insert(role);
        await staff.insert(ada);
      });
      expectEqual(await within(() => staff.findById(ada.id)), ada, 'by id');
      expectEqual(
        await within(() => staff.findByEmail('staff1@example.test')),
        ada,
        'by email',
      );
      await within(() => staff.save({ ...ada, status: 'removed' }));
      expectEqual(
        await within(() => staff.findByEmail('staff1@example.test')),
        null,
        'removed',
      );
      // The email can be staff again, and is counted with everyone ever made.
      const again = memberOf(2, role.id, { email: 'staff1@example.test' });
      await within(() => staff.insert(again));
      expectEqual(await within(() => staff.countAll()), 2, 'every one');
      expectEqual(
        await within(() => staff.findByEmail('staff1@example.test')),
        again,
        'the new one',
      );
    },
  },
  {
    name: 'two staff who are not removed never share an email',
    run: async ({ staff, roles, within }) => {
      const role = roleOf(1);
      await within(async () => {
        await roles.insert(role);
        await staff.insert(memberOf(1, role.id));
      });
      let refused = false;
      try {
        await within(() =>
          staff.insert(memberOf(2, role.id, { email: 'staff1@example.test' })),
        );
      } catch {
        refused = true;
      }
      expectEqual(refused, true, 'refused');
      expectEqual(await within(() => staff.countAll()), 1, 'one');
    },
  },
  {
    name: 'counts the active staff holding a role, and lists everyone by name',
    run: async ({ staff, roles, within }) => {
      const admin = roleOf(1, { key: 'hk_admin', name: 'HK administrator' });
      await within(async () => {
        await roles.insert(admin);
        await staff.insert(memberOf(1, admin.id, { name: 'Zoe Example' }));
        await staff.insert(
          memberOf(2, admin.id, { name: 'Ada Example', status: 'suspended' }),
        );
        await staff.insert(memberOf(3, admin.id, { name: 'Bea Example' }));
      });
      expectEqual(
        await within(() => staff.countActiveWithRole(admin.id)),
        2,
        'active ones',
      );
      expectEqual(
        (await within(() => staff.list())).map((member) => member.name),
        ['Ada Example', 'Bea Example', 'Zoe Example'],
        'by name',
      );
    },
  },
  {
    name: 'a role is found by id, key and name whatever its case, listed with the administrator’s first',
    run: async ({ roles, within }) => {
      const admin = roleOf(1, { key: 'hk_admin', name: 'HK administrator' });
      const support = roleOf(2, {
        name: 'Support',
        permissions: ['platform:staff.view', 'platform:tenants.view'],
      });
      const audit = roleOf(3, { name: 'Audit' });
      await within(async () => {
        await roles.insert(support);
        await roles.insert(admin);
        await roles.insert(audit);
      });
      expectEqual(
        await within(() => roles.findById(support.id)),
        support,
        'id',
      );
      expectEqual(
        await within(() => roles.findByKey('hk_admin')),
        admin,
        'key',
      );
      expectEqual(
        await within(() => roles.findByName('  SUPPORT ')),
        support,
        'name',
      );
      expectEqual(
        (await within(() => roles.list())).map((role) => role.name),
        ['HK administrator', 'Audit', 'Support'],
        'order',
      );
      await within(() =>
        roles.save({
          ...support,
          name: 'Help desk',
          permissions: ['platform:staff.view'],
        }),
      );
      expectEqual(
        await within(() => roles.findById(support.id)),
        { ...support, name: 'Help desk', permissions: ['platform:staff.view'] },
        'saved',
      );
      await within(() => roles.delete(audit.id));
      expectEqual(
        await within(() => roles.findById(audit.id)),
        null,
        'deleted',
      );
    },
  },
  {
    name: 'counts a role’s uses: its staff, removed ones too, and open invitations',
    run: async ({ staff, roles, invites, within }) => {
      const role = roleOf(1);
      await within(async () => {
        await roles.insert(role);
        await staff.insert(memberOf(1, role.id));
        await staff.insert(memberOf(2, role.id, { status: 'removed' }));
        await invites.insert(inviteOf(1, role.id));
        await invites.insert(
          inviteOf(2, role.id, { acceptedAt: '2026-12-24T11:00:00.000Z' }),
        );
        await invites.insert(
          inviteOf(3, role.id, { expiresAt: '2026-12-24T09:00:00.000Z' }),
        );
      });
      expectEqual(await within(() => roles.countUses(role.id, T0)), 3, 'uses');
    },
  },
  {
    name: 'an invitation is found by its token hash, and listed and found by email only while open',
    run: async ({ roles, invites, within }) => {
      const role = roleOf(1);
      const first = inviteOf(1, role.id);
      const second = inviteOf(2, role.id, {
        setupSecret: { ciphertext: 'sealed-1', keyId: 'k1' },
      });
      await within(async () => {
        await roles.insert(role);
        await invites.insert(first);
        await invites.insert(second);
      });
      expectEqual(
        await within(() => invites.findByTokenHash('invite-hash-2')),
        second,
        'by token',
      );
      expectEqual(
        (await within(() => invites.listOpen(T0))).map((invite) => invite.id),
        [second.id, first.id],
        'newest first',
      );
      expectEqual(
        await within(() =>
          invites.findOpenByEmail('invited1@example.test', T0),
        ),
        first,
        'open by email',
      );
      await within(() =>
        invites.save({ ...first, revokedAt: '2026-12-24T10:30:00.000Z' }),
      );
      expectEqual(
        await within(() =>
          invites.findOpenByEmail('invited1@example.test', T0),
        ),
        null,
        'revoked',
      );
      expectEqual(
        await within(() => invites.listOpen('2026-12-28T00:00:00.000Z')),
        [],
        'past their time',
      );
    },
  },
  {
    name: 'keeps the authenticator, backup codes used once each, and attempts by kind',
    run: async ({ staff, roles, secrets, within }) => {
      const role = roleOf(1);
      const ada = memberOf(1, role.id);
      await within(async () => {
        await roles.insert(role);
        await staff.insert(ada);
        await secrets.saveAuthenticator({
          staffId: ada.id,
          secret: { ciphertext: 'sealed', keyId: 'k1' },
          lastStep: 7,
        });
        await secrets.replaceBackupCodes(ada.id, ['b1', 'b2'], T0);
      });
      expectEqual(
        await within(() => secrets.findAuthenticator(ada.id)),
        {
          staffId: ada.id,
          secret: { ciphertext: 'sealed', keyId: 'k1' },
          lastStep: 7,
        },
        'authenticator',
      );
      expectEqual(
        await within(() => secrets.useBackupCode(ada.id, 'b1', T0)),
        true,
        'used',
      );
      expectEqual(
        await within(() => secrets.useBackupCode(ada.id, 'b1', T0)),
        false,
        'once',
      );
      expectEqual(
        await within(() => secrets.useBackupCode(ada.id, 'zz', T0)),
        false,
        'unknown',
      );
      expectEqual(
        await within(() => secrets.backupCodesLeft(ada.id)),
        1,
        'left',
      );
      await within(() =>
        secrets.replaceBackupCodes(ada.id, ['c1', 'c2', 'c3'], T0),
      );
      expectEqual(
        await within(() => secrets.backupCodesLeft(ada.id)),
        3,
        'replaced',
      );
      expectEqual(
        await within(() => secrets.useBackupCode(ada.id, 'b2', T0)),
        false,
        'old gone',
      );

      expectEqual(
        await within(() => secrets.attempts(ada.id, 'password')),
        { count: 0, lastAttemptAt: null, lockedUntil: null },
        'none yet',
      );
      const three = { count: 3, lastAttemptAt: T0, lockedUntil: null };
      await within(() => secrets.saveAttempts(ada.id, 'password', three));
      expectEqual(
        await within(() => secrets.attempts(ada.id, 'password')),
        three,
        'passwords',
      );
      expectEqual(
        (await within(() => secrets.attempts(ada.id, 'code'))).count,
        0,
        'codes apart',
      );
    },
  },
  {
    name: 'a session is found by its access hash, by its refresh hash or the one before, and ended with the others',
    run: async ({ staff, roles, sessions, within }) => {
      const role = roleOf(1);
      const ada = memberOf(1, role.id);
      const bea = memberOf(2, role.id);
      const first = sessionOf(1, ada.id, {
        previousRefreshHash: 'refresh-old-1',
        rotatedAt: T0,
      });
      const second = sessionOf(2, ada.id);
      const other = sessionOf(3, bea.id);
      await within(async () => {
        await roles.insert(role);
        await staff.insert(ada);
        await staff.insert(bea);
        await sessions.insert(first);
        await sessions.insert(second);
        await sessions.insert(other);
      });
      expectEqual(
        await within(() => sessions.findByAccessHash('access-hash-1')),
        first,
        'access',
      );
      expectEqual(
        await within(() => sessions.findByRefreshHash('refresh-hash-1')),
        first,
        'refresh',
      );
      expectEqual(
        await within(() => sessions.findByRefreshHash('refresh-old-1')),
        first,
        'the one before',
      );
      expectEqual(
        await within(() => sessions.findByRefreshHash('nothing')),
        null,
        'unknown',
      );
      await within(() =>
        sessions.endAll(ada.id, 'suspended', '2026-12-24T11:00:00.000Z'),
      );
      for (const ended of [first, second]) {
        expectEqual(
          await within(() => sessions.findByAccessHash(ended.accessHash)),
          {
            ...ended,
            endedAt: '2026-12-24T11:00:00.000Z',
            endReason: 'suspended',
          },
          'ended',
        );
      }
      expectEqual(
        await within(() => sessions.findByAccessHash('access-hash-3')),
        other,
        'not another’s',
      );
    },
  },
  {
    name: 'a pending sign-in is found by its token hash, and kept used',
    run: async ({ staff, roles, sessions, within }) => {
      const role = roleOf(1);
      const ada = memberOf(1, role.id);
      const pending = {
        id: id(0x501),
        staffId: ada.id,
        tokenHash: 'sign-in-hash-1',
        expiresAt: '2026-12-24T10:05:00.000Z',
        usedAt: null,
      };
      await within(async () => {
        await roles.insert(role);
        await staff.insert(ada);
        await sessions.insertPendingSignIn(pending);
      });
      expectEqual(
        await within(() => sessions.findPendingSignIn('sign-in-hash-1')),
        pending,
        'found',
      );
      await within(() =>
        sessions.savePendingSignIn({ ...pending, usedAt: T0 }),
      );
      expectEqual(
        await within(() => sessions.findPendingSignIn('sign-in-hash-1')),
        { ...pending, usedAt: T0 },
        'used',
      );
    },
  },
];
