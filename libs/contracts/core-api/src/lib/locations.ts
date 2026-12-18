import { z } from 'zod';

/**
 * The branches and warehouses of a business (ADR 0024, ADR 0100), under
 * /branches and /warehouses, prefixes of the `business` kind.
 *
 * Every member sees those of the branches they may work in. Changing them
 * needs `branches:manage` or `warehouses:manage`, within those branches.
 * Neither is deleted: one no longer used is archived, and can come back.
 */
export const BRANCHES_PREFIX = '/branches';
export const WAREHOUSES_PREFIX = '/warehouses';

export const CORE_BRANCH_ROUTES = {
  /** GET: the branches the person may work in. POST: opens one. */
  branches: '/branches',
  /** PATCH: its name or its code. */
  branch: '/branches/:branchId',
  /**
   * GET: how to reach it, with what it takes from the business (ADR 0115).
   * PATCH: its own address, phone or hours, with `business:update`.
   */
  details: '/branches/:branchId/details',
  /** POST: closes it. Not the main one, nor one with warehouses open. */
  archive: '/branches/:branchId/archive',
  /** POST: opens it again. */
  restore: '/branches/:branchId/restore',
} as const;

export const CORE_WAREHOUSE_ROUTES = {
  /** GET: the warehouses, of one branch if `branchId` is given. POST: adds one. */
  warehouses: '/warehouses',
  /** PATCH: its name or its code. It stays in its branch. */
  warehouse: '/warehouses/:warehouseId',
  /** POST: closes it. */
  archive: '/warehouses/:warehouseId/archive',
  /** POST: opens it again, if its branch is open. */
  restore: '/warehouses/:warehouseId/restore',
} as const;

/** 2 to 60 characters: core says so with a code of its own. */
const name = z.string().min(1).max(200);
/** 2 to 8 letters and digits, kept in capitals: it is in document numbers. */
const code = z.string().min(1).max(50);

/** In an address: "?includeArchived=true". Left out: only the open ones. */
const includeArchived = z.enum(['true', 'false']).optional();

export const listBranchesQuery = z.strictObject({ includeArchived });
export type ListBranchesQuery = z.infer<typeof listBranchesQuery>;

export const listWarehousesQuery = z.strictObject({
  branchId: z.uuid().optional(),
  includeArchived,
});
export type ListWarehousesQuery = z.infer<typeof listWarehousesQuery>;

export const createBranchRequest = z.strictObject({ name, code });
export type CreateBranchRequest = z.infer<typeof createBranchRequest>;

export const createWarehouseRequest = z.strictObject({
  /** The branch it is in, for good. */
  branchId: z.uuid(),
  name,
  code,
});
export type CreateWarehouseRequest = z.infer<typeof createWarehouseRequest>;

/** For a branch or a warehouse. What is left out stays as it is. */
export const updateLocationRequest = z
  .strictObject({ name: name.optional(), code: code.optional() })
  .refine(
    (value) => value.name !== undefined || value.code !== undefined,
    'changes nothing',
  );
export type UpdateLocationRequest = z.infer<typeof updateLocationRequest>;

const status = z.enum(['active', 'archived']);

export const branchView = z.object({
  id: z.uuid(),
  name: z.string(),
  code: z.string(),
  /** The one the business started with. It cannot be archived. */
  isMain: z.boolean(),
  status,
  /** ISO 8601. */
  createdAt: z.string(),
});
export type BranchView = z.infer<typeof branchView>;

export const branchList = z.object({ branches: z.array(branchView) });
export type BranchList = z.infer<typeof branchList>;

export const warehouseView = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  name: z.string(),
  code: z.string(),
  status,
  /** ISO 8601. */
  createdAt: z.string(),
});
export type WarehouseView = z.infer<typeof warehouseView>;

export const warehouseList = z.object({ warehouses: z.array(warehouseView) });
export type WarehouseList = z.infer<typeof warehouseList>;
