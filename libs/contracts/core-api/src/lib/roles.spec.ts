import { ALL_PERMISSIONS } from '@hk/contracts/permissions';
import { CORE_PUBLIC_ROUTES } from './gateway';
import {
  CORE_ROLE_ROUTES,
  ROLES_PREFIX,
  createRoleRequest,
  updateRoleRequest,
} from './roles';

describe('the routes of the roles of a business (ADR 0096)', () => {
  it('are all under /roles, which needs a business', () => {
    for (const route of Object.values(CORE_ROLE_ROUTES)) {
      expect(`${route}/`.startsWith(`${ROLES_PREFIX}/`)).toBe(true);
    }
    expect(CORE_PUBLIC_ROUTES).toContainEqual({
      prefix: ROLES_PREFIX,
      kind: 'business',
    });
  });
});

describe('the requests', () => {
  it('to create a role take every permission there is', () => {
    const body = { name: 'Everything', permissions: [...ALL_PERMISSIONS] };
    expect(createRoleRequest.parse(body)).toEqual(body);
  });

  it('to change a role take any one thing alone', () => {
    for (const body of [
      { name: 'Till' },
      { permissions: [] },
      { requiresStrongFactor: false },
    ]) {
      expect(updateRoleRequest.parse(body)).toEqual(body);
    }
  });

  it.each([
    ['nothing to change', {}],
    ['only what was left out', { name: undefined }],
    ['the key of a built-in role', { name: 'Till', key: 'owner' }],
    ['permissions that are not a list', { permissions: 'roles:manage' }],
    ['a mark that is not true or false', { requiresStrongFactor: 'no' }],
  ])('to change a role are refused with %s', (_label, body) => {
    expect(updateRoleRequest.safeParse(body).success).toBe(false);
  });
});
