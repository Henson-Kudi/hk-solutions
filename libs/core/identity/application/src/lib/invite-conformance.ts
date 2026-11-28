import { IDENTITY_ERRORS, type Invite } from '@hk/core/identity/domain';
import {
  expectEqual,
  expectTrue,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import type {
  AccessUnitOfWork,
  BusinessScope,
  InvitePointer,
  InviteRepository,
  InviteTokenDirectory,
} from './ports';

/**
 * What every invite storage must do, including keeping businesses apart.
 * Each adapter's test file runs these against itself. Every case starts
 * with empty storage.
 *
 * Every phone number, email and id here is invented.
 */
export interface InviteStorageSubject {
  invites: InviteRepository;
  inviteTokens: InviteTokenDirectory;
  unitOfWork: AccessUnitOfWork;
}

type InviteCase = ConformanceCase<InviteStorageSubject>;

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
const WEEK = 7 * 24 * 60;

const inviteOf = (n: number, overrides: Partial<Invite> = {}): Invite => ({
  id: id(0x8000 + n),
  identifier: {
    kind: 'phone',
    value: `+2376000000${String(n).padStart(2, '0')}`,
  },
  roleId: id(0x6001),
  branchIds: null,
  status: 'pending',
  invitedBy: id(0xa1),
  tokenHash: `hash-${n}`,
  createdAt: later(n),
  expiresAt: later(n + WEEK),
  lastSentAt: later(n),
  sendCount: 1,
  acceptedBy: null,
  acceptedAt: null,
  version: 1,
  ...overrides,
});

const pointerOf = (
  n: number,
  scope: BusinessScope,
  overrides: Partial<InvitePointer> = {},
): InvitePointer => ({
  tokenHash: `hash-${n}`,
  tenantId: scope.tenantId,
  businessId: scope.businessId,
  inviteId: id(0x8000 + n),
  ...overrides,
});

const rejectionCode = async (
  action: () => Promise<unknown>,
): Promise<string | undefined> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `threw: ${String(error)}`;
  }
  return undefined;
};

const refused = async (action: () => Promise<unknown>): Promise<boolean> => {
  try {
    await action();
  } catch {
    return true;
  }
  return false;
};

