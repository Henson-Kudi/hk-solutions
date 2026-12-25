import { PLATFORM_PERMISSIONS } from '@hk/contracts/permissions';
import {
  createFakeEmailSender,
  createMessenger,
} from '@hk/core/comms/application';
import {
  createTestBackupCodeMaker,
  createTestOtpCodec,
  createTestTokenCodec,
  createTestTotpEngine,
  insecureTestPasswordHasher,
  testSecretBox,
} from '@hk/core/identity/application';
import { STAFF_ERRORS } from '@hk/core/staff/domain';
import { isDomainError } from '@hk/platform/universal';
import { staffConformance } from './conformance';
import {
  createInMemoryStaffStore,
  createRecordingPlatformTrail,
} from './in-memory';
import type { StaffActor } from './ports';
import { createStaff } from './staff';

/**
 * HK's staff accounts (ADR 0120), on the in-memory store. Every name,
 * email and password here is invented.
 */
const PASSWORD = 'Lantern42-quiet'; // gitleaks:allow (made up for the tests)
const OTHER_PASSWORD = 'Copper58-window'; // gitleaks:allow (made up for the tests)
const INVITE_LINK_BASE = 'https://admin.example.test/join';

/** The value, or a failed test when there is none. */
const present = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined)
    throw new Error('Expected a value.');
  return value;
};

const world = () => {
  const store = createInMemoryStaffStore();
  const trail = createRecordingPlatformTrail();
  const totp = createTestTotpEngine();
  const tokens = createTestTokenCodec();
  const backupCodes = createTestBackupCodeMaker();
  let now = new Date('2026-12-24T10:00:00.000Z');
  let ids = 0;
  const email = createFakeEmailSender();
  const service = createStaff({
    ...store,
    trail,
    passwordHasher: insecureTestPasswordHasher,
    totp,
    secretBox: testSecretBox,
    tokens,
    otpCodec: createTestOtpCodec(),
    makeBackupCode: backupCodes,
    clock: { now: () => new Date(now.getTime()) },
    newId: () =>
      `019400b0-0000-7000-8000-${(ids += 1).toString(16).padStart(12, '0')}`,
    issuer: 'HK staff',
    messenger: createMessenger({ email }),
    inviteLink: (token) => `${INVITE_LINK_BASE}#${token}`,
    appName: 'HK',
  });
  /** The token of the last invitation emailed to `to`. */
  const emailedToken = (to: string): string => {
    const message = present(
      [...email.sent].reverse().find((sent) => sent.to === to),
    );
    const prefix = `${INVITE_LINK_BASE}#`;
    const link = present(
      message.text.split('\n').find((line) => line.startsWith(prefix)),
    );
    return link.slice(prefix.length);
  };
  const later = (seconds: number) => {
    now = new Date(now.getTime() + seconds * 1000);
  };
  /** Opens an invitation and takes it with the password and a fresh code. */
  const join = async (token: string, password = PASSWORD) => {
    const opened = await service.openInvite({ token });
    return service.acceptInvite({
      token,
      password,
      code: totp.codeAt(opened.secret, now),
    });
  };
  const secretOf = async (staffId: string) => {
    const found = await store.secrets.findAuthenticator(staffId);
    return testSecretBox.open(present(found).secret);
  };
  /** Signs in with the password and the next code of the authenticator. */
  const signIn = async (
    email: string,
    staffId: string,
    password = PASSWORD,
  ) => {
    const { signInToken } = await service.signIn({ email, password });
    // A code of a step not used yet.
    later(30);
    return service.completeSignIn({
      signInToken,
      code: totp.codeAt(await secretOf(staffId), now),
    });
  };
  /** The first administrator, joined and signed in. */
  const firstAdmin = async () => {
    const { token } = await service.startPlatform({
      email: 'Ada@Example.test',
      name: 'Ada Example',
    });
    const { staffId } = await join(token);
    const tokens = await signIn('ada@example.test', staffId);
    const actor: StaffActor = await service.authenticate({
      accessToken: tokens.accessToken,
    });
    return { staffId, tokens, actor };
  };
  /** Someone invited by `actor` with `roleId`, joined. */
  const invited = async (
    actor: StaffActor,
    roleId: string,
    n: number,
  ): Promise<{ staffId: string; email: string }> => {
    const email = `staff${n}@example.test`;
    await service.invite({
      actor,
      email,
      name: `Staff Example ${n}`,
      roleId,
    });
    const { staffId } = await join(emailedToken(email));
    return { staffId, email };
  };
  const actorOf = async (email: string, staffId: string) =>
    service.authenticate({
      accessToken: (await signIn(email, staffId)).accessToken,
    });
  return {
    store,
    trail,
    email,
    emailedToken,
    totp,
    tokens,
    backupCodes,
    service,
    later,
    join,
    signIn,
    firstAdmin,
    invited,
    actorOf,
    secretOf,
    now: () => now,
  };
};

