import {
  CORE_CATALOG_ROUTES,
  attributeLinkView,
  attributeList,
  attributeView,
  brandList,
  brandView,
  businessUnitView,
  catalogListQuery,
  categoryList,
  categoryView,
  createAttributeRequest,
  createBrandRequest,
  createCategoryRequest,
  createModelRequest,
  createUnitRequest,
  createValueRequest,
  linkAttributeRequest,
  modelView,
  moveCategoryRequest,
  renameModelRequest,
  reorderRequest,
  reorderedAttributes,
  reorderedValues,
  seedAttributesRequest,
  seedAttributesResult,
  unitList,
  updateAttributeRequest,
  updateBrandRequest,
  updateCategoryRequest,
  updateUnitRequest,
  updateValueRequest,
  valueView,
  type AttributeLinkView,
  type AttributeList,
  type AttributeView,
  type BrandList,
  type BrandView,
  type BusinessUnitView,
  type CatalogListQuery,
  type CategoryList,
  type CategoryView,
  type CreateAttributeRequest,
  type CreateBrandRequest,
  type CreateCategoryRequest,
  type CreateModelRequest,
  type CreateUnitRequest,
  type CreateValueRequest,
  type LinkAttributeRequest,
  type ModelView,
  type MoveCategoryRequest,
  type RenameModelRequest,
  type ReorderRequest,
  type ReorderedAttributes,
  type ReorderedValues,
  type SeedAttributesRequest,
  type SeedAttributesResult,
  type UnitList,
  type UpdateAttributeRequest,
  type UpdateBrandRequest,
  type UpdateCategoryRequest,
  type UpdateUnitRequest,
  type UpdateValueRequest,
  type ValueView,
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
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { CORE } from '../app/tokens';
import { inBusiness } from '../business/in-business';

/**
 * The catalog's groundwork over HTTP (ADR 0109): units, categories, brands
 * and their models, attributes and their values. Every business has a
 * catalog: no product is asked for. The catalog's use cases check each
 * permission again; the routes declare it so the token is checked first.
 */

const idParam = new ZodValidationPipe(z.uuid());
const listQuery = new ZodValidationPipe(catalogListQuery);
const VIEW = 'catalog:view';
const CONFIGURE = 'catalog:configure';

@Controller()
export class CatalogUnitsController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_CATALOG_ROUTES.units)
  @RequirePermission(VIEW)
  async list(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(listQuery) query: CatalogListQuery,
  ): Promise<UnitList> {
    return unitList.parse({
      units: await this.core.catalog.listUnits({
        ...(await inBusiness(this.core, user)),
        includeArchived: query.includeArchived,
      }),
    });
  }

  @Post(CORE_CATALOG_ROUTES.units)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async create(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(createUnitRequest)) body: CreateUnitRequest,
  ): Promise<BusinessUnitView> {
    return businessUnitView.parse(
      await this.core.catalog.createUnit({
        ...(await inBusiness(this.core, user)),
        unitId: body.unitId,
        fields: body.fields,
      }),
    );
  }

  @Patch(CORE_CATALOG_ROUTES.unit)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async update(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('unitId', idParam) unitId: string,
    @Body(new ZodValidationPipe(updateUnitRequest)) body: UpdateUnitRequest,
  ): Promise<BusinessUnitView> {
    return businessUnitView.parse(
      await this.core.catalog.updateUnit({
        ...(await inBusiness(this.core, user)),
        unitId,
        version: body.version,
        changes: body.changes,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.unitArchive)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async archive(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('unitId', idParam) unitId: string,
  ): Promise<BusinessUnitView> {
    return businessUnitView.parse(
      await this.core.catalog.archiveUnit({
        ...(await inBusiness(this.core, user)),
        unitId,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.unitRestore)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async restore(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('unitId', idParam) unitId: string,
  ): Promise<BusinessUnitView> {
    return businessUnitView.parse(
      await this.core.catalog.restoreUnit({
        ...(await inBusiness(this.core, user)),
        unitId,
      }),
    );
  }

  @Delete(CORE_CATALOG_ROUTES.unit)
  @HttpCode(204)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async remove(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('unitId', idParam) unitId: string,
  ): Promise<void> {
    await this.core.catalog.deleteUnit({
      ...(await inBusiness(this.core, user)),
      unitId,
    });
  }
}

@Controller()
export class CatalogCategoriesController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_CATALOG_ROUTES.categories)
  @RequirePermission(VIEW)
  async list(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(listQuery) query: CatalogListQuery,
  ): Promise<CategoryList> {
    return categoryList.parse({
      categories: await this.core.catalog.listCategories({
        ...(await inBusiness(this.core, user)),
        includeArchived: query.includeArchived,
      }),
    });
  }

  @Post(CORE_CATALOG_ROUTES.categories)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async create(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(createCategoryRequest))
    body: CreateCategoryRequest,
  ): Promise<CategoryView> {
    return categoryView.parse(
      await this.core.catalog.createCategory({
        ...(await inBusiness(this.core, user)),
        categoryId: body.categoryId,
        fields: body.fields,
      }),
    );
  }

  @Patch(CORE_CATALOG_ROUTES.category)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async update(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('categoryId', idParam) categoryId: string,
    @Body(new ZodValidationPipe(updateCategoryRequest))
    body: UpdateCategoryRequest,
  ): Promise<CategoryView> {
    return categoryView.parse(
      await this.core.catalog.updateCategory({
        ...(await inBusiness(this.core, user)),
        categoryId,
        version: body.version,
        changes: body.changes,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.categoryMove)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async move(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('categoryId', idParam) categoryId: string,
    @Body(new ZodValidationPipe(moveCategoryRequest))
    body: MoveCategoryRequest,
  ): Promise<CategoryView> {
    return categoryView.parse(
      await this.core.catalog.moveCategory({
        ...(await inBusiness(this.core, user)),
        categoryId,
        version: body.version,
        parentId: body.parentId,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.categoryArchive)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async archive(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('categoryId', idParam) categoryId: string,
  ): Promise<CategoryView> {
    return categoryView.parse(
      await this.core.catalog.archiveCategory({
        ...(await inBusiness(this.core, user)),
        categoryId,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.categoryRestore)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async restore(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('categoryId', idParam) categoryId: string,
  ): Promise<CategoryView> {
    return categoryView.parse(
      await this.core.catalog.restoreCategory({
        ...(await inBusiness(this.core, user)),
        categoryId,
      }),
    );
  }

  @Delete(CORE_CATALOG_ROUTES.category)
  @HttpCode(204)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async remove(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('categoryId', idParam) categoryId: string,
  ): Promise<void> {
    await this.core.catalog.deleteCategory({
      ...(await inBusiness(this.core, user)),
      categoryId,
    });
  }

  @Put(CORE_CATALOG_ROUTES.categoryAttribute)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async link(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('categoryId', idParam) categoryId: string,
    @Param('attributeId', idParam) attributeId: string,
    @Body(new ZodValidationPipe(linkAttributeRequest))
    body: LinkAttributeRequest,
  ): Promise<AttributeLinkView> {
    return attributeLinkView.parse(
      await this.core.catalog.linkAttribute({
        ...(await inBusiness(this.core, user)),
        categoryId,
        attributeId,
        ...(body.required === undefined ? {} : { required: body.required }),
      }),
    );
  }

  @Delete(CORE_CATALOG_ROUTES.categoryAttribute)
  @HttpCode(204)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async unlink(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('categoryId', idParam) categoryId: string,
    @Param('attributeId', idParam) attributeId: string,
  ): Promise<void> {
    await this.core.catalog.unlinkAttribute({
      ...(await inBusiness(this.core, user)),
      categoryId,
      attributeId,
    });
  }
}

@Controller()
export class CatalogBrandsController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_CATALOG_ROUTES.brands)
  @RequirePermission(VIEW)
  async list(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(listQuery) query: CatalogListQuery,
  ): Promise<BrandList> {
    return brandList.parse({
      brands: await this.core.catalog.listBrands({
        ...(await inBusiness(this.core, user)),
        includeArchived: query.includeArchived,
      }),
    });
  }

  @Post(CORE_CATALOG_ROUTES.brands)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async create(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(createBrandRequest)) body: CreateBrandRequest,
  ): Promise<BrandView> {
    return brandView.parse(
      await this.core.catalog.createBrand({
        ...(await inBusiness(this.core, user)),
        brandId: body.brandId,
        fields: body.fields,
      }),
    );
  }

  @Patch(CORE_CATALOG_ROUTES.brand)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async update(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('brandId', idParam) brandId: string,
    @Body(new ZodValidationPipe(updateBrandRequest)) body: UpdateBrandRequest,
  ): Promise<BrandView> {
    return brandView.parse(
      await this.core.catalog.updateBrand({
        ...(await inBusiness(this.core, user)),
        brandId,
        version: body.version,
        changes: body.changes,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.brandArchive)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async archive(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('brandId', idParam) brandId: string,
  ): Promise<BrandView> {
    return brandView.parse(
      await this.core.catalog.archiveBrand({
        ...(await inBusiness(this.core, user)),
        brandId,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.brandRestore)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async restore(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('brandId', idParam) brandId: string,
  ): Promise<BrandView> {
    return brandView.parse(
      await this.core.catalog.restoreBrand({
        ...(await inBusiness(this.core, user)),
        brandId,
      }),
    );
  }

  @Delete(CORE_CATALOG_ROUTES.brand)
  @HttpCode(204)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async remove(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('brandId', idParam) brandId: string,
  ): Promise<void> {
    await this.core.catalog.deleteBrand({
      ...(await inBusiness(this.core, user)),
      brandId,
    });
  }

  @Post(CORE_CATALOG_ROUTES.brandModels)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async createModel(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('brandId', idParam) brandId: string,
    @Body(new ZodValidationPipe(createModelRequest)) body: CreateModelRequest,
  ): Promise<ModelView> {
    return modelView.parse(
      await this.core.catalog.createModel({
        ...(await inBusiness(this.core, user)),
        brandId,
        modelId: body.modelId,
        name: body.name,
      }),
    );
  }

  @Patch(CORE_CATALOG_ROUTES.model)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async renameModel(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('modelId', idParam) modelId: string,
    @Body(new ZodValidationPipe(renameModelRequest)) body: RenameModelRequest,
  ): Promise<ModelView> {
    return modelView.parse(
      await this.core.catalog.renameModel({
        ...(await inBusiness(this.core, user)),
        modelId,
        version: body.version,
        name: body.name,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.modelArchive)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async archiveModel(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('modelId', idParam) modelId: string,
  ): Promise<ModelView> {
    return modelView.parse(
      await this.core.catalog.archiveModel({
        ...(await inBusiness(this.core, user)),
        modelId,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.modelRestore)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async restoreModel(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('modelId', idParam) modelId: string,
  ): Promise<ModelView> {
    return modelView.parse(
      await this.core.catalog.restoreModel({
        ...(await inBusiness(this.core, user)),
        modelId,
      }),
    );
  }

  @Delete(CORE_CATALOG_ROUTES.model)
  @HttpCode(204)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async removeModel(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('modelId', idParam) modelId: string,
  ): Promise<void> {
    await this.core.catalog.deleteModel({
      ...(await inBusiness(this.core, user)),
      modelId,
    });
  }
}

@Controller()
export class CatalogAttributesController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_CATALOG_ROUTES.attributes)
  @RequirePermission(VIEW)
  async list(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(listQuery) query: CatalogListQuery,
  ): Promise<AttributeList> {
    return attributeList.parse({
      attributes: await this.core.catalog.listAttributes({
        ...(await inBusiness(this.core, user)),
        includeArchived: query.includeArchived,
      }),
    });
  }

  @Post(CORE_CATALOG_ROUTES.attributes)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async create(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(createAttributeRequest))
    body: CreateAttributeRequest,
  ): Promise<AttributeView> {
    return attributeView.parse(
      await this.core.catalog.createAttribute({
        ...(await inBusiness(this.core, user)),
        attributeId: body.attributeId,
        fields: body.fields,
      }),
    );
  }

  @Put(CORE_CATALOG_ROUTES.attributeOrder)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async reorder(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(reorderRequest)) body: ReorderRequest,
  ): Promise<ReorderedAttributes> {
    return reorderedAttributes.parse({
      attributes: await this.core.catalog.reorderAttributes({
        ...(await inBusiness(this.core, user)),
        order: body.order,
      }),
    });
  }

  @Post(CORE_CATALOG_ROUTES.attributeSeed)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async seed(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(seedAttributesRequest))
    body: SeedAttributesRequest,
  ): Promise<SeedAttributesResult> {
    return seedAttributesResult.parse(
      await this.core.catalog.seedAttributes({
        ...(await inBusiness(this.core, user)),
        kind: body.kind,
        language: body.language,
      }),
    );
  }

  @Patch(CORE_CATALOG_ROUTES.attribute)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async update(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('attributeId', idParam) attributeId: string,
    @Body(new ZodValidationPipe(updateAttributeRequest))
    body: UpdateAttributeRequest,
  ): Promise<AttributeView> {
    return attributeView.parse(
      await this.core.catalog.updateAttribute({
        ...(await inBusiness(this.core, user)),
        attributeId,
        version: body.version,
        changes: body.changes,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.attributeArchive)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async archive(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('attributeId', idParam) attributeId: string,
  ): Promise<AttributeView> {
    return attributeView.parse(
      await this.core.catalog.archiveAttribute({
        ...(await inBusiness(this.core, user)),
        attributeId,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.attributeRestore)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async restore(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('attributeId', idParam) attributeId: string,
  ): Promise<AttributeView> {
    return attributeView.parse(
      await this.core.catalog.restoreAttribute({
        ...(await inBusiness(this.core, user)),
        attributeId,
      }),
    );
  }

  @Delete(CORE_CATALOG_ROUTES.attribute)
  @HttpCode(204)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async remove(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('attributeId', idParam) attributeId: string,
  ): Promise<void> {
    await this.core.catalog.deleteAttribute({
      ...(await inBusiness(this.core, user)),
      attributeId,
    });
  }

  @Post(CORE_CATALOG_ROUTES.attributeValues)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async createValue(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('attributeId', idParam) attributeId: string,
    @Body(new ZodValidationPipe(createValueRequest)) body: CreateValueRequest,
  ): Promise<ValueView> {
    return valueView.parse(
      await this.core.catalog.createValue({
        ...(await inBusiness(this.core, user)),
        attributeId,
        valueId: body.valueId,
        fields: body.fields,
      }),
    );
  }

  @Put(CORE_CATALOG_ROUTES.valueOrder)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async reorderValues(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('attributeId', idParam) attributeId: string,
    @Body(new ZodValidationPipe(reorderRequest)) body: ReorderRequest,
  ): Promise<ReorderedValues> {
    return reorderedValues.parse({
      values: await this.core.catalog.reorderValues({
        ...(await inBusiness(this.core, user)),
        attributeId,
        order: body.order,
      }),
    });
  }

  @Patch(CORE_CATALOG_ROUTES.value)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async updateValue(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('valueId', idParam) valueId: string,
    @Body(new ZodValidationPipe(updateValueRequest)) body: UpdateValueRequest,
  ): Promise<ValueView> {
    return valueView.parse(
      await this.core.catalog.updateValue({
        ...(await inBusiness(this.core, user)),
        valueId,
        version: body.version,
        changes: body.changes,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.valueArchive)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async archiveValue(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('valueId', idParam) valueId: string,
  ): Promise<ValueView> {
    return valueView.parse(
      await this.core.catalog.archiveValue({
        ...(await inBusiness(this.core, user)),
        valueId,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.valueRestore)
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async restoreValue(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('valueId', idParam) valueId: string,
  ): Promise<ValueView> {
    return valueView.parse(
      await this.core.catalog.restoreValue({
        ...(await inBusiness(this.core, user)),
        valueId,
      }),
    );
  }

  @Delete(CORE_CATALOG_ROUTES.value)
  @HttpCode(204)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async removeValue(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('valueId', idParam) valueId: string,
  ): Promise<void> {
    await this.core.catalog.deleteValue({
      ...(await inBusiness(this.core, user)),
      valueId,
    });
  }
}
