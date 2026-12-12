import { CORE_PUBLIC_ROUTES } from './gateway';
import {
  CORE_MEMBER_ROUTES,
  MEMBERS_PREFIX,
  changeMemberRoleRequest,
  setMemberBranchesRequest,
} from './members';

const ID = '018f2c3a-7b1e-7000-8000-000000000001';

describe('the routes of the members of a business (ADR 0097)', () => {
  it('are all under /members, which needs a business', () => {
    for (const route of Object.values(CORE_MEMBER_ROUTES)) {
      expect(`${route}/`.startsWith(`${MEMBERS_PREFIX}/`)).toBe(true);
    }
    expect(CORE_PUBLIC_ROUTES).toContainEqual({
      prefix: MEMBERS_PREFIX,
      kind: 'business',
    });
  });
});

describe('the requests', () => {
  it('to set branches take a list, or null said outright for every branch', () => {
    for (const body of [{ branchIds: [ID] }, { branchIds: null }]) {
      expect(setMemberBranchesRequest.parse(body)).toEqual(body);
    }
  });

  it.each([
    ['nothing, which is not every branch', {}],
    ['no branch at all, which is a suspension', { branchIds: [] }],
    ['a branch that is not an id', { branchIds: ['douala'] }],
    ['something more', { branchIds: null, roleId: ID }],
  ])('to set branches are refused with %s', (_label, body) => {
    expect(setMemberBranchesRequest.safeParse(body).success).toBe(false);
  });

  it('to change a role take the role and nothing else', () => {
    expect(changeMemberRoleRequest.parse({ roleId: ID })).toEqual({
      roleId: ID,
    });
    expect(
      changeMemberRoleRequest.safeParse({ roleId: ID, status: 'active' })
        .success,
    ).toBe(false);
  });
});
