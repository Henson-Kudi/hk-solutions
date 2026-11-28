import {
  LOCATION_RULES,
  TENANCY_ERRORS,
  judgeBranchArchive,
  mayWorkInBranch,
  parseLocationCode,
  parseLocationName,
  type Branch,
  type LocationStatus,
  type Warehouse,
} from '@hk/core/tenancy/domain';
import type { Clock } from '@hk/platform/universal';
import { denied, enterBusiness, failure, type Actor } from './entry';
import type {
  BranchRepository,
  BusinessRepository,
  BusinessScope,
  TenancyAudit,
  TenancyUnitOfWork,
  WarehouseRepository,
} from './ports';

/**
 * Branches and warehouses: listing them, opening and closing them, and
 * checking the branch a request is for.
 *
 * None of these runs offline. A device works with the branches and
 * warehouses it received when it last synced.
 */
export const LOCATION_USE_CASES = {
  listBranches: { name: 'core.tenancy.list_branches', offline: false },
  openBranch: { name: 'core.tenancy.open_branch', offline: false },
  createBranch: { name: 'core.tenancy.create_branch', offline: false },
  updateBranch: { name: 'core.tenancy.update_branch', offline: false },
  archiveBranch: { name: 'core.tenancy.archive_branch', offline: false },
  restoreBranch: { name: 'core.tenancy.restore_branch', offline: false },
  listWarehouses: { name: 'core.tenancy.list_warehouses', offline: false },
  createWarehouse: { name: 'core.tenancy.create_warehouse', offline: false },
  updateWarehouse: { name: 'core.tenancy.update_warehouse', offline: false },
  archiveWarehouse: {
    name: 'core.tenancy.archive_warehouse',
    offline: false,
  },
  restoreWarehouse: {
    name: 'core.tenancy.restore_warehouse',
    offline: false,
  },
} as const;

export interface LocationsOptions {
  businesses: BusinessRepository;
  branches: BranchRepository;
  warehouses: WarehouseRepository;
  unitOfWork: TenancyUnitOfWork;
  /** Optional: where changes are recorded. */
  audit?: TenancyAudit;
  clock: Clock;
  /** Makes ids. A UUID v7 generator in production. */
  newId: () => string;
}

/** Who is acting, in which business. Every use case here takes this. */
export interface InBusiness {
  scope: BusinessScope;
  actor: Actor;
}

export interface LocationsService {
  /**
   * The branches the person may work in: all of them, or the ones their
   * membership lists. Archived ones are left out unless asked for.
   */
  listBranches(
    input: InBusiness & { includeArchived?: boolean },
  ): Promise<Branch[]>;
  /**
   * The branch a request is for, for someone who may work in it. The
   * gateway calls this with the branch the request names. A branch that
   * does not exist, is archived, or is not one of the person's gets one
   * answer.
   */
  openBranch(input: InBusiness & { branchId: string }): Promise<Branch>;
  createBranch(
    input: InBusiness & { name: unknown; code: unknown },
  ): Promise<Branch>;
  /** Renames a branch or changes its code. Only what is given changes. */
  updateBranch(
    input: InBusiness & { branchId: string; name?: unknown; code?: unknown },
  ): Promise<Branch>;
  /** Closes a branch. Not the main one, and not one with warehouses still open. */
  archiveBranch(input: InBusiness & { branchId: string }): Promise<Branch>;
  restoreBranch(input: InBusiness & { branchId: string }): Promise<Branch>;

  /**
   * The warehouses of the branches the person may work in, or of one
   * branch. Archived ones are left out unless asked for.
   */
  listWarehouses(
    input: InBusiness & { branchId?: string | null; includeArchived?: boolean },
  ): Promise<Warehouse[]>;
  createWarehouse(
    input: InBusiness & { branchId: string; name: unknown; code: unknown },
  ): Promise<Warehouse>;
  /** Renames a warehouse or changes its code. It does not move between branches. */
  updateWarehouse(
    input: InBusiness & {
      warehouseId: string;
      name?: unknown;
      code?: unknown;
    },
  ): Promise<Warehouse>;
  archiveWarehouse(
    input: InBusiness & { warehouseId: string },
  ): Promise<Warehouse>;
  restoreWarehouse(
    input: InBusiness & { warehouseId: string },
  ): Promise<Warehouse>;
}

