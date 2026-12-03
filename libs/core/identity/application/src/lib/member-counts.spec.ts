import type { Membership } from '@hk/core/identity/domain';
import { createInMemoryAccessStore } from './in-memory-access';
import { createMemberCounts } from './member-counts';
import type { BusinessScope } from './ports';

// Every id in this file is invented.

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };

const member = (n: number, status: Membership['status']): Membership => ({
  id: id(0x5000 + n),
  userId: id(0xa000 + n),
  roleId: id(0x7001),
  branchIds: null,
  status,
  joinedAt: '2026-03-15T09:00:00.000Z',
  version: 1,
});

const world = () => {
  const store = createInMemoryAccessStore();
  const counts = createMemberCounts(store);
  const add = (scope: BusinessScope, ...members: Membership[]) =>
    store.unitOfWork.tenant(scope, async () => {
      for (const each of members) await store.memberships.create(each);
    });
  return { store, counts, add };
};

describe('how many people use a business, as billing counts them', () => {
  it('counts nobody in a business with no member', async () => {
    const made = world();
    expect(await made.counts.counts(SHOP)).toEqual({ users: 0 });
  });

  it('counts the members who can enter now, and not the suspended or the removed', async () => {
    const made = world();
    await made.add(
      SHOP,
      member(1, 'active'),
      member(2, 'active'),
      member(3, 'suspended'),
      member(4, 'removed'),
    );
    expect(await made.counts.counts(SHOP)).toEqual({ users: 2 });
  });

  it('counts each business by itself', async () => {
    const made = world();
    await made.add(SHOP, member(1, 'active'), member(2, 'active'));
    await made.add(DEPOT, member(3, 'active'));
    expect(await made.counts.counts(SHOP)).toEqual({ users: 2 });
    expect(await made.counts.counts(DEPOT)).toEqual({ users: 1 });
  });

  it('answers inside a unit of work the asker has open, too', async () => {
    const made = world();
    await made.add(SHOP, member(1, 'active'));
    expect(
      await made.store.unitOfWork.tenant(SHOP, () => made.counts.counts(SHOP)),
    ).toEqual({ users: 1 });
  });
});
