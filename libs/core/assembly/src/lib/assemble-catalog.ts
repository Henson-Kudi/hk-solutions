import type { AuditLog } from '@hk/core/audit/application';
import type {
  CatalogAudit,
  CatalogProfiles,
  CatalogUsage,
} from '@hk/core/catalog/application';
import type { CountryPack } from '@hk/country-packs/kernel';
import type { Result } from '@hk/platform/universal';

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

/**
 * What an item may hold (ADR 0110): the business's currency, and the tax
 * codes of its country's pack. A new item is proposed the pack's usual
 * sales code when the business charges the tax, and the pack's code for a
 * business that does not otherwise: the pack judges which from the
 * business's registration answers.
 */
export const createPackCatalogProfiles = (options: {
  business: {
    current(): Promise<{
      country: string;
      currency: string;
      registration: Readonly<Record<string, string>>;
    }>;
  };
  packs: { find(code: string): Result<Pick<CountryPack, 'tax'>> };
}): CatalogProfiles => ({
  current: async () => {
    const business = await options.business.current();
    const pack = options.packs.find(business.country);
    if (!pack.ok) throw pack.error;
    const { tax } = pack.value;
    return {
      currency: business.currency,
      taxCodes: tax.codes.map(({ code }) => code),
      defaultTaxCode: tax.isLiable(business.registration)
        ? tax.defaultSaleCode
        : tax.notLiableCode,
    };
  },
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
