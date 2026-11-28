import type {
  BranchRepository,
  WarehouseRepository,
} from '@hk/core/tenancy/application';
import {
  TENANCY_ERRORS,
  type Branch,
  type LocationStatus,
  type Warehouse,
} from '@hk/core/tenancy/domain';
import { ScopedRepository, type Row } from '@hk/platform/db';
import { DomainError, isDomainError } from '@hk/platform/universal';
import type { TenancyTables } from './schema';

/**
 * Branches and warehouses on PostgreSQL.
 *
 * Both go through ScopedRepository, inside a tenant transaction: every
 * query is filtered by the business in the tenant context, and row-level
 * security refuses anything else.
 *
 * "One name, one code" is decided by the unique indexes, not by a read
 * before the write, so two requests at the same moment cannot both take a
 * name. The index that refused says which rule was broken.
 */

const stale = (): DomainError =>
  new DomainError(
    TENANCY_ERRORS.CHANGED_MEANWHILE,
    'It was changed by someone else. Read it again and retry.',
    { kind: 'conflict' },
  );

/** PostgreSQL's code for "a unique index refused this row". */
const UNIQUE_VIOLATION = '23505';

/** The unique index that refused a write, or null when the error is something else. */
const refusedByIndex = (error: unknown): string | null => {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const { code, constraint, cause } = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (code === UNIQUE_VIOLATION && typeof constraint === 'string') {
      return constraint;
    }
    current = cause;
  }
  return null;
};

/**
 * Runs a write, turning the platform's "stale" into the port's answer and a
 * unique index's refusal into the error for the rule that index keeps.
 */
const writing = async <T>(
  action: () => Promise<T>,
  rules: Readonly<Record<string, { code: string; message: string }>>,
): Promise<T> => {
  try {
    return await action();
  } catch (error) {
    if (
      isDomainError(error) &&
      (error.code === 'ROW_STALE_VERSION' || error.code === 'ROW_NOT_FOUND')
    ) {
      throw stale();
    }
    const rule = rules[refusedByIndex(error) ?? ''];
    if (rule) {
      throw new DomainError(rule.code, rule.message, { kind: 'conflict' });
    }
    throw error;
  }
};

const byName = (a: { name: string }, b: { name: string }): number =>
  a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1;

// ── Branches ────────────────────────────────────────────────────────────────

type BranchesTable = TenancyTables['branches'];

const BRANCH_RULES = {
  branches_business_name_uq: {
    code: TENANCY_ERRORS.BRANCH_NAME_TAKEN,
    message: 'The business already has a branch with this name.',
  },
  branches_business_code_uq: {
    code: TENANCY_ERRORS.BRANCH_CODE_TAKEN,
    message: 'The business already has a branch with this code.',
  },
} as const;

const toBranch = (row: Row<BranchesTable>): Branch => ({
  id: row.id,
  name: row.name,
  code: row.code,
  isMain: row.isMain,
  status: row.status as LocationStatus,
  createdAt: row.openedAt.toISOString(),
  version: row.version,
});

class BranchRows extends ScopedRepository<BranchesTable> {
  constructor(table: BranchesTable) {
    super(table);
  }

  all = () => this.find();
  byId = (id: string) => this.findById(id);
  add = (branch: Branch) =>
    this.insert({
      id: branch.id,
      name: branch.name,
      code: branch.code,
      isMain: branch.isMain,
      status: branch.status,
      openedAt: new Date(branch.createdAt),
    });
  // Whether it is the main branch, and when it was opened, are not in the
  // patch: an update cannot move them.
  change = (branch: Branch) =>
    this.update(branch.id, branch.version, {
      name: branch.name,
      code: branch.code,
      status: branch.status,
    });
}

export class PgBranchRepository implements BranchRepository {
  private readonly rows: BranchRows;

  constructor(tables: TenancyTables) {
    this.rows = new BranchRows(tables.branches);
  }

  async list(): Promise<Branch[]> {
    // A business has at most a few dozen branches, so the order is made here.
    return (await this.rows.all())
      .map(toBranch)
      .sort((a, b) =>
        a.isMain === b.isMain ? byName(a, b) : a.isMain ? -1 : 1,
      );
  }

  async findById(branchId: string): Promise<Branch | null> {
    const row = await this.rows.byId(branchId);
    return row ? toBranch(row) : null;
  }

  async create(branch: Branch): Promise<void> {
    await writing(() => this.rows.add(branch), BRANCH_RULES);
  }

  async update(branch: Branch): Promise<Branch> {
    return toBranch(
      await writing(() => this.rows.change(branch), BRANCH_RULES),
    );
  }
}

// ── Warehouses ──────────────────────────────────────────────────────────────

type WarehousesTable = TenancyTables['warehouses'];

const WAREHOUSE_RULES = {
  warehouses_business_name_uq: {
    code: TENANCY_ERRORS.WAREHOUSE_NAME_TAKEN,
    message: 'The business already has a warehouse with this name.',
  },
  warehouses_business_code_uq: {
    code: TENANCY_ERRORS.WAREHOUSE_CODE_TAKEN,
    message: 'The business already has a warehouse with this code.',
  },
} as const;

const toWarehouse = (row: Row<WarehousesTable>): Warehouse => ({
  id: row.id,
  branchId: row.branchId,
  name: row.name,
  code: row.code,
  status: row.status as LocationStatus,
  createdAt: row.openedAt.toISOString(),
  version: row.version,
});

class WarehouseRows extends ScopedRepository<WarehousesTable> {
  constructor(table: WarehousesTable) {
    super(table);
  }

  all = () => this.find();
  byId = (id: string) => this.findById(id);
  add = (warehouse: Warehouse) =>
    this.insert({
      id: warehouse.id,
      branchId: warehouse.branchId,
      name: warehouse.name,
      code: warehouse.code,
      status: warehouse.status,
      openedAt: new Date(warehouse.createdAt),
    });
  // The branch is not in the patch: a warehouse does not move.
  change = (warehouse: Warehouse) =>
    this.update(warehouse.id, warehouse.version, {
      name: warehouse.name,
      code: warehouse.code,
      status: warehouse.status,
    });
}

export class PgWarehouseRepository implements WarehouseRepository {
  private readonly rows: WarehouseRows;

  constructor(tables: TenancyTables) {
    this.rows = new WarehouseRows(tables.warehouses);
  }

  async list(): Promise<Warehouse[]> {
    return (await this.rows.all()).map(toWarehouse).sort(byName);
  }

  async findById(warehouseId: string): Promise<Warehouse | null> {
    const row = await this.rows.byId(warehouseId);
    return row ? toWarehouse(row) : null;
  }

  async create(warehouse: Warehouse): Promise<void> {
    await writing(() => this.rows.add(warehouse), WAREHOUSE_RULES);
  }

  async update(warehouse: Warehouse): Promise<Warehouse> {
    return toWarehouse(
      await writing(() => this.rows.change(warehouse), WAREHOUSE_RULES),
    );
  }
}
