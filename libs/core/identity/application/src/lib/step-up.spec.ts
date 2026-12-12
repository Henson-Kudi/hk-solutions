import type { SystemRoleKey } from '@hk/contracts/permissions';
import {
  IDENTITY_ERRORS,
  NO_PASSWORD_ATTEMPTS,
  type Role,
} from '@hk/core/identity/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { FixedClock, isDomainError } from '@hk/platform/universal';
import { createAccess, type AccessService, type Acting } from './access';
import {
  createInMemoryIdentityStore,
  insecureTestPasswordHasher,
  type InMemoryIdentityStore,
} from './in-memory';
import {
  createFixedEntitlements,
  createInMemoryAccessStore,
  createRecordingAccessAudit,
  createRecordingMemberSessions,
  type InMemoryAccessStore,
} from './in-memory-access';
import type { BusinessScope, PasswordHasher } from './ports';
import { STEP_UP_USE_CASES, createStepUp, type StepUpService } from './step-up';
import {
  STEP_UP_PARITY_TRANSCRIPT,
  pinRepositoryConformance,
  runStepUpParityScenario,
  stepUpAttemptsConformance,
} from './step-up-conformance';

// Every name, phone number, id and PIN in this file is invented.

const START = '2026-11-28T09:00:00.000Z';
const MINUTE = 60_000;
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
const TILL = 'till-1';
const VOID = 'invoices:void';
// Made up for the tests.
const PIN = '482915';
const OTHER_PIN = '730164';
const WRONG_PIN = '000001';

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

describe('step-up storage in memory', () => {
  describe('PinRepository conformance', () => {
    for (const testCase of pinRepositoryConformance) {
      it(testCase.name, () => testCase.run(createInMemoryAccessStore()));
    }
  });

  describe('StepUpAttemptsRepository conformance', () => {
    for (const testCase of stepUpAttemptsConformance) {
      it(testCase.name, () => testCase.run(createInMemoryAccessStore()));
    }
  });

  it('runs the offline use cases to the same result as every other storage', async () => {
    const people = createInMemoryIdentityStore();
    expect(
      await runStepUpParityScenario({
        ...createInMemoryAccessStore(),
        users: people.users,
      }),
    ).toEqual(STEP_UP_PARITY_TRANSCRIPT);
  });
});

