import {
  NO_PASSWORD_ATTEMPTS,
  type Attempts,
  type MemberPin,
} from '@hk/core/identity/domain';
import {
  expectEqual,
  expectTrue,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import { FixedClock, isDomainError } from '@hk/platform/universal';
import { insecureTestPasswordHasher } from './in-memory';
import { createFixedEntitlements } from './in-memory-access';
import type {
  AccessUnitOfWork,
  BusinessScope,
  MembershipRepository,
  PinRepository,
  RoleRepository,
  StepUpAttemptsRepository,
  UserRepository,
} from './ports';
import { createStepUp } from './step-up';

/**
 * What every storage of PINs and PIN attempts must do, including keeping
 * businesses apart. Each adapter's test file runs these against itself.
 * Every case starts with empty storage.
 *
 * Every id and PIN here is invented.
 */
export interface StepUpStorageSubject {
  pins: PinRepository;
  stepUpAttempts: StepUpAttemptsRepository;
  unitOfWork: AccessUnitOfWork;
}

type StepUpCase = ConformanceCase<StepUpStorageSubject>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const TENANT = id(0xf001);
const A: BusinessScope = { tenantId: TENANT, businessId: id(0xb001) };
const B: BusinessScope = { tenantId: TENANT, businessId: id(0xb002) };
/** Another tenant altogether. */
const C: BusinessScope = { tenantId: id(0xf002), businessId: id(0xb003) };
const T0 = '2026-11-28T09:00:00.123Z';
const later = (minutes: number): string =>
  new Date(Date.parse(T0) + minutes * 60_000).toISOString();

const MEMBER_1 = id(0x7001);
const MEMBER_2 = id(0x7002);

const pinOf = (
  membershipId: string,
  overrides: Partial<MemberPin> = {},
): MemberPin => ({
  membershipId,
  hash: `stored-hash-of-${membershipId}`,
  version: 1,
  setAt: T0,
  ...overrides,
});

const refused = async (action: () => Promise<unknown>): Promise<boolean> => {
  try {
    await action();
  } catch {
    return true;
  }
  return false;
};

export const pinRepositoryConformance: readonly StepUpCase[] = [
  {
    name: 'a stored PIN is found by its membership, exactly',
    run: async ({ pins, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await pins.save(pinOf(MEMBER_1));
        expectEqual(
          await pins.findByMembership(MEMBER_1),
          pinOf(MEMBER_1),
          'the PIN',
        );
        expectEqual(await pins.findByMembership(MEMBER_2), null, 'no PIN');
      });
    },
  },
  {
    name: 'saving again replaces the PIN a member had',
    run: async ({ pins, unitOfWork }) => {
      const next = pinOf(MEMBER_1, {
        hash: 'another-hash',
        version: 2,
        setAt: later(5),
      });
      await unitOfWork.tenant(A, async () => {
        await pins.save(pinOf(MEMBER_1));
        await pins.save(next);
        expectEqual(await pins.findByMembership(MEMBER_1), next, 'replaced');
        expectEqual(await pins.membershipsWithPin(), [MEMBER_1], 'one row');
      });
    },
  },
  {
    name: 'the members with a PIN are listed, in order of id',
    run: async ({ pins, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        expectEqual(await pins.membershipsWithPin(), [], 'none yet');
        await pins.save(pinOf(MEMBER_2));
        await pins.save(pinOf(MEMBER_1));
        expectEqual(
          await pins.membershipsWithPin(),
          [MEMBER_1, MEMBER_2],
          'both',
        );
      });
    },
  },
  {
    name: 'a PIN is removed once',
    run: async ({ pins, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await pins.save(pinOf(MEMBER_1));
        await pins.save(pinOf(MEMBER_2));
        expectEqual(await pins.remove(MEMBER_1), true, 'removed');
        expectEqual(await pins.remove(MEMBER_1), false, 'already gone');
        expectEqual(await pins.findByMembership(MEMBER_1), null, 'gone');
        expectEqual(
          await pins.findByMembership(MEMBER_2),
          pinOf(MEMBER_2),
          'the other stays',
        );
      });
    },
  },
  {
    name: 'one business cannot see, replace or remove another’s PINs',
    run: async ({ pins, unitOfWork }) => {
      await unitOfWork.tenant(A, () => pins.save(pinOf(MEMBER_1)));
      for (const other of [B, C]) {
        await unitOfWork.tenant(other, async () => {
          expectEqual(await pins.findByMembership(MEMBER_1), null, 'by id');
          expectEqual(await pins.membershipsWithPin(), [], 'listed');
          expectEqual(await pins.remove(MEMBER_1), false, 'removed');
        });
      }
      expectEqual(
        await unitOfWork.tenant(A, () => pins.findByMembership(MEMBER_1)),
        pinOf(MEMBER_1),
        'untouched',
      );
    },
  },
  {
    name: 'PINs cannot be reached outside a business',
    run: async ({ pins, unitOfWork }) => {
      await unitOfWork.tenant(A, () => pins.save(pinOf(MEMBER_1)));
      expectTrue(
        await refused(() =>
          unitOfWork.system(() => pins.findByMembership(MEMBER_1)),
        ),
        'read in a system unit of work',
      );
      expectTrue(
        await refused(() => pins.findByMembership(MEMBER_1)),
        'read with no unit of work',
      );
      expectTrue(
        await refused(() =>
          unitOfWork.system(() => pins.save(pinOf(MEMBER_2))),
        ),
        'written in a system unit of work',
      );
    },
  },
  {
    name: 'a failed unit of work leaves no PIN behind',
    run: async ({ pins, unitOfWork }) => {
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, async () => {
            await pins.save(pinOf(MEMBER_1));
            throw new Error('the rest of the work failed');
          }),
        ),
        'the unit of work failed',
      );
      expectEqual(
        await unitOfWork.tenant(A, () => pins.findByMembership(MEMBER_1)),
        null,
        'rolled back',
      );
    },
  },
];

