import {
  TENANCY_ERRORS,
  type Branch,
  type Warehouse,
} from '@hk/core/tenancy/domain';
import {
  expectEqual,
  expectTrue,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import type {
  BranchRepository,
  BusinessScope,
  TenancyUnitOfWork,
  WarehouseRepository,
} from './ports';

/**
 * What every storage of branches and warehouses must do, including keeping
 * businesses apart. Each adapter's test file runs these against itself.
 * Every case starts with empty storage.
 *
 * Every name and id here is invented.
 */
export interface LocationStorageSubject {
  branches: BranchRepository;
  warehouses: WarehouseRepository;
  unitOfWork: TenancyUnitOfWork;
}

type LocationCase = ConformanceCase<LocationStorageSubject>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const TENANT = id(0xf001);
const A: BusinessScope = { tenantId: TENANT, businessId: id(0xb001) };
const B: BusinessScope = { tenantId: TENANT, businessId: id(0xb002) };
/** A business of another account. */
const C: BusinessScope = { tenantId: id(0xf002), businessId: id(0xb003) };
const T0 = '2026-11-28T09:00:00.123Z';

const branchOf = (n: number, overrides: Partial<Branch> = {}): Branch => ({
  id: id(0xbb00 + n),
  name: `Branch ${n}`,
  code: `BR${n}`,
  isMain: false,
  status: 'active',
  createdAt: T0,
  version: 1,
  ...overrides,
});

const warehouseOf = (
  n: number,
  overrides: Partial<Warehouse> = {},
): Warehouse => ({
  id: id(0xcc00 + n),
  branchId: branchOf(1).id,
  name: `Warehouse ${n}`,
  code: `WH${n}`,
  status: 'active',
  createdAt: T0,
  version: 1,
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

export const branchRepositoryConformance: readonly LocationCase[] = [
  {
    name: 'a stored branch is found by id, exactly',
    run: async ({ branches, unitOfWork }) => {
      const main = branchOf(1, { name: 'Main', code: 'MAIN', isMain: true });
      const closed = branchOf(2, { status: 'archived' });
      await unitOfWork.tenant(A, async () => {
        await branches.create(main);
        await branches.create(closed);
        expectEqual(await branches.findById(main.id), main, 'the main branch');
        expectEqual(
          await branches.findById(closed.id),
          closed,
          'an archived one',
        );
        expectEqual(await branches.findById(id(0xbb99)), null, 'unknown');
      });
    },
  },
  {
    name: 'branches are listed with the main one first, then by name whatever the case, archived ones included',
    run: async ({ branches, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await branches.create(branchOf(1, { name: 'zebra' }));
        await branches.create(
          branchOf(2, { name: 'Akwa', status: 'archived' }),
        );
        await branches.create(
          branchOf(3, { name: 'Main', code: 'MAIN', isMain: true }),
        );
        await branches.create(branchOf(4, { name: 'bonanjo' }));
        expectEqual(
          (await branches.list()).map((branch) => branch.name),
          ['Main', 'Akwa', 'bonanjo', 'zebra'],
          'the order',
        );
      });
    },
  },
  {
    name: 'a business has one branch per name, whatever the case, and one per code',
    run: async ({ branches, unitOfWork }) => {
      await unitOfWork.tenant(A, () =>
        branches.create(branchOf(1, { name: 'Akwa', code: 'AKW' })),
      );
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () =>
            branches.create(branchOf(2, { name: 'AKWA', code: 'AK2' })),
          ),
        ),
        TENANCY_ERRORS.BRANCH_NAME_TAKEN,
        'the same name in other letters',
      );
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () =>
            branches.create(branchOf(2, { name: 'Bonanjo', code: 'AKW' })),
          ),
        ),
        TENANCY_ERRORS.BRANCH_CODE_TAKEN,
        'the same code',
      );
      // An archived branch still holds its name and its code.
      await unitOfWork.tenant(A, () =>
        branches.create(
          branchOf(3, { name: 'Old', code: 'OLD', status: 'archived' }),
        ),
      );
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () =>
            branches.create(branchOf(4, { name: 'old', code: 'NEW' })),
          ),
        ),
        TENANCY_ERRORS.BRANCH_NAME_TAKEN,
        'the name of an archived branch',
      );
      // Another business may use both.
      await unitOfWork.tenant(B, () =>
        branches.create(branchOf(5, { name: 'Akwa', code: 'AKW' })),
      );
    },
  },
  {
    name: 'a business has one main branch',
    run: async ({ branches, unitOfWork }) => {
      await unitOfWork.tenant(A, () =>
        branches.create(
          branchOf(1, { name: 'Main', code: 'MAIN', isMain: true }),
        ),
      );
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, () =>
            branches.create(
              branchOf(2, { name: 'Second', code: 'SEC', isMain: true }),
            ),
          ),
        ),
        'a second main branch',
      );
      expectEqual(
        await unitOfWork.tenant(A, async () => (await branches.list()).length),
        1,
        'still one branch',
      );
    },
  },
  {
    name: 'updating a branch moves it to the next version, and a stale copy is refused',
    run: async ({ branches, unitOfWork }) => {
      const branch = branchOf(1);
      await unitOfWork.tenant(A, () => branches.create(branch));
      const changed: Branch = {
        ...branch,
        name: 'Renamed',
        code: 'REN',
        status: 'archived',
      };
      const updated = await unitOfWork.tenant(A, () =>
        branches.update(changed),
      );
      expectEqual(updated, { ...changed, version: 2 }, 'what update returns');
      expectEqual(
        await unitOfWork.tenant(A, () => branches.findById(branch.id)),
        { ...changed, version: 2 },
        'what is stored',
      );
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () =>
            branches.update({ ...branch, name: 'Late' }),
          ),
        ),
        TENANCY_ERRORS.CHANGED_MEANWHILE,
        'a copy read before the change',
      );
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () => branches.update(branchOf(9))),
        ),
        TENANCY_ERRORS.CHANGED_MEANWHILE,
        'a branch that is not there',
      );
    },
  },
  {
    name: 'an update cannot take another branch’s name or code, and may keep its own',
    run: async ({ branches, unitOfWork }) => {
      const first = branchOf(1, { name: 'Akwa', code: 'AKW' });
      const second = branchOf(2, { name: 'Bonanjo', code: 'BNJ' });
      await unitOfWork.tenant(A, async () => {
        await branches.create(first);
        await branches.create(second);
      });
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () =>
            branches.update({ ...second, name: 'akwa' }),
          ),
        ),
        TENANCY_ERRORS.BRANCH_NAME_TAKEN,
        'the other one’s name',
      );
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () =>
            branches.update({ ...second, code: 'AKW' }),
          ),
        ),
        TENANCY_ERRORS.BRANCH_CODE_TAKEN,
        'the other one’s code',
      );
      // Changing only the letters of its own name is not a clash with itself.
      const renamed = await unitOfWork.tenant(A, () =>
        branches.update({ ...second, name: 'BONANJO' }),
      );
      expectEqual(renamed.name, 'BONANJO', 'its own name, respelled');
    },
  },
  {
    name: 'an update cannot make a branch the main one, unmake it, or change when it was created',
    run: async ({ branches, unitOfWork }) => {
      const main = branchOf(1, { name: 'Main', code: 'MAIN', isMain: true });
      const other = branchOf(2);
      await unitOfWork.tenant(A, async () => {
        await branches.create(main);
        await branches.create(other);
      });
      const updatedMain = await unitOfWork.tenant(A, () =>
        branches.update({
          ...main,
          name: 'Head office',
          isMain: false,
          createdAt: '2020-01-01T00:00:00.000Z',
        }),
      );
      expectEqual(
        updatedMain,
        { ...main, name: 'Head office', version: 2 },
        'still the main branch',
      );
      const updatedOther = await unitOfWork.tenant(A, () =>
        branches.update({ ...other, isMain: true }),
      );
      expectEqual(updatedOther.isMain, false, 'not made the main one');
    },
  },
  {
    name: 'one business cannot see or change another’s branches',
    run: async ({ branches, unitOfWork }) => {
      const branch = branchOf(1);
      await unitOfWork.tenant(A, () => branches.create(branch));
      for (const other of [B, C]) {
        await unitOfWork.tenant(other, async () => {
          expectEqual(await branches.findById(branch.id), null, 'by id');
          expectEqual(await branches.list(), [], 'listed');
        });
        expectEqual(
          await rejectionCode(() =>
            unitOfWork.tenant(other, () =>
              branches.update({ ...branch, name: 'Taken over' }),
            ),
          ),
          TENANCY_ERRORS.CHANGED_MEANWHILE,
          'changed from outside',
        );
      }
      expectEqual(
        await unitOfWork.tenant(A, () => branches.findById(branch.id)),
        branch,
        'untouched',
      );
    },
  },
  {
    name: 'branches cannot be reached outside a business, and a failed unit of work leaves none',
    run: async ({ branches, unitOfWork }) => {
      expectTrue(
        await refused(() => unitOfWork.system(() => branches.list())),
        'listed in a system unit of work',
      );
      expectTrue(
        await refused(() => branches.create(branchOf(1))),
        'written with no unit of work',
      );
      expectTrue(
        await refused(() =>
          unitOfWork.tenant(A, async () => {
            await branches.create(branchOf(1));
            throw new Error('the rest of the work failed');
          }),
        ),
        'the unit of work failed',
      );
      expectEqual(
        await unitOfWork.tenant(A, () => branches.list()),
        [],
        'rolled back',
      );
    },
  },
];