describe('step-up', () => {
  let people: InMemoryIdentityStore;
  let store: InMemoryAccessStore;
  let entitlements: ReturnType<typeof createFixedEntitlements>;
  let audit: ReturnType<typeof createRecordingAccessAudit>;
  let clock: FixedClock;
  let access: AccessService;
  let stepUp: StepUpService;
  let newId: () => string;
  let owner: string;
  let cashier: { userId: string; membershipId: string };
  let manager: { userId: string; membershipId: string };
  let phones: number;
  let hashed: string[];

  const person = async (name: string): Promise<string> => {
    phones += 1;
    const phone = {
      kind: 'phone',
      value: `+2376000000${String(phones).padStart(2, '0')}`,
    } as const;
    const created = await people.users.create({
      id: newId(),
      name,
      locale: 'en',
      identifiers: [phone],
      passwordHash: null,
      createdAt: START,
    });
    await people.users.markIdentifierVerified(created.id, phone, START);
    return created.id;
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

  const member = async (
    name: string,
    key: SystemRoleKey,
    branchIds: readonly string[] | null = null,
  ) => {
    const userId = await person(name);
    const membership = await access.addMember({
      ...as(owner),
      userId,
      roleId: (await roleByKey(key)).id,
      branchIds,
    });
    return { userId, membershipId: membership.id };
  };

  /** Sets a PIN as someone who has just signed in. */
  const givePin = (userId: string, pin = PIN, scope: BusinessScope = SHOP) =>
    stepUp.setPin({
      scope,
      userId,
      pin,
      signedInAt: clock.now().toISOString(),
    });

  /** The cashier asks; `approverUserId` types `pin` on the till. */
  const approve = (
    approverUserId: string,
    pin: string,
    extra: Partial<Parameters<StepUpService['approve']>[0]> = {},
  ) =>
    stepUp.approve({
      scope: SHOP,
      requestedBy: cashier.userId,
      deviceId: TILL,
      approverUserId,
      pin,
      permission: VOID,
      ...extra,
    });

  const attemptsOf = (kind: 'device' | 'member', id: string) =>
    store.unitOfWork.tenant(SHOP, () =>
      store.stepUpAttempts.read({ kind, id }),
    );

  const storedPin = (membershipId: string, scope: BusinessScope = SHOP) =>
    store.unitOfWork.tenant(scope, () =>
      store.pins.findByMembership(membershipId),
    );

  const stepUpEvents = () =>
    audit.events.filter((event) => event.entityType === 'core.step_up');

  /** A hasher that records what it was asked to hash. */
  const recordingHasher: PasswordHasher = {
    ...insecureTestPasswordHasher,
    hash: async (secret) => {
      hashed.push(secret);
      return insecureTestPasswordHasher.hash(secret);
    },
  };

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
    newId = sequentialIds(8);
    phones = 0;
    hashed = [];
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
    stepUp = createStepUp({
      users: people.users,
      roles: store.roles,
      memberships: store.memberships,
      pins: store.pins,
      stepUpAttempts: store.stepUpAttempts,
      unitOfWork: store.unitOfWork,
      entitlements,
      audit,
      pinHasher: recordingHasher,
      clock,
    });
    owner = await person('Ada Owner');
    await access.provisionBusiness({ scope: SHOP, ownerUserId: owner });
    cashier = await member('Kofi Cashier', 'cashier');
    manager = await member('Mina Manager', 'manager');
    audit.events.length = 0;
  });

  it('declares which use cases run offline', () => {
    expect(STEP_UP_USE_CASES).toEqual({
      setPin: { name: 'core.identity.set_pin', offline: false },
      removePin: { name: 'core.identity.remove_pin', offline: false },
      pinStatus: { name: 'core.identity.pin_status', offline: true },
      listApprovers: { name: 'core.identity.list_approvers', offline: true },
      approve: { name: 'core.identity.approve_step_up', offline: true },
    });
  });

  describe('setting a PIN', () => {
    it('stores a hash tied to the membership, never the PIN', async () => {
      expect(await givePin(manager.userId)).toEqual({
        isSet: true,
        version: 1,
        setAt: START,
      });
      const stored = await storedPin(manager.membershipId);
      expect(stored).toEqual({
        membershipId: manager.membershipId,
        hash: `test-hash:${manager.membershipId}:${PIN}`,
        version: 1,
        setAt: START,
      });
      expect(hashed).toEqual([`${manager.membershipId}:${PIN}`]);
    });

    it('is refused for a PIN of the wrong shape, or one everyone tries first', async () => {
      for (const pin of ['48291', '4829150', 'abcdef', '']) {
        expect(await codeOf(() => givePin(manager.userId, pin))).toBe(
          IDENTITY_ERRORS.PIN_FORMAT,
        );
      }
      for (const pin of ['111111', '123456', '654321']) {
        expect(await codeOf(() => givePin(manager.userId, pin))).toBe(
          IDENTITY_ERRORS.PIN_WEAK,
        );
      }
      expect(await storedPin(manager.membershipId)).toBeNull();
      expect(hashed).toEqual([]);
    });

    it('needs a sign-in in the last ten minutes when there is no PIN yet', async () => {
      const set = (signedInAt: string) =>
        stepUp.setPin({
          scope: SHOP,
          userId: manager.userId,
          pin: PIN,
          signedInAt,
        });
      clock.advance(10 * MINUTE + 1000);
      expect(await codeOf(() => set(START))).toBe(
        IDENTITY_ERRORS.PIN_PROOF_REQUIRED,
      );
      // A sign-in time from the future is not proof either.
      expect(await codeOf(() => set('2027-01-01T00:00:00.000Z'))).toBe(
        IDENTITY_ERRORS.PIN_PROOF_REQUIRED,
      );
      expect(await storedPin(manager.membershipId)).toBeNull();
      clock.advance(-1000);
      expect((await set(START)).isSet).toBe(true);
    });

    it('is replaced with the current PIN, long after signing in', async () => {
      await givePin(manager.userId);
      clock.advance(60 * MINUTE);
      const replaced = await stepUp.setPin({
        scope: SHOP,
        userId: manager.userId,
        pin: OTHER_PIN,
        currentPin: PIN,
        signedInAt: START,
      });
      expect(replaced).toEqual({
        isSet: true,
        version: 2,
        setAt: '2026-11-28T10:00:00.000Z',
      });
      expect(await codeOf(() => approve(manager.userId, PIN))).toBe(
        IDENTITY_ERRORS.PIN_INVALID,
      );
      expect((await approve(manager.userId, OTHER_PIN)).approverUserId).toBe(
        manager.userId,
      );
    });

    it('is replaced without the current PIN only after a fresh sign-in', async () => {
      await givePin(manager.userId);
      clock.advance(60 * MINUTE);
      expect(
        await codeOf(() =>
          stepUp.setPin({
            scope: SHOP,
            userId: manager.userId,
            pin: OTHER_PIN,
            signedInAt: START,
          }),
        ),
      ).toBe(IDENTITY_ERRORS.PIN_PROOF_REQUIRED);
      expect((await storedPin(manager.membershipId))?.version).toBe(1);
      // Forgot the PIN: sign in again, then set a new one.
      expect((await givePin(manager.userId, OTHER_PIN)).version).toBe(2);
    });

    it('counts a wrong current PIN, and locks after five', async () => {
      await givePin(manager.userId);
      clock.advance(60 * MINUTE);
      const replace = (currentPin: string) =>
        stepUp.setPin({
          scope: SHOP,
          userId: manager.userId,
          pin: OTHER_PIN,
          currentPin,
          // A fresh sign-in does not excuse a wrong current PIN.
          signedInAt: clock.now().toISOString(),
        });
      for (let left = 4; left >= 0; left -= 1) {
        const wrong = await failure(() => replace(WRONG_PIN));
        expect(wrong.code).toBe(IDENTITY_ERRORS.PIN_INVALID);
        expect(wrong.details).toEqual({ attemptsLeft: left });
      }
      const lockedOut = await failure(() => replace(PIN));
      expect(lockedOut.code).toBe(IDENTITY_ERRORS.PIN_LOCKED);
      expect(lockedOut.details).toEqual({ retryAfterSeconds: 900 });
      expect((await storedPin(manager.membershipId))?.version).toBe(1);
      // The same lock stops approvals with that PIN.
      expect(await codeOf(() => approve(manager.userId, PIN))).toBe(
        IDENTITY_ERRORS.PIN_LOCKED,
      );
    });

    it('clears the count of wrong PINs', async () => {
      await givePin(manager.userId);
      await failure(() => approve(manager.userId, WRONG_PIN));
      expect((await attemptsOf('member', manager.membershipId)).count).toBe(1);
      await givePin(manager.userId, OTHER_PIN);
      expect(await attemptsOf('member', manager.membershipId)).toEqual(
        NO_PASSWORD_ATTEMPTS,
      );
    });

    it('is only for an active member of that business', async () => {
      const stranger = await person('Sam Stranger');
      expect(await codeOf(() => givePin(stranger))).toBe(
        IDENTITY_ERRORS.ACCESS_DENIED,
      );
      await access.suspendMember({
        ...as(owner),
        membershipId: manager.membershipId,
      });
      expect(await codeOf(() => givePin(manager.userId))).toBe(
        IDENTITY_ERRORS.ACCESS_DENIED,
      );
      expect(hashed).toEqual([]);
    });

    it('is one PIN per business: another business has its own', async () => {
      const dee = await person('Dee Depot');
      await access.provisionBusiness({ scope: DEPOT, ownerUserId: dee });
      const there = await access.addMember({
        ...as(dee, DEPOT),
        userId: manager.userId,
        roleId: (await roleByKey('manager', DEPOT)).id,
      });
      await givePin(manager.userId, PIN, SHOP);
      expect(
        await stepUp.pinStatus({ scope: DEPOT, userId: manager.userId }),
      ).toEqual({ isSet: false, version: 0, setAt: null });
      await givePin(manager.userId, OTHER_PIN, DEPOT);
      expect((await storedPin(there.id, DEPOT))?.hash).toBe(
        `test-hash:${there.id}:${OTHER_PIN}`,
      );
      expect((await storedPin(manager.membershipId))?.hash).toBe(
        `test-hash:${manager.membershipId}:${PIN}`,
      );
    });

    it('is recorded without the PIN or its hash', async () => {
      await givePin(manager.userId);
      await stepUp.setPin({
        scope: SHOP,
        userId: manager.userId,
        pin: OTHER_PIN,
        currentPin: PIN,
        signedInAt: START,
      });
      await stepUp.removePin({ scope: SHOP, userId: manager.userId });
      expect(audit.events).toEqual([
        {
          scope: SHOP,
          actorUserId: manager.userId,
          action: 'create',
          entityType: 'core.member_pin',
          entityId: manager.membershipId,
          details: { version: 1 },
        },
        {
          scope: SHOP,
          actorUserId: manager.userId,
          action: 'update',
          entityType: 'core.member_pin',
          entityId: manager.membershipId,
          details: { version: 2 },
        },
        {
          scope: SHOP,
          actorUserId: manager.userId,
          action: 'delete',
          entityType: 'core.member_pin',
          entityId: manager.membershipId,
          details: {},
        },
      ]);
      const written = JSON.stringify(audit.events);
      expect(written).not.toContain(PIN);
      expect(written).not.toContain(OTHER_PIN);
      expect(written).not.toContain('test-hash');
    });
  });

  describe('removing a PIN', () => {
    it('stops the person approving, and can be done twice', async () => {
      await givePin(manager.userId);
      await stepUp.removePin({ scope: SHOP, userId: manager.userId });
      await stepUp.removePin({ scope: SHOP, userId: manager.userId });
      expect(
        await stepUp.pinStatus({ scope: SHOP, userId: manager.userId }),
      ).toEqual({ isSet: false, version: 0, setAt: null });
      expect(await codeOf(() => approve(manager.userId, PIN))).toBe(
        IDENTITY_ERRORS.STEP_UP_NOT_ALLOWED,
      );
      expect(
        audit.events.filter((event) => event.action === 'delete'),
      ).toHaveLength(1);
    });

    it('is refused to someone who is not a member', async () => {
      const stranger = await person('Sam Stranger');
      expect(
        await codeOf(() => stepUp.removePin({ scope: SHOP, userId: stranger })),
      ).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
    });
  });

  describe('listing who can approve', () => {
    it('lists active members who hold the permission and have a PIN, not the one asking', async () => {
      const second = await member('Musa Manager', 'manager');
      await givePin(owner);
      await givePin(manager.userId, OTHER_PIN);
      // `second` has no PIN; the cashier has one and no permission.
      await givePin(cashier.userId);
      const list = () =>
        stepUp.listApprovers({
          scope: SHOP,
          requestedBy: cashier.userId,
          permission: VOID,
        });
      expect(await list()).toEqual([
        { userId: owner, membershipId: expect.any(String), name: 'Ada Owner' },
        {
          userId: manager.userId,
          membershipId: manager.membershipId,
          name: 'Mina Manager',
        },
      ]);
      await givePin(second.userId);
      expect((await list()).map((approver) => approver.name)).toEqual([
        'Ada Owner',
        'Mina Manager',
        'Musa Manager',
      ]);
      // The manager asking does not see themselves.
      expect(
        (
          await stepUp.listApprovers({
            scope: SHOP,
            requestedBy: manager.userId,
            permission: VOID,
          })
        ).map((approver) => approver.name),
      ).toEqual(['Ada Owner', 'Musa Manager']);
    });

    it('leaves out those suspended, limited to another branch, or without the product', async () => {
      const here = await member('Bea Branch', 'manager', [BRANCH_1]);
      await givePin(manager.userId);
      await givePin(here.userId);
      const names = async (branchId?: string) =>
        (
          await stepUp.listApprovers({
            scope: SHOP,
            requestedBy: cashier.userId,
            permission: VOID,
            branchId,
          })
        ).map((approver) => approver.name);
      expect(await names()).toEqual(['Mina Manager', 'Bea Branch']);
      expect(await names(BRANCH_1)).toEqual(['Mina Manager', 'Bea Branch']);
      expect(await names(BRANCH_2)).toEqual(['Mina Manager']);
      await access.suspendMember({
        ...as(owner),
        membershipId: manager.membershipId,
      });
      expect(await names()).toEqual(['Bea Branch']);
      // Without the sales product, nobody holds a sales permission.
      entitlements.set(SHOP, ['pos']);
      expect(await names()).toEqual([]);
    });

    it('is empty for something that is not a permission, and refused to a stranger', async () => {
      await givePin(manager.userId);
      expect(
        await stepUp.listApprovers({
          scope: SHOP,
          requestedBy: cashier.userId,
          permission: 'invoices:everything',
        }),
      ).toEqual([]);
      const stranger = await person('Sam Stranger');
      expect(
        await codeOf(() =>
          stepUp.listApprovers({
            scope: SHOP,
            requestedBy: stranger,
            permission: VOID,
          }),
        ),
      ).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
    });
  });

  describe('approving', () => {
    beforeEach(async () => {
      await givePin(manager.userId);
      audit.events.length = 0;
      clock.advance(60 * MINUTE);
    });

    it('returns who approved what, where, and on which device', async () => {
      expect(
        await approve(manager.userId, PIN, { branchId: BRANCH_1 }),
      ).toEqual({
        approverUserId: manager.userId,
        approverMembershipId: manager.membershipId,
        requestedBy: cashier.userId,
        permission: VOID,
        branchId: BRANCH_1,
        deviceId: TILL,
        approvedAt: '2026-11-28T10:00:00.000Z',
      });
    });

    it('records the approval as the approver’s, without the PIN', async () => {
      await approve(manager.userId, PIN);
      expect(audit.events).toEqual([
        {
          scope: SHOP,
          actorUserId: manager.userId,
          action: 'create',
          entityType: 'core.step_up',
          entityId: manager.membershipId,
          details: {
            change: 'approve',
            permission: VOID,
            branchId: null,
            deviceId: TILL,
            requestedBy: cashier.userId,
          },
        },
      ]);
      expect(JSON.stringify(audit.events)).not.toContain(PIN);
    });

    it('says how many tries are left after a wrong PIN, and records nothing yet', async () => {
      const wrong = await failure(() => approve(manager.userId, WRONG_PIN));
      expect(wrong.code).toBe(IDENTITY_ERRORS.PIN_INVALID);
      expect(wrong.details).toEqual({ attemptsLeft: 4 });
      expect(wrong.message).not.toContain(WRONG_PIN);
      expect(audit.events).toEqual([]);
      expect((await attemptsOf('device', TILL)).count).toBe(1);
      expect((await attemptsOf('member', manager.membershipId)).count).toBe(1);
    });

    it('counts a PIN of the wrong shape as a wrong PIN', async () => {
      for (const pin of ['', '4829', '48291x', '4829150']) {
        expect(await codeOf(() => approve(manager.userId, pin))).toBe(
          IDENTITY_ERRORS.PIN_INVALID,
        );
      }
      expect((await attemptsOf('device', TILL)).count).toBe(4);
    });

    it('forgets the wrong tries after a right PIN', async () => {
      await failure(() => approve(manager.userId, WRONG_PIN));
      await failure(() => approve(manager.userId, WRONG_PIN));
      await approve(manager.userId, PIN);
      expect(await attemptsOf('device', TILL)).toEqual(NO_PASSWORD_ATTEMPTS);
      expect(await attemptsOf('member', manager.membershipId)).toEqual(
        NO_PASSWORD_ATTEMPTS,
      );
      const wrong = await failure(() => approve(manager.userId, WRONG_PIN));
      expect(wrong.details).toEqual({ attemptsLeft: 4 });
    });

    it('locks the device and the approver after five wrong PINs, and records it', async () => {
      for (let n = 0; n < 5; n += 1) {
        await failure(() => approve(manager.userId, WRONG_PIN));
      }
      const lockedOut = await failure(() => approve(manager.userId, PIN));
      expect(lockedOut.code).toBe(IDENTITY_ERRORS.PIN_LOCKED);
      expect(lockedOut.details).toEqual({ retryAfterSeconds: 900 });
      // Recorded against the person at the till, not the approver.
      expect(stepUpEvents()).toEqual([
        {
          scope: SHOP,
          actorUserId: cashier.userId,
          action: 'update',
          entityType: 'core.step_up',
          entityId: manager.membershipId,
          details: {
            change: 'locked',
            permission: VOID,
            branchId: null,
            deviceId: TILL,
            requestedBy: cashier.userId,
          },
        },
      ]);
      // A locked try is not counted again, so the lock does not stretch.
      clock.advance(14 * MINUTE);
      await failure(() => approve(manager.userId, PIN));
      clock.advance(MINUTE);
      expect((await approve(manager.userId, PIN)).approverUserId).toBe(
        manager.userId,
      );
    });

    it('follows the approver to another till, and holds the till against another approver', async () => {
      await givePin(owner, OTHER_PIN);
      for (let n = 0; n < 5; n += 1) {
        await failure(() => approve(manager.userId, WRONG_PIN));
      }
      expect(
        await codeOf(() =>
          approve(manager.userId, PIN, { deviceId: 'till-2' }),
        ),
      ).toBe(IDENTITY_ERRORS.PIN_LOCKED);
      expect(await codeOf(() => approve(owner, OTHER_PIN))).toBe(
        IDENTITY_ERRORS.PIN_LOCKED,
      );
      // The owner, on a till nobody has been guessing on, is not affected.
      expect(
        (await approve(owner, OTHER_PIN, { deviceId: 'till-2' }))
          .approverUserId,
      ).toBe(owner);
      // A locked try on till-2 was not counted there.
      expect((await attemptsOf('device', 'till-2')).count).toBe(0);
    });

    it('cannot be spread over tills to get more guesses at one PIN', async () => {
      for (let n = 0; n < 5; n += 1) {
        await failure(() =>
          approve(manager.userId, WRONG_PIN, { deviceId: `till-${n}` }),
        );
      }
      expect(
        await codeOf(() =>
          approve(manager.userId, PIN, { deviceId: 'till-9' }),
        ),
      ).toBe(IDENTITY_ERRORS.PIN_LOCKED);
    });

    it('keeps the count when the hasher fails after counting', async () => {
      const failing = createStepUp({
        users: people.users,
        roles: store.roles,
        memberships: store.memberships,
        pins: store.pins,
        stepUpAttempts: store.stepUpAttempts,
        unitOfWork: store.unitOfWork,
        entitlements,
        pinHasher: {
          ...insecureTestPasswordHasher,
          verify: async () => {
            throw new Error('the hasher broke');
          },
        },
        clock,
      });
      await expect(
        failing.approve({
          scope: SHOP,
          requestedBy: cashier.userId,
          deviceId: TILL,
          approverUserId: manager.userId,
          pin: PIN,
          permission: VOID,
        }),
      ).rejects.toThrow('the hasher broke');
      // The attempt was counted before the PIN was looked at.
      expect((await attemptsOf('device', TILL)).count).toBe(1);
    });

    describe('is refused, with one answer and no count, when the approver', () => {
      const expectNotAllowed = async (action: () => Promise<unknown>) => {
        expect(await codeOf(action)).toBe(IDENTITY_ERRORS.STEP_UP_NOT_ALLOWED);
        expect(await attemptsOf('device', TILL)).toEqual(NO_PASSWORD_ATTEMPTS);
        expect(audit.events).toEqual([]);
      };

      it('is the person asking', async () => {
        await givePin(cashier.userId, OTHER_PIN);
        audit.events.length = 0;
        await expectNotAllowed(() => approve(cashier.userId, OTHER_PIN));
        // Even when they hold the permission themselves.
        await expectNotAllowed(() =>
          approve(manager.userId, PIN, { requestedBy: manager.userId }),
        );
      });

      it('does not hold the permission', async () => {
        const viewer = await member('Vera Viewer', 'viewer');
        await givePin(viewer.userId, OTHER_PIN);
        audit.events.length = 0;
        await expectNotAllowed(() => approve(viewer.userId, OTHER_PIN));
        await expectNotAllowed(() =>
          approve(manager.userId, PIN, { permission: 'roles:manage' }),
        );
        await expectNotAllowed(() =>
          approve(manager.userId, PIN, { permission: 'not:a-permission' }),
        );
      });

      it('has no PIN', async () => {
        await expectNotAllowed(() => approve(owner, PIN));
      });

      it('is suspended or removed', async () => {
        await access.suspendMember({
          ...as(owner),
          membershipId: manager.membershipId,
        });
        audit.events.length = 0;
        await expectNotAllowed(() => approve(manager.userId, PIN));
        await access.removeMember({
          ...as(owner),
          membershipId: manager.membershipId,
        });
        audit.events.length = 0;
        await expectNotAllowed(() => approve(manager.userId, PIN));
      });

      it('may not work in the branch', async () => {
        await access.setMemberBranches({
          ...as(owner),
          membershipId: manager.membershipId,
          branchIds: [BRANCH_1],
        });
        audit.events.length = 0;
        await expectNotAllowed(() =>
          approve(manager.userId, PIN, { branchId: BRANCH_2 }),
        );
        expect(
          (await approve(manager.userId, PIN, { branchId: BRANCH_1 })).branchId,
        ).toBe(BRANCH_1);
      });

      it('belongs to a business without the product', async () => {
        entitlements.set(SHOP, ['pos']);
        await expectNotAllowed(() => approve(manager.userId, PIN));
      });

      it('is not a member, or does not exist', async () => {
        const stranger = await person('Sam Stranger');
        await expectNotAllowed(() => approve(stranger, PIN));
        await expectNotAllowed(() => approve(newId(), PIN));
      });
    });

    it('follows a change of role at once', async () => {
      await access.changeMemberRole({
        ...as(owner),
        membershipId: manager.membershipId,
        roleId: (await roleByKey('viewer')).id,
      });
      expect(await codeOf(() => approve(manager.userId, PIN))).toBe(
        IDENTITY_ERRORS.STEP_UP_NOT_ALLOWED,
      );
    });

    it('does not accept a PIN from before the person was removed and added again', async () => {
      await access.removeMember({
        ...as(owner),
        membershipId: manager.membershipId,
      });
      clock.advance(MINUTE);
      await access.addMember({
        ...as(owner),
        userId: manager.userId,
        roleId: (await roleByKey('manager')).id,
      });
      expect(await codeOf(() => approve(manager.userId, PIN))).toBe(
        IDENTITY_ERRORS.STEP_UP_NOT_ALLOWED,
      );
      expect(
        await stepUp.pinStatus({ scope: SHOP, userId: manager.userId }),
      ).toEqual({ isSet: false, version: 0, setAt: null });
      // They set one again, and it works.
      clock.advance(MINUTE);
      await givePin(manager.userId, OTHER_PIN);
      expect((await approve(manager.userId, OTHER_PIN)).approverUserId).toBe(
        manager.userId,
      );
    });

    it('does not accept a hash copied from another member’s row', async () => {
      await givePin(owner, OTHER_PIN);
      const ownersPin = await storedPin(
        (
          await store.unitOfWork.tenant(SHOP, () =>
            store.memberships.findByUser(owner),
          )
        )?.id as string,
      );
      // Someone with access to the table gives the manager the owner's hash.
      await store.unitOfWork.tenant(SHOP, () =>
        store.pins.save({
          membershipId: manager.membershipId,
          hash: ownersPin?.hash as string,
          version: 9,
          setAt: clock.now().toISOString(),
        }),
      );
      expect(await codeOf(() => approve(manager.userId, OTHER_PIN))).toBe(
        IDENTITY_ERRORS.PIN_INVALID,
      );
    });

    it('is refused to a requester who is not an active member', async () => {
      const stranger = await person('Sam Stranger');
      expect(
        await codeOf(() =>
          approve(manager.userId, PIN, { requestedBy: stranger }),
        ),
      ).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
      await access.suspendMember({
        ...as(owner),
        membershipId: cashier.membershipId,
      });
      expect(await codeOf(() => approve(manager.userId, PIN))).toBe(
        IDENTITY_ERRORS.ACCESS_DENIED,
      );
    });

    it('needs the device to say which device it is', async () => {
      for (const deviceId of ['', 'till 1', 'x'.repeat(65)]) {
        expect(
          await codeOf(() => approve(manager.userId, PIN, { deviceId })),
        ).toBe(IDENTITY_ERRORS.DEVICE_INVALID);
      }
    });

    it('is refused on a device that has not synced for thirty days', async () => {
      const synced = (credentialsSyncedAt: string) =>
        approve(manager.userId, PIN, { credentialsSyncedAt });
      // "Now" is 28 November 10:00; thirty days before is 29 October 10:00.
      expect((await synced('2026-10-29T10:00:00.000Z')).deviceId).toBe(TILL);
      expect(await codeOf(() => synced('2026-10-29T09:59:59.999Z'))).toBe(
        IDENTITY_ERRORS.PIN_STALE,
      );
      // Not counted as a wrong PIN.
      expect(await attemptsOf('device', TILL)).toEqual(NO_PASSWORD_ATTEMPTS);
    });

    it('does not let one business’s PIN approve in another', async () => {
      const dee = await person('Dee Depot');
      await access.provisionBusiness({ scope: DEPOT, ownerUserId: dee });
      const kofiThere = await access.addMember({
        ...as(dee, DEPOT),
        userId: cashier.userId,
        roleId: (await roleByKey('cashier', DEPOT)).id,
      });
      expect(kofiThere.status).toBe('active');
      await access.addMember({
        ...as(dee, DEPOT),
        userId: manager.userId,
        roleId: (await roleByKey('manager', DEPOT)).id,
      });
      // A manager in both, with a PIN only in the shop.
      expect(
        await codeOf(() => approve(manager.userId, PIN, { scope: DEPOT })),
      ).toBe(IDENTITY_ERRORS.STEP_UP_NOT_ALLOWED);
    });
  });
});