const DEVICE = { kind: 'device', id: 'till-1' } as const;
const OTHER_DEVICE = { kind: 'device', id: 'till-2' } as const;
const MEMBER = { kind: 'member', id: MEMBER_1 } as const;

const counted = (
  count: number,
  overrides: Partial<Attempts> = {},
): Attempts => ({
  count,
  lastAttemptAt: later(count),
  lockedUntil: null,
  ...overrides,
});

export const stepUpAttemptsConformance: readonly StepUpCase[] = [
  {
    name: 'a count that was never saved reads as no attempts',
    run: async ({ stepUpAttempts, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        expectEqual(
          await stepUpAttempts.read(DEVICE),
          NO_PASSWORD_ATTEMPTS,
          'a device',
        );
        expectEqual(
          await stepUpAttempts.read(MEMBER),
          NO_PASSWORD_ATTEMPTS,
          'an approver',
        );
      });
    },
  },
  {
    name: 'a saved count is read back exactly, and saving again replaces it',
    run: async ({ stepUpAttempts, unitOfWork }) => {
      const lockedCount = counted(5, { lockedUntil: later(20) });
      await unitOfWork.tenant(A, async () => {
        await stepUpAttempts.save(DEVICE, counted(1));
        expectEqual(await stepUpAttempts.read(DEVICE), counted(1), 'first');
        await stepUpAttempts.save(DEVICE, lockedCount);
        expectEqual(await stepUpAttempts.read(DEVICE), lockedCount, 'second');
      });
    },
  },
  {
    name: 'devices and approvers are counted apart, even with the same id',
    run: async ({ stepUpAttempts, unitOfWork }) => {
      const sameId = { kind: 'member', id: DEVICE.id } as const;
      await unitOfWork.tenant(A, async () => {
        await stepUpAttempts.save(DEVICE, counted(1));
        await stepUpAttempts.save(OTHER_DEVICE, counted(2));
        await stepUpAttempts.save(sameId, counted(3));
        expectEqual(await stepUpAttempts.read(DEVICE), counted(1), 'device');
        expectEqual(
          await stepUpAttempts.read(OTHER_DEVICE),
          counted(2),
          'the other device',
        );
        expectEqual(await stepUpAttempts.read(sameId), counted(3), 'member');
      });
    },
  },
  {
    name: 'clearing forgets one count and no other',
    run: async ({ stepUpAttempts, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await stepUpAttempts.save(DEVICE, counted(2));
        await stepUpAttempts.save(MEMBER, counted(3));
        await stepUpAttempts.clear(DEVICE);
        // Clearing what is not there is fine.
        await stepUpAttempts.clear(DEVICE);
        expectEqual(
          await stepUpAttempts.read(DEVICE),
          NO_PASSWORD_ATTEMPTS,
          'cleared',
        );
        expectEqual(await stepUpAttempts.read(MEMBER), counted(3), 'kept');
      });
    },
  },
  {
    name: 'one business’s counts are not another’s',
    run: async ({ stepUpAttempts, unitOfWork }) => {
      await unitOfWork.tenant(A, () => stepUpAttempts.save(DEVICE, counted(4)));
      for (const other of [B, C]) {
        await unitOfWork.tenant(other, async () => {
          expectEqual(
            await stepUpAttempts.read(DEVICE),
            NO_PASSWORD_ATTEMPTS,
            'not seen',
          );
          await stepUpAttempts.clear(DEVICE);
        });
      }
      expectEqual(
        await unitOfWork.tenant(A, () => stepUpAttempts.read(DEVICE)),
        counted(4),
        'untouched',
      );
    },
  },
  {
    name: 'counts cannot be reached outside a business',
    run: async ({ stepUpAttempts, unitOfWork }) => {
      expectTrue(
        await refused(() =>
          unitOfWork.system(() => stepUpAttempts.read(DEVICE)),
        ),
        'read in a system unit of work',
      );
      expectTrue(
        await refused(() => stepUpAttempts.save(DEVICE, counted(1))),
        'written with no unit of work',
      );
    },
  },
  {
    name: 'a count saved in a unit of work that fails is not kept',
    run: async ({ stepUpAttempts, unitOfWork }) => {
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, async () => {
            await stepUpAttempts.save(DEVICE, counted(1));
            throw new Error('the rest of the work failed');
          }),
        ),
        'the unit of work failed',
      );
      expectEqual(
        await unitOfWork.tenant(A, () => stepUpAttempts.read(DEVICE)),
        NO_PASSWORD_ATTEMPTS,
        'rolled back',
      );
    },
  },
];

