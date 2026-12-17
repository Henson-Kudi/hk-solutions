import type { AuditLog } from '@hk/core/audit/application';
import type { CatalogAudit, CatalogUsage } from '@hk/core/catalog/application';

/**
 * What core/catalog asks of the rest of core (ADR 0036, ADR 0109), put
 * together from the parts that answer it. Every call runs inside the unit
 * of work the asking use case has open.
 */

/**
 * What lies outside the catalog and holds its parts: nothing yet. The
 * catalog checks its own items, variants and kits itself; sales, purchases
 * and stock answer here when they come (ADR 0109).
 */
export const createNoCatalogUsage = (): CatalogUsage => ({
  unitInUse: async () => false,
  categoryInUse: async () => false,
  brandInUse: async () => false,
  modelInUse: async () => false,
  attributeInUse: async () => false,
  valueInUse: async () => false,
  itemInUse: async () => false,
  variantInUse: async () => false,
});

/** Sends what people do to the catalog into the business's audit log. */
export const createCatalogAudit = (
  log: Pick<AuditLog, 'record'>,
): CatalogAudit => ({
  record: async (scope, event) => {
    await log.record(scope, {
      actor: { type: 'user', id: event.actorUserId },
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId,
      details: event.details,
    });
  },
});