const branchNotFound = () =>
  failure(
    TENANCY_ERRORS.BRANCH_NOT_FOUND,
    'The branch was not found.',
    'not-found',
  );

const warehouseNotFound = () =>
  failure(
    TENANCY_ERRORS.WAREHOUSE_NOT_FOUND,
    'The warehouse was not found.',
    'not-found',
  );

const isOpen = (item: { status: LocationStatus }): boolean =>
  item.status === 'active';

export const createLocations = (
  options: LocationsOptions,
): LocationsService => {
  const { businesses, branches, warehouses, unitOfWork, audit, clock, newId } =
    options;

  const nowIso = (): string => clock.now().toISOString();

  /**
   * Runs `action` inside the business, for someone who may be in it now.
   * `needed` is the permission the action takes; the owner needs none.
   */
  const within = <T>(
    input: InBusiness,
    needed: 'branches:manage' | 'warehouses:manage' | null,
    action: () => Promise<T>,
  ): Promise<T> =>
    unitOfWork.tenant(input.scope, async () => {
      await enterBusiness(businesses, input.actor);
      if (
        needed !== null &&
        !input.actor.isOwner &&
        !input.actor.permissions.includes(needed)
      ) {
        throw denied();
      }
      return action();
    });

  const record = (
    input: InBusiness,
    action: 'create' | 'update' | 'delete',
    entityType: 'core.branch' | 'core.warehouse',
    entityId: string,
    details: Record<string, string | number | boolean | null | string[]>,
  ): Promise<void> =>
    audit
      ? audit.record(input.scope, {
          actorUserId: input.actor.userId,
          action,
          entityType,
          entityId,
          details,
        })
      : Promise.resolve();

  // ── Branches ──────────────────────────────────────────────────────────────

  const listBranches: LocationsService['listBranches'] = (input) =>
    within(input, null, async () =>
      (await branches.list()).filter(
        (branch) =>
          mayWorkInBranch(input.actor.branchIds, branch.id) &&
          (input.includeArchived === true || isOpen(branch)),
      ),
    );

  const openBranch: LocationsService['openBranch'] = (input) =>
    within(input, null, async () => {
      const branch = await branches.findById(input.branchId);
      if (
        !branch ||
        !isOpen(branch) ||
        !mayWorkInBranch(input.actor.branchIds, branch.id)
      ) {
        throw branchNotFound();
      }
      return branch;
    });

  /** Refuses a name or code another branch of the business already has. */
  const branchFree = async (
    name: string | null,
    code: string | null,
    exceptId?: string,
  ): Promise<void> => {
    const others = (await branches.list()).filter(
      (branch) => branch.id !== exceptId,
    );
    if (
      name !== null &&
      others.some((branch) => branch.name.toLowerCase() === name.toLowerCase())
    ) {
      throw failure(
        TENANCY_ERRORS.BRANCH_NAME_TAKEN,
        'The business already has a branch with this name.',
        'conflict',
      );
    }
    if (code !== null && others.some((branch) => branch.code === code)) {
      throw failure(
        TENANCY_ERRORS.BRANCH_CODE_TAKEN,
        'The business already has a branch with this code.',
        'conflict',
      );
    }
  };

  const branchRoom = async (): Promise<void> => {
    if (
      (await branches.list()).filter(isOpen).length >=
      LOCATION_RULES.maxBranchesPerBusiness
    ) {
      throw failure(
        TENANCY_ERRORS.BRANCH_LIMIT,
        'The business has as many branches as are allowed.',
        'conflict',
        { max: LOCATION_RULES.maxBranchesPerBusiness },
      );
    }
  };

  /** A branch the person may work in, open or not. */
  const ownBranch = async (actor: Actor, branchId: string): Promise<Branch> => {
    const branch = await branches.findById(branchId);
    if (!branch || !mayWorkInBranch(actor.branchIds, branch.id)) {
      throw branchNotFound();
    }
    return branch;
  };

  const createBranch: LocationsService['createBranch'] = async (input) => {
    const name = parseLocationName(input.name);
    if (!name.ok) throw name.error;
    const code = parseLocationCode(input.code);
    if (!code.ok) throw code.error;

    return within(input, 'branches:manage', async () => {
      await branchRoom();
      await branchFree(name.value, code.value);
      const branch: Branch = {
        id: newId(),
        name: name.value,
        code: code.value,
        isMain: false,
        status: 'active',
        createdAt: nowIso(),
        version: 1,
      };
      await branches.create(branch);
      await record(input, 'create', 'core.branch', branch.id, {
        code: branch.code,
      });
      return branch;
    });
  };

  const updateBranch: LocationsService['updateBranch'] = async (input) => {
    const name =
      input.name === undefined ? null : parseLocationName(input.name);
    if (name && !name.ok) throw name.error;
    const code =
      input.code === undefined ? null : parseLocationCode(input.code);
    if (code && !code.ok) throw code.error;

    return within(input, 'branches:manage', async () => {
      const branch = await ownBranch(input.actor, input.branchId);
      const next = {
        name: name?.ok ? name.value : branch.name,
        code: code?.ok ? code.value : branch.code,
      };
      const fields = (['name', 'code'] as const).filter(
        (key) => next[key] !== branch[key],
      );
      if (fields.length === 0) return branch;
      await branchFree(
        fields.includes('name') ? next.name : null,
        fields.includes('code') ? next.code : null,
        branch.id,
      );
      const updated = await branches.update({ ...branch, ...next });
      await record(input, 'update', 'core.branch', branch.id, { fields });
      return updated;
    });
  };

  const archiveBranch: LocationsService['archiveBranch'] = (input) =>
    within(input, 'branches:manage', async () => {
      const branch = await ownBranch(input.actor, input.branchId);
      // Archiving twice changes nothing.
      if (!isOpen(branch)) return branch;
      const verdict = judgeBranchArchive(
        branch,
        (await warehouses.list()).filter(
          (warehouse) => warehouse.branchId === branch.id && isOpen(warehouse),
        ).length,
      );
      if (!verdict.allowed) {
        throw verdict.reason === 'main'
          ? failure(
              TENANCY_ERRORS.BRANCH_MAIN_PROTECTED,
              'The main branch cannot be archived.',
              'forbidden',
            )
          : failure(
              TENANCY_ERRORS.BRANCH_HAS_WAREHOUSES,
              'This branch still has warehouses open. Archive them first.',
              'conflict',
            );
      }
      const updated = await branches.update({ ...branch, status: 'archived' });
      await record(input, 'update', 'core.branch', branch.id, {
        change: 'archive',
      });
      return updated;
    });

  const restoreBranch: LocationsService['restoreBranch'] = (input) =>
    within(input, 'branches:manage', async () => {
      const branch = await ownBranch(input.actor, input.branchId);
      if (isOpen(branch)) return branch;
      // Coming back takes a place, like a new branch.
      await branchRoom();
      const updated = await branches.update({ ...branch, status: 'active' });
      await record(input, 'update', 'core.branch', branch.id, {
        change: 'restore',
      });
      return updated;
    });

  // ── Warehouses ────────────────────────────────────────────────────────────

  const listWarehouses: LocationsService['listWarehouses'] = (input) =>
    within(input, null, async () =>
      (await warehouses.list()).filter(
        (warehouse) =>
          mayWorkInBranch(input.actor.branchIds, warehouse.branchId) &&
          (input.branchId === undefined ||
            input.branchId === null ||
            warehouse.branchId === input.branchId) &&
          (input.includeArchived === true || isOpen(warehouse)),
      ),
    );

  const warehouseFree = async (
    name: string | null,
    code: string | null,
    exceptId?: string,
  ): Promise<void> => {
    const others = (await warehouses.list()).filter(
      (warehouse) => warehouse.id !== exceptId,
    );
    if (
      name !== null &&
      others.some(
        (warehouse) => warehouse.name.toLowerCase() === name.toLowerCase(),
      )
    ) {
      throw failure(
        TENANCY_ERRORS.WAREHOUSE_NAME_TAKEN,
        'The business already has a warehouse with this name.',
        'conflict',
      );
    }
    if (code !== null && others.some((warehouse) => warehouse.code === code)) {
      throw failure(
        TENANCY_ERRORS.WAREHOUSE_CODE_TAKEN,
        'The business already has a warehouse with this code.',
        'conflict',
      );
    }
  };

  const warehouseRoom = async (): Promise<void> => {
    if (
      (await warehouses.list()).filter(isOpen).length >=
      LOCATION_RULES.maxWarehousesPerBusiness
    ) {
      throw failure(
        TENANCY_ERRORS.WAREHOUSE_LIMIT,
        'The business has as many warehouses as are allowed.',
        'conflict',
        { max: LOCATION_RULES.maxWarehousesPerBusiness },
      );
    }
  };

  /**
   * An open branch the person may work in. Someone who keeps the register
   * of warehouses does so for their own branches only.
   */
  const ownOpenBranch = async (
    actor: Actor,
    branchId: string,
  ): Promise<Branch> => {
    const branch = await branches.findById(branchId);
    if (
      !branch ||
      !isOpen(branch) ||
      !mayWorkInBranch(actor.branchIds, branch.id)
    ) {
      throw branchNotFound();
    }
    return branch;
  };

  /** A warehouse in a branch the person may work in, open or not. */
  const ownWarehouse = async (
    actor: Actor,
    warehouseId: string,
  ): Promise<Warehouse> => {
    const warehouse = await warehouses.findById(warehouseId);
    if (!warehouse || !mayWorkInBranch(actor.branchIds, warehouse.branchId)) {
      throw warehouseNotFound();
    }
    return warehouse;
  };

  const createWarehouse: LocationsService['createWarehouse'] = async (
    input,
  ) => {
    const name = parseLocationName(input.name);
    if (!name.ok) throw name.error;
    const code = parseLocationCode(input.code);
    if (!code.ok) throw code.error;

    return within(input, 'warehouses:manage', async () => {
      const branch = await ownOpenBranch(input.actor, input.branchId);
      await warehouseRoom();
      await warehouseFree(name.value, code.value);
      const warehouse: Warehouse = {
        id: newId(),
        branchId: branch.id,
        name: name.value,
        code: code.value,
        status: 'active',
        createdAt: nowIso(),
        version: 1,
      };
      await warehouses.create(warehouse);
      await record(input, 'create', 'core.warehouse', warehouse.id, {
        branchId: branch.id,
        code: warehouse.code,
      });
      return warehouse;
    });
  };

  const updateWarehouse: LocationsService['updateWarehouse'] = async (
    input,
  ) => {
    const name =
      input.name === undefined ? null : parseLocationName(input.name);
    if (name && !name.ok) throw name.error;
    const code =
      input.code === undefined ? null : parseLocationCode(input.code);
    if (code && !code.ok) throw code.error;

    return within(input, 'warehouses:manage', async () => {
      const warehouse = await ownWarehouse(input.actor, input.warehouseId);
      const next = {
        name: name?.ok ? name.value : warehouse.name,
        code: code?.ok ? code.value : warehouse.code,
      };
      const fields = (['name', 'code'] as const).filter(
        (key) => next[key] !== warehouse[key],
      );
      if (fields.length === 0) return warehouse;
      await warehouseFree(
        fields.includes('name') ? next.name : null,
        fields.includes('code') ? next.code : null,
        warehouse.id,
      );
      const updated = await warehouses.update({ ...warehouse, ...next });
      await record(input, 'update', 'core.warehouse', warehouse.id, { fields });
      return updated;
    });
  };

  const archiveWarehouse: LocationsService['archiveWarehouse'] = (input) =>
    within(input, 'warehouses:manage', async () => {
      const warehouse = await ownWarehouse(input.actor, input.warehouseId);
      if (!isOpen(warehouse)) return warehouse;
      const updated = await warehouses.update({
        ...warehouse,
        status: 'archived',
      });
      await record(input, 'update', 'core.warehouse', warehouse.id, {
        change: 'archive',
      });
      return updated;
    });

  const restoreWarehouse: LocationsService['restoreWarehouse'] = (input) =>
    within(input, 'warehouses:manage', async () => {
      const warehouse = await ownWarehouse(input.actor, input.warehouseId);
      if (isOpen(warehouse)) return warehouse;
      // It comes back only into a branch that is itself open.
      await ownOpenBranch(input.actor, warehouse.branchId);
      await warehouseRoom();
      const updated = await warehouses.update({
        ...warehouse,
        status: 'active',
      });
      await record(input, 'update', 'core.warehouse', warehouse.id, {
        change: 'restore',
      });
      return updated;
    });

  return {
    listBranches,
    openBranch,
    createBranch,
    updateBranch,
    archiveBranch,
    restoreBranch,
    listWarehouses,
    createWarehouse,
    updateWarehouse,
    archiveWarehouse,
    restoreWarehouse,
  };
};