// ── The same story, on every storage ────────────────────────────────────────

/** Everything the step-up use cases need from storage. */
export interface StepUpParitySubject extends StepUpStorageSubject {
  users: UserRepository;
  roles: RoleRepository;
  memberships: MembershipRepository;
}

const outcome = async (action: () => Promise<unknown>): Promise<unknown> => {
  try {
    return await action();
  } catch (error) {
    if (isDomainError(error)) {
      return { error: error.code, details: error.details };
    }
    throw error;
  }
};

const SHOP = A;
const MANAGER_ROLE = id(0x6001);
const CASHIER_ROLE = id(0x6002);
const CASHIER = { user: id(0xa1), membership: id(0x7011) };
const MANAGER = { user: id(0xa2), membership: id(0x7012) };
const SUPERVISOR = { user: id(0xa3), membership: id(0x7013) };
const BRANCH_1 = id(0xbb01);
const BRANCH_2 = id(0xbb02);
// Made up for this scenario.
const MANAGER_PIN = '482915';
const SUPERVISOR_PIN = '730164';

/**
 * A scripted evening at a till, run against whatever storage it is given.
 * `approve`, `listApprovers` and `pinStatus` are declared `offline: true`,
 * so they must behave the same on a device's storage as on the server's:
 * every adapter's test runs this and compares the result with
 * STEP_UP_PARITY_TRANSCRIPT.
 */