export const warehouseRepositoryConformance: readonly LocationCase[] = [
  {
    name: 'a stored warehouse is found by id, exactly',
    run: async ({ warehouses, unitOfWork }) => {
      const open = warehouseOf(1);
      const closed = warehouseOf(2, {
        branchId: branchOf(2).id,
        status: 'archived',
      });
      await unitOfWork.tenant(A, async () => {
        await warehouses.create(open);
        await warehouses.create(closed);
        expectEqual(await warehouses.findById(open.id), open, 'an open one');
        expectEqual(await warehouses.findById(closed.id), closed, 'archived');
        expectEqual(await warehouses.findById(id(0xcc99)), null, 'unknown');
      });
    },
  },
  {
    name: 'warehouses are listed by name whatever the case, archived ones included',
    run: async ({ warehouses, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await warehouses.create(warehouseOf(1, { name: 'yard' }));
        await warehouses.create(
          warehouseOf(2, { name: 'Back room', status: 'archived' }),
        );
        await warehouses.create(warehouseOf(3, { name: 'Cold store' }));
        expectEqual(
          (await warehouses.list()).map((warehouse) => warehouse.name),
          ['Back room', 'Cold store', 'yard'],
          'the order',
        );
      });
    },
  },
  {
    name: 'a business has one warehouse per name, whatever the case, and one per code, across its branches',
    run: async ({ warehouses, unitOfWork }) => {
      await unitOfWork.tenant(A, () =>
        warehouses.create(warehouseOf(1, { name: 'Yard', code: 'YRD' })),
      );
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () =>
            warehouses.create(
              // In another branch of the same business: still a clash.
              warehouseOf(2, {
                name: 'YARD',
                code: 'YR2',
                branchId: branchOf(2).id,
              }),
            ),
          ),
        ),
        TENANCY_ERRORS.WAREHOUSE_NAME_TAKEN,
        'the same name in other letters',
      );
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () =>
            warehouses.create(warehouseOf(2, { name: 'Store', code: 'YRD' })),
          ),
        ),
        TENANCY_ERRORS.WAREHOUSE_CODE_TAKEN,
        'the same code',
      );
      await unitOfWork.tenant(B, () =>
        warehouses.create(warehouseOf(3, { name: 'Yard', code: 'YRD' })),
      );
    },
  },
  {
    name: 'updating a warehouse moves it to the next version, keeps its branch, and refuses a stale copy',
    run: async ({ warehouses, unitOfWork }) => {
      const warehouse = warehouseOf(1);
      await unitOfWork.tenant(A, () => warehouses.create(warehouse));
      const changed: Warehouse = {
        ...warehouse,
        name: 'Renamed',
        code: 'REN',
        status: 'archived',
      };
      const updated = await unitOfWork.tenant(A, () =>
        warehouses.update({
          ...changed,
          // Neither of these may move.
          branchId: branchOf(2).id,
          createdAt: '2020-01-01T00:00:00.000Z',
        }),
      );
      expectEqual(updated, { ...changed, version: 2 }, 'what update returns');
      expectEqual(
        await unitOfWork.tenant(A, () => warehouses.findById(warehouse.id)),
        { ...changed, version: 2 },
        'what is stored',
      );
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () =>
            warehouses.update({ ...warehouse, name: 'Late' }),
          ),
        ),
        TENANCY_ERRORS.CHANGED_MEANWHILE,
        'a copy read before the change',
      );
    },
  },
  {
    name: 'an update cannot take another warehouse’s name or code',
    run: async ({ warehouses, unitOfWork }) => {
      const first = warehouseOf(1, { name: 'Yard', code: 'YRD' });
      const second = warehouseOf(2, { name: 'Store', code: 'STO' });
      await unitOfWork.tenant(A, async () => {
        await warehouses.create(first);
        await warehouses.create(second);
      });
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () =>
            warehouses.update({ ...second, name: 'yard' }),
          ),
        ),
        TENANCY_ERRORS.WAREHOUSE_NAME_TAKEN,
        'the other one’s name',
      );
      expectEqual(
        await rejectionCode(() =>
          unitOfWork.tenant(A, () =>
            warehouses.update({ ...second, code: 'YRD' }),
          ),
        ),
        TENANCY_ERRORS.WAREHOUSE_CODE_TAKEN,
        'the other one’s code',
      );
    },
  },
  {
    name: 'one business cannot see or change another’s warehouses',
    run: async ({ warehouses, unitOfWork }) => {
      const warehouse = warehouseOf(1);
      await unitOfWork.tenant(A, () => warehouses.create(warehouse));
      for (const other of [B, C]) {
        await unitOfWork.tenant(other, async () => {
          expectEqual(await warehouses.findById(warehouse.id), null, 'by id');
          expectEqual(await warehouses.list(), [], 'listed');
        });
        expectEqual(
          await rejectionCode(() =>
            unitOfWork.tenant(other, () =>
              warehouses.update({ ...warehouse, name: 'Taken over' }),
            ),
          ),
          TENANCY_ERRORS.CHANGED_MEANWHILE,
          'changed from outside',
        );
      }
      expectEqual(
        await unitOfWork.tenant(A, () => warehouses.findById(warehouse.id)),
        warehouse,
        'untouched',
      );
    },
  },
  {
    name: 'warehouses cannot be reached outside a business',
    run: async ({ warehouses, unitOfWork }) => {
      expectTrue(
        await refused(() => unitOfWork.system(() => warehouses.list())),
        'listed in a system unit of work',
      );
      expectTrue(
        await refused(() => warehouses.create(warehouseOf(1))),
        'written with no unit of work',
      );
    },
  },
];