const refusal = async (action: () => Promise<unknown>) => {
  try {
    await action();
  } catch (error) {
    if (isDomainError(error))
      return { code: error.code, details: error.details };
    throw error;
  }
  throw new Error('Expected a refusal.');
};

describe('the platform’s first administrator', () => {
  it('is invited by the server while there is no staff, joins with a password and the authenticator, and holds every permission', async () => {
    const made = world();
    const { staffId, tokens, actor } = await made.firstAdmin();
    expect(actor).toEqual({
      staffId,
      sessionId: tokens.sessionId,
      permissions: [...PLATFORM_PERMISSIONS],
    });
    expect(
      made.trail.events.map((event) => [event.actorStaffId, event.entityType]),
    ).toEqual([
      [null, 'platform.staff_invite'],
      [staffId, 'platform.staff'],
      [staffId, 'platform.staff_session'],
    ]);
    // After that the command refuses.
    expect(
      await refusal(() =>
        made.service.startPlatform({
          email: 'bea@example.test',
          name: 'Bea Example',
        }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.ALREADY_STARTED });
  });

  it('asked for again before anyone joined, makes the earlier link stop working', async () => {
    const made = world();
    const first = await made.service.startPlatform({
      email: 'ada@example.test',
      name: 'Ada Example',
    });
    const second = await made.service.startPlatform({
      email: 'ada@example.test',
      name: 'Ada Example',
    });
    expect(
      await refusal(() => made.service.openInvite({ token: first.token })),
    ).toMatchObject({
      code: STAFF_ERRORS.TOKEN_INVALID,
    });
    await made.join(second.token);
    expect(await made.store.staff.countAll()).toBe(1);
  });
});

describe('taking an invitation', () => {
  it('makes no account without a right code, a strong password, or the authenticator set up first', async () => {
    const made = world();
    const { token } = await made.service.startPlatform({
      email: 'ada@example.test',
      name: 'Ada Example',
    });
    expect(
      await refusal(() =>
        made.service.acceptInvite({
          token,
          password: PASSWORD,
          code: '123456',
        }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.TOKEN_INVALID });
    const opened = await made.service.openInvite({ token });
    expect(opened).toMatchObject({
      email: 'ada@example.test',
      roleName: 'HK administrator',
      uri: expect.stringContaining('Ada%20Example'),
    });
    expect(opened.uri).not.toContain('ada%40example');
    const code = made.totp.codeAt(opened.secret, made.now());
    expect(
      await refusal(() =>
        made.service.acceptInvite({ token, password: 'short', code }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.PASSWORD_WEAK });
    expect(
      await refusal(() =>
        made.service.acceptInvite({ token, password: 'AdaExample123', code }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.PASSWORD_WEAK,
      details: { problems: 'contains_identity' },
    });
    expect(
      await refusal(() =>
        made.service.acceptInvite({
          token,
          password: PASSWORD,
          code: '000000',
        }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.CODE_INVALID });
    expect(await made.store.staff.countAll()).toBe(0);
    const { backupCodes } = await made.service.acceptInvite({
      token,
      password: PASSWORD,
      code,
    });
    expect(backupCodes).toHaveLength(10);
    // Once.
    expect(
      await refusal(() => made.service.openInvite({ token })),
    ).toMatchObject({
      code: STAFF_ERRORS.TOKEN_INVALID,
    });
  });

  it('works for 72 hours, until revoked', async () => {
    const made = world();
    const admin = await made.firstAdmin();
    const [role] = await made.service.listRoles({ actor: admin.actor });
    const sent = await made.service.invite({
      actor: admin.actor,
      email: 'bea@example.test',
      name: 'Bea Example',
      roleId: present(role).id,
    });
    expect(
      await refusal(() =>
        made.service.invite({
          actor: admin.actor,
          email: 'BEA@example.test',
          name: 'Bea Again',
          roleId: present(role).id,
        }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.EMAIL_TAKEN });
    expect(
      (await made.service.listInvites({ actor: admin.actor })).map(
        (invite) => invite.email,
      ),
    ).toEqual(['bea@example.test']);
    await made.service.revokeInvite({
      actor: admin.actor,
      inviteId: sent.inviteId,
    });
    expect(
      await refusal(() =>
        made.service.openInvite({
          token: made.emailedToken('bea@example.test'),
        }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.TOKEN_INVALID,
    });
    await made.service.invite({
      actor: admin.actor,
      email: 'bea@example.test',
      name: 'Bea Example',
      roleId: present(role).id,
    });
    const againToken = made.emailedToken('bea@example.test');
    made.later(72 * 60 * 60);
    expect(
      await refusal(() => made.service.openInvite({ token: againToken })),
    ).toMatchObject({
      code: STAFF_ERRORS.TOKEN_INVALID,
    });
  });
});

describe('the email of an invitation (ADR 0122)', () => {
  it('carries the link to the person invited, and the answer never does', async () => {
    const made = world();
    const admin = await made.firstAdmin();
    const [role] = await made.service.listRoles({ actor: admin.actor });
    const sent = await made.service.invite({
      actor: admin.actor,
      email: 'Bea@Example.test',
      name: 'Bea Example',
      roleId: present(role).id,
    });
    expect(Object.keys(sent).sort()).toEqual([
      'delivery',
      'expiresAt',
      'inviteId',
    ]);
    expect(sent.delivery).toBe('sent');
    expect(made.email.last()).toMatchObject({
      to: 'bea@example.test',
      subject: 'You are invited to join the HK team',
      sensitive: true,
    });
    expect(present(made.email.last()).text).toContain('72 hours');
    expect(
      await made.service.openInvite({
        token: made.emailedToken('bea@example.test'),
      }),
    ).toMatchObject({ email: 'bea@example.test' });
  });

  it('is written in French when asked', async () => {
    const made = world();
    const admin = await made.firstAdmin();
    const [role] = await made.service.listRoles({ actor: admin.actor });
    await made.service.invite({
      actor: admin.actor,
      email: 'bea@example.test',
      name: 'Bea Example',
      roleId: present(role).id,
      locale: 'fr',
    });
    expect(present(made.email.last()).subject).toBe(
      "Vous êtes invité à rejoindre l'équipe HK",
    );
  });

  it('withdraws the invitation when the email certainly could not go, so it can be made again', async () => {
    const made = world();
    const admin = await made.firstAdmin();
    const [role] = await made.service.listRoles({ actor: admin.actor });
    const invite = () =>
      made.service.invite({
        actor: admin.actor,
        email: 'bea@example.test',
        name: 'Bea Example',
        roleId: present(role).id,
      });
    made.email.failNext('rejected');
    expect(await refusal(invite)).toMatchObject({
      code: STAFF_ERRORS.INVITE_NOT_SENT,
    });
    expect(await made.service.listInvites({ actor: admin.actor })).toEqual([]);
    expect(made.trail.events.at(-1)).toMatchObject({
      actorStaffId: admin.staffId,
      action: 'update',
      entityType: 'platform.staff_invite',
      details: { revoked: 'not_sent' },
    });
    expect((await invite()).delivery).toBe('sent');
  });

  it('keeps the invitation when the email may have gone', async () => {
    const made = world();
    const admin = await made.firstAdmin();
    const [role] = await made.service.listRoles({ actor: admin.actor });
    made.email.failNext('timeout');
    const sent = await made.service.invite({
      actor: admin.actor,
      email: 'bea@example.test',
      name: 'Bea Example',
      roleId: present(role).id,
    });
    expect(sent.delivery).toBe('unknown');
    expect(
      (await made.service.listInvites({ actor: admin.actor })).map(
        (open) => open.id,
      ),
    ).toEqual([sent.inviteId]);
  });

  it('is not sent for an invitation that was refused', async () => {
    const made = world();
    const admin = await made.firstAdmin();
    await refusal(() =>
      made.service.invite({
        actor: admin.actor,
        email: 'bea@example.test',
        name: 'Bea Example',
        roleId: '019400b0-0000-7000-8000-00000000ffff',
      }),
    );
    expect(made.email.sent).toEqual([]);
  });
});

describe('signing in', () => {
  it('says the same for an unknown email and a wrong password, and locks after five wrong ones', async () => {
    const made = world();
    const { staffId } = await made.firstAdmin();
    for (const attempt of [
      { email: 'nobody@example.test', password: PASSWORD },
      { email: 'not an email', password: PASSWORD },
    ]) {
      expect(await refusal(() => made.service.signIn(attempt))).toMatchObject({
        code: STAFF_ERRORS.CREDENTIALS_INVALID,
      });
    }
    for (let n = 0; n < 5; n += 1) {
      expect(
        await refusal(() =>
          made.service.signIn({
            email: 'ada@example.test',
            password: OTHER_PASSWORD,
          }),
        ),
      ).toMatchObject({ code: STAFF_ERRORS.CREDENTIALS_INVALID });
    }
    // Locked: the right password too, for an hour.
    expect(
      await refusal(() =>
        made.service.signIn({ email: 'ada@example.test', password: PASSWORD }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.LOCKED,
      details: { retryAfterSeconds: 3600 },
    });
    made.later(60 * 60);
    await made.signIn('ada@example.test', staffId);
  });

  it('takes each authenticator code once, a backup code once, and a sign-in once', async () => {
    const made = world();
    const { staffId } = await made.firstAdmin();
    const step = async () =>
      (
        await made.service.signIn({
          email: 'ada@example.test',
          password: PASSWORD,
        })
      ).signInToken;
    // The code the last sign-in used is refused.
    const used = made.totp.codeAt(await made.secretOf(staffId), made.now());
    expect(
      await refusal(async () =>
        made.service.completeSignIn({ signInToken: await step(), code: used }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.CODE_INVALID });

    const backup = present(made.backupCodes.made[0]);
    const token = await step();
    await made.service.completeSignIn({
      signInToken: token,
      code: backup.toLowerCase(),
    });
    expect(
      await refusal(() =>
        made.service.completeSignIn({ signInToken: token, code: backup }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.TOKEN_INVALID,
    });
    expect(
      await refusal(async () =>
        made.service.completeSignIn({
          signInToken: await step(),
          code: backup,
        }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.CODE_INVALID });
    expect(made.trail.events.at(-1)).toMatchObject({
      entityType: 'platform.staff_session',
      details: { secondStep: 'backup_code', backupCodesLeft: 9 },
    });
  });

  it('starts one session from one sign-in, even with two good codes sent at once', async () => {
    const made = world();
    const { staffId } = await made.firstAdmin();
    const { signInToken } = await made.service.signIn({
      email: 'ada@example.test',
      password: PASSWORD,
    });
    made.later(30);
    const code = made.totp.codeAt(await made.secretOf(staffId), made.now());
    const backup = present(made.backupCodes.made[0]);
    const results = await Promise.allSettled([
      made.service.completeSignIn({ signInToken, code }),
      made.service.completeSignIn({ signInToken, code: backup }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    const refused = results.find((result) => result.status === 'rejected');
    expect(
      refused?.status === 'rejected' && isDomainError(refused.reason)
        ? refused.reason.code
        : null,
    ).toBe(STAFF_ERRORS.TOKEN_INVALID);
  });

  it('gives five minutes between the password and the code, and locks after five wrong codes', async () => {
    const made = world();
    const { staffId } = await made.firstAdmin();
    const { signInToken } = await made.service.signIn({
      email: 'ada@example.test',
      password: PASSWORD,
    });
    made.later(5 * 60);
    expect(
      await refusal(async () =>
        made.service.completeSignIn({
          signInToken,
          code: made.totp.codeAt(await made.secretOf(staffId), made.now()),
        }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.TOKEN_INVALID });
    for (let n = 0; n < 5; n += 1) {
      const fresh = await made.service.signIn({
        email: 'ada@example.test',
        password: PASSWORD,
      });
      await refusal(() =>
        made.service.completeSignIn({
          signInToken: fresh.signInToken,
          code: '999999',
        }),
      );
    }
    const last = await made.service.signIn({
      email: 'ada@example.test',
      password: PASSWORD,
    });
    made.later(30);
    expect(
      await refusal(async () =>
        made.service.completeSignIn({
          signInToken: last.signInToken,
          code: made.totp.codeAt(await made.secretOf(staffId), made.now()),
        }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.LOCKED });
  });
});

describe('a staff session', () => {
  it('rotates its tokens, answers a lost refresh again at once, and ends when a refresh is reused later', async () => {
    const made = world();
    const { tokens } = await made.firstAdmin();
    const next = await made.service.refresh({
      refreshToken: tokens.refreshToken,
    });
    expect(
      await refusal(() =>
        made.service.authenticate({ accessToken: tokens.accessToken }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.TOKEN_INVALID,
    });
    // The reply was lost: the same refresh, within 30 seconds, works again.
    const retried = await made.service.refresh({
      refreshToken: tokens.refreshToken,
    });
    await made.service.authenticate({ accessToken: retried.accessToken });
    made.later(31);
    expect(
      await refusal(() =>
        made.service.refresh({ refreshToken: tokens.refreshToken }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.TOKEN_INVALID,
    });
    // The whole session ended.
    expect(
      await refusal(() =>
        made.service.authenticate({ accessToken: retried.accessToken }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.TOKEN_INVALID,
    });
    expect(
      await refusal(() =>
        made.service.refresh({ refreshToken: next.refreshToken }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.TOKEN_INVALID,
    });
  });

  it('ends twelve hours after it began, and when signed out', async () => {
    const made = world();
    const { staffId, tokens } = await made.firstAdmin();
    let current = tokens;
    for (let n = 0; n < 71; n += 1) {
      made.later(10 * 60);
      current = await made.service.refresh({
        refreshToken: current.refreshToken,
      });
    }
    expect(current.accessExpiresAt).toBe(current.refreshExpiresAt);
    made.later(10 * 60);
    expect(
      await refusal(() =>
        made.service.refresh({ refreshToken: current.refreshToken }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.TOKEN_INVALID,
    });

    const again = await made.signIn('ada@example.test', staffId);
    await made.service.signOut({ accessToken: again.accessToken });
    expect(
      await refusal(() =>
        made.service.authenticate({ accessToken: again.accessToken }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.TOKEN_INVALID,
    });
  });
});

describe('roles', () => {
  it('are made and changed with platform permissions only, never beyond the maker’s, and the administrator’s never', async () => {
    const made = world();
    const admin = await made.firstAdmin();
    const support = await made.service.createRole({
      actor: admin.actor,
      name: 'Support',
      permissions: [
        'platform:tenants.view',
        'platform:staff.view',
        'platform:staff.manage',
      ],
    });
    expect(support).toMatchObject({
      key: null,
      permissions: [
        'platform:staff.view',
        'platform:staff.manage',
        'platform:tenants.view',
      ],
    });
    expect(
      await refusal(() =>
        made.service.createRole({
          actor: admin.actor,
          name: ' support ',
          permissions: ['platform:staff.view'],
        }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.ROLE_NAME_TAKEN });
    expect(
      await refusal(() =>
        made.service.createRole({
          actor: admin.actor,
          name: 'Shop',
          permissions: ['invoices:issue'],
        }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.ROLE_PERMISSION_UNKNOWN });
    const [adminRole] = await made.service.listRoles({ actor: admin.actor });
    expect(
      await refusal(() =>
        made.service.updateRole({
          actor: admin.actor,
          roleId: present(adminRole).id,
          name: 'Boss',
        }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.ROLE_LOCKED });

    // Someone holding Support gives nothing beyond it.
    const bea = await made.invited(admin.actor, support.id, 1);
    const beaActor = await made.actorOf(bea.email, bea.staffId);
    expect(
      await refusal(() =>
        made.service.createRole({
          actor: beaActor,
          name: 'Prices',
          permissions: ['platform:billing.price_books'],
        }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.BEYOND_OWN_ACCESS,
      details: { permissions: 1 },
    });
    expect(
      await refusal(() =>
        made.service.invite({
          actor: beaActor,
          email: 'cy@example.test',
          name: 'Cy Example',
          roleId: present(adminRole).id,
        }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.BEYOND_OWN_ACCESS });

    // A role in use is not deleted; an unused one is.
    expect(
      await refusal(() =>
        made.service.deleteRole({ actor: admin.actor, roleId: support.id }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.ROLE_IN_USE,
    });
    const unused = await made.service.createRole({
      actor: admin.actor,
      name: 'Unused',
      permissions: ['platform:tax.manage'],
    });
    await made.service.deleteRole({ actor: admin.actor, roleId: unused.id });
    expect(
      (await made.service.listRoles({ actor: admin.actor })).map(
        (role) => role.name,
      ),
    ).toEqual(['HK administrator', 'Support']);
  });

  it('take effect at the next request: what a role gives is read each time', async () => {
    const made = world();
    const admin = await made.firstAdmin();
    const role = await made.service.createRole({
      actor: admin.actor,
      name: 'Viewer',
      permissions: ['platform:staff.view'],
    });
    const bea = await made.invited(admin.actor, role.id, 1);
    const tokens = await made.signIn(bea.email, bea.staffId);
    await made.service.updateRole({
      actor: admin.actor,
      roleId: role.id,
      permissions: ['platform:tenants.view'],
    });
    expect(
      (await made.service.authenticate({ accessToken: tokens.accessToken }))
        .permissions,
    ).toEqual(['platform:tenants.view']);
  });
});

describe('changing a staff member', () => {
  it('never on oneself, never leaving no administrator, and ends their sessions', async () => {
    const made = world();
    const admin = await made.firstAdmin();
    const [adminRole] = await made.service.listRoles({ actor: admin.actor });
    const viewer = await made.service.createRole({
      actor: admin.actor,
      name: 'Viewer',
      permissions: ['platform:staff.view'],
    });
    for (const change of ['suspend', 'remove', 'role'] as const) {
      expect(
        await refusal(() =>
          made.service.changeStaff({
            actor: admin.actor,
            staffId: admin.staffId,
            change,
            roleId: viewer.id,
          }),
        ),
      ).toMatchObject({
        code: STAFF_ERRORS.CHANGE_REFUSED,
        details: { reason: 'self' },
      });
    }
    const bea = await made.invited(admin.actor, present(adminRole).id, 1);
    const beaActor = await made.actorOf(bea.email, bea.staffId);
    // Two administrators: Bea may take Ada's role away, and Ada's sessions end.
    await made.service.changeStaff({
      actor: beaActor,
      staffId: admin.staffId,
      change: 'role',
      roleId: viewer.id,
    });
    expect(
      await refusal(() =>
        made.service.authenticate({ accessToken: admin.tokens.accessToken }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.TOKEN_INVALID,
    });
    // Now Bea is the last: nobody may suspend her, not even another holder of manage.
    const manager = await made.service.createRole({
      actor: beaActor,
      name: 'Manager',
      permissions: [...PLATFORM_PERMISSIONS],
    });
    const cy = await made.invited(beaActor, manager.id, 2);
    const cyActor = await made.actorOf(cy.email, cy.staffId);
    expect(
      await refusal(() =>
        made.service.changeStaff({
          actor: cyActor,
          staffId: bea.staffId,
          change: 'suspend',
        }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.CHANGE_REFUSED,
      details: { reason: 'last_admin' },
    });
  });

  it('suspends and lets in again, and removes for good, by someone who reaches as far', async () => {
    const made = world();
    const admin = await made.firstAdmin();
    const viewer = await made.service.createRole({
      actor: admin.actor,
      name: 'Viewer',
      permissions: ['platform:staff.view'],
    });
    const bea = await made.invited(admin.actor, viewer.id, 1);
    const tokens = await made.signIn(bea.email, bea.staffId);
    await made.service.changeStaff({
      actor: admin.actor,
      staffId: bea.staffId,
      change: 'suspend',
    });
    expect(
      await refusal(() =>
        made.service.authenticate({ accessToken: tokens.accessToken }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.TOKEN_INVALID,
    });
    expect(
      await refusal(() =>
        made.service.signIn({ email: bea.email, password: PASSWORD }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.CREDENTIALS_INVALID });
    await made.service.changeStaff({
      actor: admin.actor,
      staffId: bea.staffId,
      change: 'reinstate',
    });
    await made.signIn(bea.email, bea.staffId);

    // A viewer acts on nobody: it has no manage.
    const beaActor = await made.actorOf(bea.email, bea.staffId);
    expect(
      await refusal(() =>
        made.service.changeStaff({
          actor: beaActor,
          staffId: admin.staffId,
          change: 'suspend',
        }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.ACCESS_DENIED });

    const removed = await made.service.changeStaff({
      actor: admin.actor,
      staffId: bea.staffId,
      change: 'remove',
    });
    expect(removed.status).toBe('removed');
    expect(
      await refusal(() =>
        made.service.changeStaff({
          actor: admin.actor,
          staffId: bea.staffId,
          change: 'reinstate',
        }),
      ),
    ).toMatchObject({
      code: STAFF_ERRORS.CHANGE_REFUSED,
      details: { reason: 'removed' },
    });
    // The email may be invited again.
    await made.invited(admin.actor, viewer.id, 1);
  });

  it('checks the permission in the token and in storage: a token alone grants nothing', async () => {
    const made = world();
    const admin = await made.firstAdmin();
    const viewer = await made.service.createRole({
      actor: admin.actor,
      name: 'Viewer',
      permissions: ['platform:staff.view'],
    });
    const bea = await made.invited(admin.actor, viewer.id, 1);
    const forged: StaffActor = {
      staffId: bea.staffId,
      permissions: [...PLATFORM_PERMISSIONS],
    };
    expect(
      await refusal(() =>
        made.service.createRole({
          actor: forged,
          name: 'Mine',
          permissions: ['platform:staff.view'],
        }),
      ),
    ).toMatchObject({ code: STAFF_ERRORS.ACCESS_DENIED });
    const stale: StaffActor = { ...admin.actor, permissions: [] };
    expect(
      await refusal(() => made.service.listStaff({ actor: stale })),
    ).toMatchObject({
      code: STAFF_ERRORS.ACCESS_DENIED,
    });
  });
});

describe('the platform trail', () => {
  it('never holds a password, a code, a token or a secret', async () => {
    const made = world();
    const admin = await made.firstAdmin();
    await made.invited(
      admin.actor,
      present((await made.service.listRoles({ actor: admin.actor }))[0]).id,
      1,
    );
    const written = JSON.stringify(made.trail.events);
    for (const secret of [
      PASSWORD,
      ...made.tokens.issued,
      ...made.backupCodes.made,
      'TESTSECRET',
    ]) {
      expect(written).not.toContain(secret);
    }
  });
});

describe('the in-memory staff store', () => {
  for (const testCase of staffConformance) {
    it(testCase.name, async () => {
      const store = createInMemoryStaffStore();
      await testCase.run({
        ...store,
        within: (action) => store.unitOfWork.run(action),
      });
    });
  }
});
