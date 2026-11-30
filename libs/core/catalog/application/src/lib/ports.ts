import type {
  Attribute,
  AttributeLink,
  AttributeValue,
  Brand,
  BusinessUnit,
  Category,
  Model,
} from '@hk/core/catalog/domain';

/** One business of one account. */
export interface BusinessScope {
  tenantId: string;
  businessId: string;
}

/**
 * Who is acting, as the gateway established it (core/identity's
 * `authorize`). The catalog trusts it and does not look it up again.
 */
export interface Actor {
  userId: string;
  isOwner: boolean;
  permissions: readonly string[];
}

/**
 * Runs work on the catalog as one unit, inside one business: a tenant
 * transaction on the server, a local one on a device. Called inside an
 * open unit of work for the same business, it joins it.
 */
export interface CatalogUnitOfWork {
  tenant<T>(scope: BusinessScope, action: () => Promise<T>): Promise<T>;
}

/**
 * The catalog of the current business. Every implementation passes
 * catalogRepositoryConformance. Calls run inside CatalogUnitOfWork.tenant.
 */
export interface CatalogRepository {
  findUnit(unitId: string): Promise<BusinessUnit | null>;
  /** Every unit of the business, archived ones included, by name key then id. */
  listUnits(): Promise<BusinessUnit[]>;
  /** Rejects with CATALOG_ID_TAKEN when the id is in use. */
  insertUnit(unit: BusinessUnit): Promise<void>;
  /**
   * Saves a changed unit and returns it at its next version, or rejects
   * with CATALOG_CHANGED_MEANWHILE when the stored one has moved on.
   */
  updateUnit(unit: BusinessUnit): Promise<BusinessUnit>;
  deleteUnit(unitId: string): Promise<void>;

  findCategory(categoryId: string): Promise<Category | null>;
  /** Every category of the business, archived ones included, by name key then id. */
  listCategories(): Promise<Category[]>;
  /** Rejects with CATALOG_ID_TAKEN when the id is in use. */
  insertCategory(category: Category): Promise<void>;
  /** As updateUnit. */
  updateCategory(category: Category): Promise<Category>;
  deleteCategory(categoryId: string): Promise<void>;

  findBrand(brandId: string): Promise<Brand | null>;
  /** Every brand, archived ones included, by name key then id. */
  listBrands(): Promise<Brand[]>;
  insertBrand(brand: Brand): Promise<void>;
  updateBrand(brand: Brand): Promise<Brand>;
  /** Deletes the brand and its models. */
  deleteBrand(brandId: string): Promise<void>;

  findModel(modelId: string): Promise<Model | null>;
  /** Every model of every brand, archived ones included, by name key then id. */
  listModels(): Promise<Model[]>;
  insertModel(model: Model): Promise<void>;
  updateModel(model: Model): Promise<Model>;
  deleteModel(modelId: string): Promise<void>;

  findAttribute(attributeId: string): Promise<Attribute | null>;
  /** Every attribute, archived ones included, by position then id. */
  listAttributes(): Promise<Attribute[]>;
  insertAttribute(attribute: Attribute): Promise<void>;
  updateAttribute(attribute: Attribute): Promise<Attribute>;
  /** Deletes the attribute and its values. */
  deleteAttribute(attributeId: string): Promise<void>;

  findValue(valueId: string): Promise<AttributeValue | null>;
  /** Every value of every attribute, archived ones included, by attribute id, position, then id. */
  listValues(): Promise<AttributeValue[]>;
  insertValue(value: AttributeValue): Promise<void>;
  updateValue(value: AttributeValue): Promise<AttributeValue>;
  deleteValue(valueId: string): Promise<void>;

  /** Every link, by category id then attribute id. */
  listLinks(): Promise<AttributeLink[]>;
  /** Adds the link, or changes whether it is required. */
  saveLink(link: AttributeLink): Promise<void>;
  deleteLink(categoryId: string, attributeId: string): Promise<void>;
}

/**
 * What the rest of the catalog holds against its parts: items and variants
 * that use them, now or ever. Until items exist (row 3.8, next part),
 * nothing.
 */
export interface CatalogUsage {
  unitInUse(unitId: string): Promise<boolean>;
  categoryInUse(categoryId: string): Promise<boolean>;
  /** Whether items use the brand or any of its models. */
  brandInUse(brandId: string): Promise<boolean>;
  modelInUse(modelId: string): Promise<boolean>;
  /** Whether variants use the attribute. */
  attributeInUse(attributeId: string): Promise<boolean>;
  valueInUse(valueId: string): Promise<boolean>;
}

/** The business the catalog belongs to. On the server this is core/tenancy. */
export interface BusinessGate {
  /** Rejects when the person may not be in the business now. */
  enter(actor: Actor): Promise<void>;
}

/** A change to the catalog, for the business's audit trail. */
export interface CatalogAuditEvent {
  actorUserId: string;
  action: 'create' | 'update' | 'delete';
  /** "core.unit", "core.category", "core.brand", "core.attribute"… */
  entityType: string;
  entityId: string;
  details: Record<string, string | number | boolean | null | string[]>;
}

/**
 * Where changes to the catalog are recorded. Called inside
 * CatalogUnitOfWork.tenant, so the record commits with the change or not at
 * all.
 */
export interface CatalogAudit {
  record(scope: BusinessScope, event: CatalogAuditEvent): Promise<void>;
}