export const inviteRepositoryConformance: readonly InviteCase[] = [
  {
    name: 'a stored invite is found by id, exactly',
    run: async ({ invites, unitOfWork }) => {
      const full = inviteOf(1, {
        identifier: { kind: 'email', value: 'cy@example.test' },
        branchIds: [id(0xbb01), id(0xbb02)],
      });
      const used = inviteOf(2, {
        status: 'accepted',
        acceptedBy: id(0xa2),
        acceptedAt: later(30),
        lastSentAt: null,
        sendCount: 3,
      });
      await unitOfWork.tenant(A, async () => {
        await invites.create(full);
        await invites.create(used);
        expectEqual(await invites.findById(full.id), full, 'an email invite');
        expectEqual(await invites.findById(used.id), used, 'an accepted one');
        expectEqual(await invites.findById(id(0x8999)), null, 'unknown');
      });
    },
  },
  {
    name: 'a business has one pending invite per identifier, and may invite again once it is settled',
    run: async ({ invites, unitOfWork }) => {
      const first = inviteOf(1);
      await unitOfWork.tenant(A, () => invites.create(first));
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () =>
            invites.create(inviteOf(2, { identifier: first.identifier })),
          ),
        ),
        IDENTITY_ERRORS.INVITE_EXISTS,
        'a second pending invite to the same number',
      );
      await unitOfWork.tenant(A, async () => {
        // The same text as an email is another identifier.
        await invites.create(
          inviteOf(3, {
            identifier: { kind: 'email', value: first.identifier.value },
          }),
        );
        await invites.update({ ...first, status: 'cancelled' });
        await invites.create(inviteOf(4, { identifier: first.identifier }));
        expectEqual(
          (await invites.findPendingFor(first.identifier))?.id,
          inviteOf(4).id,
          'the pending one',
        );
      });
      // Another business may invite the same person.
      await unitOfWork.tenant(B, () =>
        invites.create(inviteOf(5, { identifier: first.identifier })),
      );
    },
  },
  {
    name: 'the pending invite for an identifier is found, expired or not, and no other',
    run: async ({ invites, unitOfWork }) => {
      const expired = inviteOf(1, { expiresAt: later(2) });
      await unitOfWork.tenant(A, async () => {
        await invites.create(expired);
        await invites.create(inviteOf(2, { status: 'cancelled' }));
        expectEqual(
          await invites.findPendingFor(expired.identifier),
          expired,
          'pending, though expired',
        );
        expectEqual(
          await invites.findPendingFor(inviteOf(2).identifier),
          null,
          'cancelled',
        );
        expectEqual(
          await invites.findPendingFor({
            kind: 'email',
            value: expired.identifier.value,
          }),
          null,
          'the other kind',
        );
      });
    },
  },
  {
    name: 'invites are listed newest first, whatever their status',
    run: async ({ invites, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        // Ids are given against the order of the dates on purpose.
        await invites.create(inviteOf(3, { createdAt: later(1) }));
        await invites.create(
          inviteOf(1, { createdAt: later(3), status: 'cancelled' }),
        );
        await invites.create(inviteOf(2, { createdAt: later(2) }));
        expectEqual(
          (await invites.list()).map((invite) => invite.id),
          [inviteOf(1).id, inviteOf(2).id, inviteOf(3).id],
          'newest first',
        );
      });
    },
  },
  {
    name: 'waiting invites are counted: pending and not expired',
    run: async ({ invites, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await invites.create(inviteOf(1, { expiresAt: later(100) }));
        await invites.create(inviteOf(2, { expiresAt: later(200) }));
        await invites.create(
          inviteOf(3, { expiresAt: later(200), status: 'cancelled' }),
        );
        await invites.create(
          inviteOf(4, {
            expiresAt: later(200),
            status: 'accepted',
            acceptedBy: id(0xa2),
            acceptedAt: later(5),
          }),
        );
        expectEqual(await invites.countWaiting(later(50)), 2, 'both live');
        // The last instant still counts.
        expectEqual(await invites.countWaiting(later(100)), 2, 'at the edge');
        expectEqual(await invites.countWaiting(later(150)), 1, 'one expired');
        expectEqual(await invites.countWaiting(later(300)), 0, 'all expired');
      });
      await unitOfWork.tenant(B, async () => {
        expectEqual(await invites.countWaiting(later(50)), 0, 'elsewhere');
      });
    },
  },
  {
    name: 'invites made since a moment are counted, whatever became of them',
    run: async ({ invites, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await invites.create(inviteOf(1, { createdAt: later(10) }));
        await invites.create(
          inviteOf(2, { createdAt: later(20), status: 'cancelled' }),
        );
        await invites.create(inviteOf(3, { createdAt: later(30) }));
        expectEqual(await invites.countCreatedSince(later(0)), 3, 'all');
        // "Since" includes the moment itself.
        expectEqual(await invites.countCreatedSince(later(20)), 2, 'at 20');
        expectEqual(await invites.countCreatedSince(later(21)), 1, 'after 20');
        expectEqual(await invites.countCreatedSince(later(31)), 0, 'none');
      });
      await unitOfWork.tenant(B, async () => {
        expectEqual(await invites.countCreatedSince(later(0)), 0, 'elsewhere');
      });
    },
  },
  {
    name: 'updating an invite moves it to the next version, and a stale copy is refused',
    run: async ({ invites, unitOfWork }) => {
      const invite = inviteOf(1);
      await unitOfWork.tenant(A, () => invites.create(invite));
      const changed = {
        ...invite,
        status: 'accepted' as const,
        acceptedBy: id(0xa2),
        acceptedAt: later(9),
        invitedBy: id(0xa3),
        tokenHash: 'hash-new',
        expiresAt: later(WEEK * 2),
        lastSentAt: null,
        sendCount: 2,
      };
      const updated = await unitOfWork.tenant(A, () => invites.update(changed));
      expectEqual(updated, { ...changed, version: 2 }, 'what update returns');
      expectEqual(
        await unitOfWork.tenant(A, () => invites.findById(invite.id)),
        { ...changed, version: 2 },
        'what is stored',
      );
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () =>
            invites.update({ ...invite, status: 'cancelled' }),
          ),
        ),
        IDENTITY_ERRORS.CHANGED_MEANWHILE,
        'a copy read before the change',
      );
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () => invites.update(inviteOf(9))),
        ),
        IDENTITY_ERRORS.CHANGED_MEANWHILE,
        'an invite that is not there',
      );
    },
  },
  {
    name: 'one business cannot see or change another’s invites',
    run: async ({ invites, unitOfWork }) => {
      const invite = inviteOf(1);
      await unitOfWork.tenant(A, () => invites.create(invite));
      for (const other of [B, C]) {
        await unitOfWork.tenant(other, async () => {
          expectEqual(await invites.findById(invite.id), null, 'by id');
          expectEqual(
            await invites.findPendingFor(invite.identifier),
            null,
            'by identifier',
          );
          expectEqual(await invites.list(), [], 'listed');
        });
        expectEqual(
          await rejectionCode(() =>
            unitOfWork.tenant(other, () =>
              invites.update({ ...invite, status: 'cancelled' }),
            ),
          ),
          IDENTITY_ERRORS.CHANGED_MEANWHILE,
          'changed from outside',
        );
      }
      expectEqual(
        await unitOfWork.tenant(A, () => invites.findById(invite.id)),
        invite,
        'untouched',
      );
    },
  },
  {
    name: 'invites cannot be reached outside a business',
    run: async ({ invites, unitOfWork }) => {
      await unitOfWork.tenant(A, () => invites.create(inviteOf(1)));
      expectTrue(
        await refused(() =>
          unitOfWork.system(() => invites.findById(inviteOf(1).id)),
        ),
        'read in a system unit of work',
      );
      expectTrue(
        await refused(() => invites.findById(inviteOf(1).id)),
        'read with no unit of work',
      );
      expectTrue(
        await refused(() =>
          unitOfWork.system(() => invites.create(inviteOf(2))),
        ),
        'written in a system unit of work',
      );
    },
  },
];

