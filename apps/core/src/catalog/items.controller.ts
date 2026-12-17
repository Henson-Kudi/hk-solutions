import {
  CORE_CATALOG_ROUTES,
  addVariantRequest,
  catalogListQuery,
  createItemRequest,
  itemLookup,
  itemLookupQuery,
  itemPage,
  itemUpdated,
  itemView,
  listItemsQuery,
  updateItemRequest,
  updateVariantRequest,
  variantList,
  variantPlanRequest,
  variantPreview,
  variantView,
  type AddVariantRequest,
  type CatalogListQuery,
  type CreateItemRequest,
  type ItemLookup,
  type ItemLookupQuery,
  type ItemPage,
  type ItemUpdated,
  type ItemView,
  type ListItemsQuery,
  type UpdateItemRequest,
  type UpdateVariantRequest,
  type VariantList,
  type VariantPlanRequest,
  type VariantPreview,
  type VariantView,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import { CATALOG_ERRORS, nameKeyOf } from '@hk/core/catalog/domain';
import {
  CurrentPrincipal,
  RequirePermission,
  type UserPrincipal,
} from '@hk/platform/internal-auth';
import {
  Idempotent,
  IdempotencyExempt,
  ZodValidationPipe,
} from '@hk/platform/nest';
import { DomainError } from '@hk/platform/universal';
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
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { CORE } from '../app/tokens';
import { inBusiness } from '../business/in-business';

/**
 * The catalog's items over HTTP (ADR 0110): goods, services and kits, their
 * packagings, and their variants. The catalog's use cases check each
 * permission again; the routes declare it so the token is checked first.
 *
 * The lookup route is declared before the item's, so that "lookup" is
 * never read as an item's id.
 */

const idParam = new ZodValidationPipe(z.uuid());
const VIEW = 'catalog:view';
const CREATE = 'catalog:create';
const UPDATE = 'catalog:update';
const ARCHIVE = 'catalog:archive';

/** The page after an item, kept by its name as compared and its id. */
const cursorOf = (item: { id: string; name: string }): string =>
  Buffer.from(JSON.stringify([nameKeyOf(item.name), item.id]), 'utf8').toString(
    'base64url',
  );

const afterOf = (
  cursor: string | undefined,
): { nameKey: string; id: string } | null => {
  if (cursor === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    const [nameKey, id] = z
      .tuple([z.string().max(400), z.uuid()])
      .parse(parsed);
    return { nameKey, id };
  } catch {
    // A mark this server did not give: the first page, as with none.
    return null;
  }
};

@Controller()
export class CatalogItemsController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_CATALOG_ROUTES.items)
  @RequirePermission(VIEW)
  async list(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(listItemsQuery)) query: ListItemsQuery,
  ): Promise<ItemPage> {
    // One more than asked: whether there is a next page.
    const found = await this.core.catalog.listItems({
      ...(await inBusiness(this.core, user)),
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.categoryId === undefined
        ? {}
        : { categoryId: query.categoryId }),
      ...(query.brandId === undefined ? {} : { brandId: query.brandId }),
      ...(query.search === undefined ? {} : { search: query.search }),
      after: afterOf(query.after),
      limit: query.limit + 1,
    });
    const page = found.slice(0, query.limit);
    const last = page[page.length - 1];
    return itemPage.parse({
      items: page,
      next: found.length > query.limit && last ? cursorOf(last) : null,
    });
  }

  @Get(CORE_CATALOG_ROUTES.itemLookup)
  @RequirePermission(VIEW)
  async lookup(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(itemLookupQuery)) query: ItemLookupQuery,
  ): Promise<ItemLookup> {
    const found = await this.core.catalog.findItemByCode({
      ...(await inBusiness(this.core, user)),
      code: query.code,
    });
    if (found === null) {
      throw new DomainError(
        CATALOG_ERRORS.ITEM_NOT_FOUND,
        'No item has this code or barcode.',
        { kind: 'not-found' },
      );
    }
    return itemLookup.parse({
      item: found.item,
      packaging: found.packaging,
      variant: found.variant ?? null,
    });
  }

  @Post(CORE_CATALOG_ROUTES.items)
  @RequirePermission(CREATE)
  @Idempotent({ transactions: 'own' })
  async create(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(createItemRequest)) body: CreateItemRequest,
  ): Promise<ItemView> {
    return itemView.parse(
      await this.core.catalog.createItem({
        ...(await inBusiness(this.core, user)),
        itemId: body.itemId,
        fields: body.fields,
      }),
    );
  }

  @Get(CORE_CATALOG_ROUTES.item)
  @RequirePermission(VIEW)
  async get(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('itemId', idParam) itemId: string,
  ): Promise<ItemView> {
    return itemView.parse(
      await this.core.catalog.getItem({
        ...(await inBusiness(this.core, user)),
        itemId,
      }),
    );
  }

  @Patch(CORE_CATALOG_ROUTES.item)
  @HttpCode(200)
  @RequirePermission(UPDATE)
  @Idempotent({ transactions: 'own' })
  async update(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('itemId', idParam) itemId: string,
    @Body(new ZodValidationPipe(updateItemRequest)) body: UpdateItemRequest,
  ): Promise<ItemUpdated> {
    return itemUpdated.parse(
      await this.core.catalog.updateItem({
        ...(await inBusiness(this.core, user)),
        itemId,
        version: body.version,
        changes: body.changes,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.itemArchive)
  @HttpCode(200)
  @RequirePermission(ARCHIVE)
  @Idempotent({ transactions: 'own' })
  async archive(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('itemId', idParam) itemId: string,
  ): Promise<ItemView> {
    return itemView.parse(
      await this.core.catalog.archiveItem({
        ...(await inBusiness(this.core, user)),
        itemId,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.itemRestore)
  @HttpCode(200)
  @RequirePermission(ARCHIVE)
  @Idempotent({ transactions: 'own' })
  async restore(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('itemId', idParam) itemId: string,
  ): Promise<ItemView> {
    return itemView.parse(
      await this.core.catalog.restoreItem({
        ...(await inBusiness(this.core, user)),
        itemId,
      }),
    );
  }

  @Delete(CORE_CATALOG_ROUTES.item)
  @HttpCode(204)
  @RequirePermission(ARCHIVE)
  @Idempotent({ transactions: 'own' })
  async remove(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('itemId', idParam) itemId: string,
  ): Promise<void> {
    await this.core.catalog.deleteItem({
      ...(await inBusiness(this.core, user)),
      itemId,
    });
  }
}

@Controller()
export class CatalogVariantsController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_CATALOG_ROUTES.itemVariants)
  @RequirePermission(VIEW)
  async list(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('itemId', idParam) itemId: string,
    @Query(new ZodValidationPipe(catalogListQuery)) query: CatalogListQuery,
  ): Promise<VariantList> {
    return variantList.parse({
      variants: await this.core.catalog.listVariants({
        ...(await inBusiness(this.core, user)),
        itemId,
        includeArchived: query.includeArchived,
      }),
    });
  }

  @Post(CORE_CATALOG_ROUTES.variantPreview)
  @HttpCode(200)
  @RequirePermission(VIEW)
  @IdempotencyExempt('a question: it changes nothing')
  async preview(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('itemId', idParam) itemId: string,
    @Body(new ZodValidationPipe(variantPlanRequest)) body: VariantPlanRequest,
  ): Promise<VariantPreview> {
    return variantPreview.parse({
      variants: await this.core.catalog.previewVariants({
        ...(await inBusiness(this.core, user)),
        itemId,
        selections: body.selections,
        ...(body.overrides === undefined ? {} : { overrides: body.overrides }),
      }),
    });
  }

  @Post(CORE_CATALOG_ROUTES.variantGenerate)
  @HttpCode(200)
  @RequirePermission(CREATE)
  @Idempotent({ transactions: 'own' })
  async generate(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('itemId', idParam) itemId: string,
    @Body(new ZodValidationPipe(variantPlanRequest)) body: VariantPlanRequest,
  ): Promise<VariantList> {
    return variantList.parse({
      variants: await this.core.catalog.createVariants({
        ...(await inBusiness(this.core, user)),
        itemId,
        selections: body.selections,
        ...(body.overrides === undefined ? {} : { overrides: body.overrides }),
      }),
    });
  }

  @Post(CORE_CATALOG_ROUTES.itemVariants)
  @RequirePermission(CREATE)
  @Idempotent({ transactions: 'own' })
  async add(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('itemId', idParam) itemId: string,
    @Body(new ZodValidationPipe(addVariantRequest)) body: AddVariantRequest,
  ): Promise<VariantView> {
    return variantView.parse(
      await this.core.catalog.addVariant({
        ...(await inBusiness(this.core, user)),
        itemId,
        variantId: body.variantId,
        fields: body.fields,
      }),
    );
  }

  @Patch(CORE_CATALOG_ROUTES.variant)
  @HttpCode(200)
  @RequirePermission(UPDATE)
  @Idempotent({ transactions: 'own' })
  async update(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('variantId', idParam) variantId: string,
    @Body(new ZodValidationPipe(updateVariantRequest))
    body: UpdateVariantRequest,
  ): Promise<VariantView> {
    return variantView.parse(
      await this.core.catalog.updateVariant({
        ...(await inBusiness(this.core, user)),
        variantId,
        version: body.version,
        changes: body.changes,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.variantArchive)
  @HttpCode(200)
  @RequirePermission(ARCHIVE)
  @Idempotent({ transactions: 'own' })
  async archive(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('variantId', idParam) variantId: string,
  ): Promise<VariantView> {
    return variantView.parse(
      await this.core.catalog.archiveVariant({
        ...(await inBusiness(this.core, user)),
        variantId,
      }),
    );
  }

  @Post(CORE_CATALOG_ROUTES.variantRestore)
  @HttpCode(200)
  @RequirePermission(ARCHIVE)
  @Idempotent({ transactions: 'own' })
  async restore(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('variantId', idParam) variantId: string,
  ): Promise<VariantView> {
    return variantView.parse(
      await this.core.catalog.restoreVariant({
        ...(await inBusiness(this.core, user)),
        variantId,
      }),
    );
  }

  @Delete(CORE_CATALOG_ROUTES.variant)
  @HttpCode(204)
  @RequirePermission(ARCHIVE)
  @Idempotent({ transactions: 'own' })
  async remove(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('variantId', idParam) variantId: string,
  ): Promise<void> {
    await this.core.catalog.deleteVariant({
      ...(await inBusiness(this.core, user)),
      variantId,
    });
  }
}
