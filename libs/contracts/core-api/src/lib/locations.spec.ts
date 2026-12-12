import { CORE_PUBLIC_ROUTES } from './gateway';
import {
  BRANCHES_PREFIX,
  CORE_BRANCH_ROUTES,
  CORE_WAREHOUSE_ROUTES,
  WAREHOUSES_PREFIX,
  createBranchRequest,
  createWarehouseRequest,
  listBranchesQuery,
  listWarehousesQuery,
  updateLocationRequest,
} from './locations';

const BRANCH = '018f0000-0000-7000-8000-00000000bb01';

describe('the routes of branches and warehouses (ADR 0100)', () => {
  it.each([
    [BRANCHES_PREFIX, CORE_BRANCH_ROUTES],
    [WAREHOUSES_PREFIX, CORE_WAREHOUSE_ROUTES],
  ])('are all under %s, which needs a business', (prefix, routes) => {
    for (const route of Object.values(routes)) {
      expect(`${route}/`.startsWith(`${prefix}/`)).toBe(true);
    }
    expect(CORE_PUBLIC_ROUTES).toContainEqual({ prefix, kind: 'business' });
  });
});

describe('the requests', () => {
  it('to open one need a name and a code, and a branch for a warehouse', () => {
    const named = { name: 'Douala', code: 'DLA' };
    expect(createBranchRequest.parse(named)).toEqual(named);
    expect(createWarehouseRequest.safeParse(named).success).toBe(false);
    const placed = { ...named, branchId: BRANCH };
    expect(createWarehouseRequest.parse(placed)).toEqual(placed);
    expect(createBranchRequest.safeParse({ name: 'Douala' }).success).toBe(
      false,
    );
  });

  it.each([
    ['nothing', {}],
    ['another branch', { name: 'Douala', branchId: BRANCH }],
    ['a status', { status: 'archived' }],
    ['being the main one', { name: 'Douala', isMain: true }],
  ])('to change one refuse %s', (_what, body) => {
    expect(updateLocationRequest.safeParse(body).success).toBe(false);
  });

  it('to list them take only what they know', () => {
    expect(listBranchesQuery.parse({})).toEqual({});
    expect(
      listWarehousesQuery.parse({ branchId: BRANCH, includeArchived: 'true' }),
    ).toEqual({ branchId: BRANCH, includeArchived: 'true' });
    for (const wrong of [{ includeArchived: 'yes' }, { page: '1' }]) {
      expect(listBranchesQuery.safeParse(wrong).success).toBe(false);
    }
    expect(listWarehousesQuery.safeParse({ branchId: 'x' }).success).toBe(
      false,
    );
  });
});
