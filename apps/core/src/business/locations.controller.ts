import {
  CORE_BRANCH_ROUTES,
  CORE_WAREHOUSE_ROUTES,
  branchView,
  changeBranchDetailsRequest,
  createBranchRequest,
  detailsView,
  createWarehouseRequest,
  listBranchesQuery,
  listWarehousesQuery,
  updateLocationRequest,
  warehouseView,
  type BranchList,
  type BranchView,
  type ChangeBranchDetailsRequest,
  type CreateBranchRequest,
  type DetailsView,
  type CreateWarehouseRequest,
  type ListBranchesQuery,
  type ListWarehousesQuery,
  type UpdateLocationRequest,
  type WarehouseList,
  type WarehouseView,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import {
  CurrentPrincipal,
  RequirePermission,
  type UserPrincipal,
} from '@hk/platform/internal-auth';
import { Idempotent, ZodValidationPipe } from '@hk/platform/nest';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { CORE } from '../app/tokens';
import { inBusiness } from './in-business';

const idParam = new ZodValidationPipe(z.uuid());

/**
 * The branches of a business (@hk/contracts/core-api, ADR 0024, ADR 0100).
 *
 * The permission is checked here from the token, and again by the use case
 * from the membership as it stands, with the branches it is limited to.
 */
@Controller()
export class BranchesController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  /** Every member sees their own, so it names no permission. */
  @Get(CORE_BRANCH_ROUTES.branches)
  async list(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(listBranchesQuery)) query: ListBranchesQuery,
  ): Promise<BranchList> {
    const branches = await this.core.locations.listBranches({
      ...(await inBusiness(this.core, user)),
      includeArchived: query.includeArchived === 'true',
    });
    return { branches: branches.map((branch) => branchView.parse(branch)) };
  }

  @Post(CORE_BRANCH_ROUTES.branches)
  @HttpCode(201)
  @RequirePermission('branches:manage')
  @Idempotent({ transactions: 'own' })
  async create(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(createBranchRequest))
    input: CreateBranchRequest,
  ): Promise<BranchView> {
    return branchView.parse(
      await this.core.locations.createBranch({
        ...(await inBusiness(this.core, user)),
        ...input,
      }),
    );
  }

  @Patch(CORE_BRANCH_ROUTES.branch)
  @HttpCode(200)
  @RequirePermission('branches:manage')
  @Idempotent({ transactions: 'own' })
  async update(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('branchId', idParam) branchId: string,
    @Body(new ZodValidationPipe(updateLocationRequest))
    changes: UpdateLocationRequest,
  ): Promise<BranchView> {
    return branchView.parse(
      await this.core.locations.updateBranch({
        ...(await inBusiness(this.core, user)),
        ...changes,
        branchId,
      }),
    );
  }

  /**
   * How to reach a branch, with what it takes from the business (ADR 0115).
   * Every member may see a branch they work in.
   */
  @Get(CORE_BRANCH_ROUTES.details)
  async details(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('branchId', idParam) branchId: string,
  ): Promise<DetailsView> {
    return detailsView.parse(
      await this.core.details.viewDetails({
        ...(await inBusiness(this.core, user)),
        branchId,
      }),
    );
  }

  @Patch(CORE_BRANCH_ROUTES.details)
  @HttpCode(200)
  @RequirePermission('business:update')
  @Idempotent({ transactions: 'own' })
  async changeDetails(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('branchId', idParam) branchId: string,
    @Body(new ZodValidationPipe(changeBranchDetailsRequest))
    changes: ChangeBranchDetailsRequest,
  ): Promise<DetailsView> {
    return detailsView.parse(
      await this.core.details.changeBranchDetails({
        ...(await inBusiness(this.core, user)),
        branchId,
        changes,
      }),
    );
  }

  @Post(CORE_BRANCH_ROUTES.archive)
  @HttpCode(200)
  @RequirePermission('branches:manage')
  @Idempotent({ transactions: 'own' })
  async archive(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('branchId', idParam) branchId: string,
  ): Promise<BranchView> {
    return branchView.parse(
      await this.core.locations.archiveBranch({
        ...(await inBusiness(this.core, user)),
        branchId,
      }),
    );
  }

  @Post(CORE_BRANCH_ROUTES.restore)
  @HttpCode(200)
  @RequirePermission('branches:manage')
  @Idempotent({ transactions: 'own' })
  async restore(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('branchId', idParam) branchId: string,
  ): Promise<BranchView> {
    return branchView.parse(
      await this.core.locations.restoreBranch({
        ...(await inBusiness(this.core, user)),
        branchId,
      }),
    );
  }
}

/** The warehouses of a business. The stock in them is the inventory product's. */
@Controller()
export class WarehousesController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  /** Every member sees those of their own branches. */
  @Get(CORE_WAREHOUSE_ROUTES.warehouses)
  async list(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(listWarehousesQuery))
    query: ListWarehousesQuery,
  ): Promise<WarehouseList> {
    const warehouses = await this.core.locations.listWarehouses({
      ...(await inBusiness(this.core, user)),
      branchId: query.branchId ?? null,
      includeArchived: query.includeArchived === 'true',
    });
    return { warehouses: warehouses.map((one) => warehouseView.parse(one)) };
  }

  @Post(CORE_WAREHOUSE_ROUTES.warehouses)
  @HttpCode(201)
  @RequirePermission('warehouses:manage')
  @Idempotent({ transactions: 'own' })
  async create(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(createWarehouseRequest))
    input: CreateWarehouseRequest,
  ): Promise<WarehouseView> {
    return warehouseView.parse(
      await this.core.locations.createWarehouse({
        ...(await inBusiness(this.core, user)),
        ...input,
      }),
    );
  }

  @Patch(CORE_WAREHOUSE_ROUTES.warehouse)
  @HttpCode(200)
  @RequirePermission('warehouses:manage')
  @Idempotent({ transactions: 'own' })
  async update(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('warehouseId', idParam) warehouseId: string,
    @Body(new ZodValidationPipe(updateLocationRequest))
    changes: UpdateLocationRequest,
  ): Promise<WarehouseView> {
    return warehouseView.parse(
      await this.core.locations.updateWarehouse({
        ...(await inBusiness(this.core, user)),
        ...changes,
        warehouseId,
      }),
    );
  }

  @Post(CORE_WAREHOUSE_ROUTES.archive)
  @HttpCode(200)
  @RequirePermission('warehouses:manage')
  @Idempotent({ transactions: 'own' })
  async archive(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('warehouseId', idParam) warehouseId: string,
  ): Promise<WarehouseView> {
    return warehouseView.parse(
      await this.core.locations.archiveWarehouse({
        ...(await inBusiness(this.core, user)),
        warehouseId,
      }),
    );
  }

  @Post(CORE_WAREHOUSE_ROUTES.restore)
  @HttpCode(200)
  @RequirePermission('warehouses:manage')
  @Idempotent({ transactions: 'own' })
  async restore(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('warehouseId', idParam) warehouseId: string,
  ): Promise<WarehouseView> {
    return warehouseView.parse(
      await this.core.locations.restoreWarehouse({
        ...(await inBusiness(this.core, user)),
        warehouseId,
      }),
    );
  }
}
