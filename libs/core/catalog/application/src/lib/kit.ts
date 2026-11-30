import { CATALOG_ERRORS, nameKeyOf } from '@hk/core/catalog/domain';
import {
  DomainError,
  type DomainErrorKind,
  type Result,
} from '@hk/platform/universal';
import type {
  Actor,
  BusinessGate,
  BusinessScope,
  CatalogAudit,
  CatalogRepository,
  CatalogUnitOfWork,
  CatalogUsage,
} from './ports';

/** What every catalog use case shares: who may act, the audit trail, checks on input. */

/** The permissions of the catalog (@hk/contracts/permissions). The owner needs none. */
export const CATALOG_PERMISSIONS = {
  view: 'catalog:view',
  configure: 'catalog:configure',
  /** Items: create, change, archive or delete them. */
  create: 'catalog:create',
  update: 'catalog:update',
  archive: 'catalog:archive',
} as const;

export type CatalogPermission =
  (typeof CATALOG_PERMISSIONS)[keyof typeof CATALOG_PERMISSIONS];

export interface InBusiness {
  scope: BusinessScope;
  actor: Actor;
}

export type AuditDetails = Record<
  string,
  string | number | boolean | null | string[]
>;

export const failure = (
  code: string,
  message: string,
  kind: DomainErrorKind,
  details?: Record<string, string | number | boolean | null>,
): DomainError => new DomainError(code, message, { kind, details });

export const valueOf = <T>(result: Result<T>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

/** An id the caller gives: a non-empty string. */
export const idOf = (field: string, value: unknown): string => {
  if (typeof value !== 'string' || value === '' || value.length > 64) {
    throw failure(
      CATALOG_ERRORS.FIELD_INVALID,
      'A field is not valid.',
      'validation',
      { field, reason: 'required' },
    );
  }
  return value;
};

export const byNameKey = (
  a: { name: string; id: string },
  b: { name: string; id: string },
): number => {
  const left = `${nameKeyOf(a.name)}\u0000${a.id}`;
  const right = `${nameKeyOf(b.name)}\u0000${b.id}`;
  return left < right ? -1 : left > right ? 1 : 0;
};

export const changedMeanwhile = (): DomainError =>
  failure(
    CATALOG_ERRORS.CHANGED_MEANWHILE,
    'Someone else changed it first. Read it again and retry.',
    'conflict',
  );

/** Shown unless archived, or always when asked. */
export const shown = (
  includeArchived: boolean | undefined,
  status: 'ACTIVE' | 'ARCHIVED',
): boolean => includeArchived === true || status === 'ACTIVE';

export interface CatalogKit {
  within<T>(
    input: InBusiness,
    needed: CatalogPermission,
    action: () => Promise<T>,
  ): Promise<T>;
  record(
    input: InBusiness,
    action: 'create' | 'update' | 'delete',
    entity: { type: string; id: string },
    details: AuditDetails,
  ): Promise<void>;
}

export const createCatalogKit = (options: {
  gate: BusinessGate;
  unitOfWork: CatalogUnitOfWork;
  audit?: CatalogAudit;
}): CatalogKit => {
  const { gate, unitOfWork, audit } = options;
  const may = (actor: Actor, needed: CatalogPermission): boolean =>
    actor.isOwner || actor.permissions.includes(needed);
  return {
    within: (input, needed, action) =>
      unitOfWork.tenant(input.scope, async () => {
        await gate.enter(input.actor);
        if (!may(input.actor, needed)) {
          throw failure(
            CATALOG_ERRORS.ACCESS_DENIED,
            'You do not have access to do this.',
            'forbidden',
          );
        }
        return action();
      }),
    record: async (input, action, entity, details) => {
      await audit?.record(input.scope, {
        actorUserId: input.actor.userId,
        action,
        entityType: entity.type,
        entityId: entity.id,
        details,
      });
    },
  };
};

/**
 * Whether a part of the catalog is in use: by the catalog's own items,
 * variants and kits, or by what other modules hold (`usage`).
 */
export const usageWithItems = (
  catalog: CatalogRepository,
  usage: CatalogUsage,
): CatalogUsage => ({
  unitInUse: async (unitId) =>
    (await catalog.itemsUsing({ unitId })) || usage.unitInUse(unitId),
  categoryInUse: async (categoryId) =>
    (await catalog.itemsUsing({ categoryId })) ||
    usage.categoryInUse(categoryId),
  brandInUse: async (brandId) =>
    (await catalog.itemsUsing({ brandId })) || usage.brandInUse(brandId),
  modelInUse: async (modelId) =>
    (await catalog.itemsUsing({ modelId })) || usage.modelInUse(modelId),
  attributeInUse: async (attributeId) =>
    (await catalog.variantsUsing({ attributeId })) ||
    usage.attributeInUse(attributeId),
  valueInUse: async (valueId) =>
    (await catalog.variantsUsing({ valueId })) || usage.valueInUse(valueId),
  itemInUse: async (itemId) =>
    (await catalog.kitsUsing({ itemId })) || usage.itemInUse(itemId),
  variantInUse: async (variantId) =>
    (await catalog.kitsUsing({ variantId })) || usage.variantInUse(variantId),
});