export const runStepUpParityScenario = async (
  subject: StepUpParitySubject,
): Promise<unknown[]> => {
  const { users, roles, memberships, unitOfWork } = subject;
  const clock = new FixedClock('2026-11-28T18:00:00.000Z');
  const stepUp = createStepUp({
    ...subject,
    entitlements: createFixedEntitlements(['sales', 'pos']),
    pinHasher: insecureTestPasswordHasher,
    clock,
  });

  await unitOfWork.system(async () => {
    for (const [person, name, phone] of [
      [CASHIER, 'Kofi Cashier', '+237600000001'],
      [MANAGER, 'Mina Manager', '+237600000002'],
      [SUPERVISOR, 'Sena Supervisor', '+237600000003'],
    ] as const) {
      await users.create({
        id: person.user,
        name,
        locale: 'en',
        identifiers: [{ kind: 'phone', value: phone }],
        passwordHash: null,
        createdAt: T0,
      });
    }
  });
  await unitOfWork.tenant(SHOP, async () => {
    await roles.create({
      id: MANAGER_ROLE,
      key: null,
      name: 'Floor manager',
      permissions: ['invoices:void', 'invoices:view'],
      requiresStrongFactor: false,
      version: 1,
    });
    await roles.create({
      id: CASHIER_ROLE,
      key: null,
      name: 'Till',
      permissions: ['invoices:view'],
      requiresStrongFactor: false,
      version: 1,
    });
    for (const [person, roleId, branchIds] of [
      [CASHIER, CASHIER_ROLE, null],
      [MANAGER, MANAGER_ROLE, null],
      [SUPERVISOR, MANAGER_ROLE, [BRANCH_1]],
    ] as const) {
      await memberships.create({
        id: person.membership,
        userId: person.user,
        roleId,
        branchIds,
        status: 'active',
        joinedAt: T0,
        version: 1,
      });
    }
  });

  const transcript: unknown[] = [];
  const say = async (what: string, action: () => Promise<unknown>) => {
    transcript.push([what, await outcome(action)]);
  };
  const asking = {
    scope: SHOP,
    requestedBy: CASHIER.user,
    permission: 'invoices:void',
  };
  const approveAs = (
    approver: { user: string },
    pin: string,
    extra: {
      deviceId?: string;
      branchId?: string;
      credentialsSyncedAt?: string;
    } = {},
  ) =>
    stepUp.approve({
      ...asking,
      deviceId: 'till-1',
      approverUserId: approver.user,
      pin,
      ...extra,
    });

  await say('nobody can approve before anyone has a PIN', () =>
    stepUp.listApprovers(asking),
  );
  await say('the manager sets a PIN', () =>
    stepUp.setPin({
      scope: SHOP,
      userId: MANAGER.user,
      pin: MANAGER_PIN,
      signedInAt: clock.now().toISOString(),
    }),
  );
  clock.advance(60_000);
  await say('the supervisor sets a PIN', () =>
    stepUp.setPin({
      scope: SHOP,
      userId: SUPERVISOR.user,
      pin: SUPERVISOR_PIN,
      signedInAt: clock.now().toISOString(),
    }),
  );
  await say('the manager’s PIN status', () =>
    stepUp.pinStatus({ scope: SHOP, userId: MANAGER.user }),
  );
  await say('who can approve a void anywhere', () =>
    stepUp.listApprovers(asking),
  );
  await say('who can approve a void in branch 2', () =>
    stepUp.listApprovers({ ...asking, branchId: BRANCH_2 }),
  );
  clock.advance(60_000);
  await say('the manager approves', () => approveAs(MANAGER, MANAGER_PIN));
  await say('the supervisor cannot approve in branch 2', () =>
    approveAs(SUPERVISOR, SUPERVISOR_PIN, { branchId: BRANCH_2 }),
  );
  await say('the supervisor approves in branch 1', () =>
    approveAs(SUPERVISOR, SUPERVISOR_PIN, { branchId: BRANCH_1 }),
  );
  await say('the cashier cannot approve their own request', () =>
    approveAs(CASHIER, MANAGER_PIN),
  );
  await say('a device that has not synced for a month is refused', () =>
    approveAs(MANAGER, MANAGER_PIN, {
      credentialsSyncedAt: '2026-10-01T00:00:00.000Z',
    }),
  );
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    clock.advance(1000);
    await say(`wrong PIN, attempt ${attempt}`, () =>
      approveAs(MANAGER, '000001'),
    );
  }
  clock.advance(1000);
  await say('the right PIN is refused while locked', () =>
    approveAs(MANAGER, MANAGER_PIN),
  );
  await say('the manager is locked on another till too', () =>
    approveAs(MANAGER, MANAGER_PIN, { deviceId: 'till-2' }),
  );
  await say('the till is locked for the supervisor too', () =>
    approveAs(SUPERVISOR, SUPERVISOR_PIN, { branchId: BRANCH_1 }),
  );
  await say('the supervisor can still approve on another till', () =>
    approveAs(SUPERVISOR, SUPERVISOR_PIN, {
      deviceId: 'till-2',
      branchId: BRANCH_1,
    }),
  );
  clock.advance(15 * 60_000);
  await say('after fifteen minutes the manager approves again', () =>
    approveAs(MANAGER, MANAGER_PIN),
  );
  return transcript;
};