export const inviteTokenDirectoryConformance: readonly InviteCase[] = [
  {
    name: 'a pointer written inside a business is found outside any business',
    run: async ({ inviteTokens, unitOfWork }) => {
      await unitOfWork.tenant(A, () => inviteTokens.put(pointerOf(1, A)));
      await unitOfWork.system(async () => {
        expectEqual(
          await inviteTokens.find('hash-1'),
          pointerOf(1, A),
          'found',
        );
        expectEqual(await inviteTokens.find('hash-2'), null, 'another token');
      });
    },
  },
  {
    name: 'a new pointer for an invite replaces the old one, which then leads nowhere',
    run: async ({ inviteTokens, unitOfWork }) => {
      await unitOfWork.tenant(A, () => inviteTokens.put(pointerOf(1, A)));
      const next = pointerOf(1, A, { tokenHash: 'hash-1b' });
      await unitOfWork.tenant(A, () => inviteTokens.put(next));
      await unitOfWork.system(async () => {
        expectEqual(await inviteTokens.find('hash-1'), null, 'the old link');
        expectEqual(await inviteTokens.find('hash-1b'), next, 'the new link');
      });
    },
  },
  {
    name: 'one token cannot lead to two invites',
    run: async ({ inviteTokens, unitOfWork }) => {
      await unitOfWork.tenant(A, () => inviteTokens.put(pointerOf(1, A)));
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(B, () =>
            inviteTokens.put(pointerOf(2, B, { tokenHash: 'hash-1' })),
          ),
        ),
        'the same token for another invite',
      );
      expectEqual(
        await unitOfWork.system(() => inviteTokens.find('hash-1')),
        pointerOf(1, A),
        'still the first',
      );
    },
  },
  {
    name: 'a pointer is removed with its invite, by its own business only',
    run: async ({ inviteTokens, unitOfWork }) => {
      await unitOfWork.tenant(A, () => inviteTokens.put(pointerOf(1, A)));
      await unitOfWork.tenant(A, () => inviteTokens.put(pointerOf(2, A)));
      // Another business asking does nothing.
      await unitOfWork.tenant(B, () =>
        inviteTokens.removeForInvite(pointerOf(1, A).inviteId),
      );
      expectEqual(
        await unitOfWork.system(() => inviteTokens.find('hash-1')),
        pointerOf(1, A),
        'still there',
      );
      await unitOfWork.tenant(A, async () => {
        await inviteTokens.removeForInvite(pointerOf(1, A).inviteId);
        // Removing what is not there is fine.
        await inviteTokens.removeForInvite(pointerOf(1, A).inviteId);
      });
      await unitOfWork.system(async () => {
        expectEqual(await inviteTokens.find('hash-1'), null, 'removed');
        expectEqual(
          await inviteTokens.find('hash-2'),
          pointerOf(2, A),
          'the other one stays',
        );
      });
    },
  },
  {
    name: 'a pointer can only be written for the business that is open',
    run: async ({ inviteTokens, unitOfWork }) => {
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, () => inviteTokens.put(pointerOf(1, B))),
        ),
        'for another business',
      );
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, () => inviteTokens.put(pointerOf(1, C))),
        ),
        'for another tenant',
      );
      expectTrue(
        await refused(() =>
          unitOfWork.system(() => inviteTokens.put(pointerOf(1, A))),
        ),
        'outside any business',
      );
      expectEqual(
        await unitOfWork.system(() => inviteTokens.find('hash-1')),
        null,
        'nothing was written',
      );
    },
  },
  {
    name: 'a pointer is written with the unit of work, or not at all',
    run: async ({ inviteTokens, unitOfWork }) => {
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, async () => {
            await inviteTokens.put(pointerOf(1, A));
            throw new Error('the rest of the work failed');
          }),
        ),
        'the unit of work failed',
      );
      expectEqual(
        await unitOfWork.system(() => inviteTokens.find('hash-1')),
        null,
        'rolled back',
      );
    },
  },
  {
    name: 'pointers are looked up outside the businesses only',
    run: async ({ inviteTokens, unitOfWork }) => {
      await unitOfWork.tenant(A, () => inviteTokens.put(pointerOf(1, A)));
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, () => inviteTokens.find('hash-1')),
        ),
        'looked up inside a business',
      );
      expectTrue(
        await refused(() => inviteTokens.find('hash-1')),
        'looked up with no unit of work',
      );
    },
  },
];