const approvalBy = (
  approver: { user: string; membership: string },
  approvedAt: string,
  overrides: { branchId?: string; deviceId?: string } = {},
) => ({
  approverUserId: approver.user,
  approverMembershipId: approver.membership,
  requestedBy: CASHIER.user,
  permission: 'invoices:void',
  branchId: overrides.branchId ?? null,
  deviceId: overrides.deviceId ?? 'till-1',
  approvedAt,
});

const NOT_ALLOWED = { error: 'IDENTITY_STEP_UP_NOT_ALLOWED', details: {} };
const lockedFor = (retryAfterSeconds: number) => ({
  error: 'IDENTITY_PIN_LOCKED',
  details: { retryAfterSeconds },
});
const wrongWith = (attemptsLeft: number) => ({
  error: 'IDENTITY_PIN_INVALID',
  details: { attemptsLeft },
});

/** What runStepUpParityScenario must return, on every storage. */
export const STEP_UP_PARITY_TRANSCRIPT: readonly unknown[] = [
  ['nobody can approve before anyone has a PIN', []],
  [
    'the manager sets a PIN',
    { isSet: true, version: 1, setAt: '2026-11-28T18:00:00.000Z' },
  ],
  [
    'the supervisor sets a PIN',
    { isSet: true, version: 1, setAt: '2026-11-28T18:01:00.000Z' },
  ],
  [
    'the manager’s PIN status',
    { isSet: true, version: 1, setAt: '2026-11-28T18:00:00.000Z' },
  ],
  [
    'who can approve a void anywhere',
    [
      {
        userId: MANAGER.user,
        membershipId: MANAGER.membership,
        name: 'Mina Manager',
      },
      {
        userId: SUPERVISOR.user,
        membershipId: SUPERVISOR.membership,
        name: 'Sena Supervisor',
      },
    ],
  ],
  [
    'who can approve a void in branch 2',
    [
      {
        userId: MANAGER.user,
        membershipId: MANAGER.membership,
        name: 'Mina Manager',
      },
    ],
  ],
  ['the manager approves', approvalBy(MANAGER, '2026-11-28T18:02:00.000Z')],
  ['the supervisor cannot approve in branch 2', NOT_ALLOWED],
  [
    'the supervisor approves in branch 1',
    approvalBy(SUPERVISOR, '2026-11-28T18:02:00.000Z', { branchId: BRANCH_1 }),
  ],
  ['the cashier cannot approve their own request', NOT_ALLOWED],
  [
    'a device that has not synced for a month is refused',
    { error: 'IDENTITY_PIN_STALE', details: {} },
  ],
  ['wrong PIN, attempt 1', wrongWith(4)],
  ['wrong PIN, attempt 2', wrongWith(3)],
  ['wrong PIN, attempt 3', wrongWith(2)],
  ['wrong PIN, attempt 4', wrongWith(1)],
  ['wrong PIN, attempt 5', wrongWith(0)],
  ['the right PIN is refused while locked', lockedFor(899)],
  ['the manager is locked on another till too', lockedFor(899)],
  ['the till is locked for the supervisor too', lockedFor(899)],
  [
    'the supervisor can still approve on another till',
    approvalBy(SUPERVISOR, '2026-11-28T18:02:06.000Z', {
      deviceId: 'till-2',
      branchId: BRANCH_1,
    }),
  ],
  [
    'after fifteen minutes the manager approves again',
    approvalBy(MANAGER, '2026-11-28T18:17:06.000Z'),
  ],
];
