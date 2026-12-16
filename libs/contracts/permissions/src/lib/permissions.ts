import {
  CORE,
  type ProductKey,
  type ProductOrCore,
} from '@hk/contracts/product-manifest';

/**
 * The permission registry: every resource, the product it belongs to, and
 * what can be done to it. A permission is written "resource:action", for
 * example "invoices:issue".
 *
 * Roles are sets of these. The gateway puts the permissions a user holds in
 * the business into the user token, and handlers ask for them with
 * @RequirePermission.
 */
export interface ResourceDef {
  product: ProductOrCore;
  actions: readonly string[];
}

/**
 * Each product adds its resources here in the PR that builds it. A resource
 * belongs to exactly one product.
 */
export const RESOURCES = {
  /**
   * The chart of accounts. `opening_balances` posts what the accounts held
   * when the business began on HK (ADR 0058): it belongs to core, so that a
   * business without the Accounting product can be given its opening.
   */
  accounts: {
    product: CORE,
    actions: ['view', 'create', 'update', 'archive', 'opening_balances'],
  },
  journals: {
    product: 'accounting',
    actions: ['view', 'create', 'reverse', 'approve'],
  },
  periods: {
    product: 'accounting',
    actions: ['view', 'soft_close', 'close', 'reopen'],
  },
  /**
   * The financial reports every business has: trial balance, general
   * ledger, profit and loss, balance sheet. Core's, so they are there
   * whatever products a business has turned on.
   */
  reports: { product: CORE, actions: ['view'] },
  /**
   * The business's audit trail: who changed what, and when (ADR 0108).
   * Core's, as the trail records every product's changes.
   */
  audit: { product: CORE, actions: ['view'] },
  /**
   * The business's customers, suppliers and other contacts. `kyc` is seeing
   * and changing a person's identity document; `configure` is how their
   * accounts are numbered and which collective account each sits under;
   * `opening_balance` records what a contact owed, or was owed, before
   * the business used HK: it posts to the books.
   */
  contacts: {
    product: CORE,
    actions: [
      'view',
      'create',
      'update',
      'archive',
      'kyc',
      'configure',
      'opening_balance',
    ],
  },
  /**
   * The items the business deals in, and how they are organised.
   * `configure` is changing units, categories, brands and attributes;
   * `create`, `update` and `archive` are for items.
   */
  catalog: {
    product: CORE,
    actions: ['view', 'configure', 'create', 'update', 'archive'],
  },
  /**
   * How the business's documents are numbered: the series of each
   * document type. `configure` is setting a series. Products number their
   * documents themselves, through internal calls, with no person's
   * permission.
   */
  documents: { product: CORE, actions: ['view', 'configure'] },
  /**
   * The business's subscription with HK: its products, its charges and
   * its credit. `manage` is choosing products, changing cycle, cancelling
   * and paying: it commits the business's money.
   */
  billing: { product: CORE, actions: ['view', 'manage'] },
  invoices: {
    product: 'sales',
    actions: ['view', 'create', 'update', 'issue', 'void', 'export'],
  },
  preorders: {
    product: 'sales',
    actions: ['view', 'create', 'take_payment', 'collect', 'cancel', 'forfeit'],
  },
  stock: {
    product: 'inventory',
    actions: ['view', 'adjust', 'transfer', 'count', 'approve'],
  },
  pos_sessions: {
    product: 'pos',
    actions: ['open', 'close', 'cash_in_out', 'refund', 'override_price'],
  },
  payroll_runs: {
    product: 'payroll',
    actions: ['view', 'prepare', 'approve', 'pay', 'export'],
  },
  /** The people who may enter a business. `update` covers role, branches and suspension. */
  members: {
    product: CORE,
    actions: ['view', 'invite', 'update', 'remove'],
  },
  /** The roles of a business and what each may do. */
  roles: { product: CORE, actions: ['view', 'manage'] },
  /**
   * The business itself: its name, legal form and registration details.
   * Seeing them needs no permission: whoever may enter a business may see
   * what it is. Changing them does.
   */
  business: { product: CORE, actions: ['update'] },
  /**
   * The branches of a business. Listing them needs no permission: a member
   * sees the branches they may work in.
   */
  branches: { product: CORE, actions: ['manage'] },
  /** The register of warehouses. The stock in them belongs to `stock`. */
  warehouses: { product: CORE, actions: ['manage'] },
} as const satisfies Record<string, ResourceDef>;

export type ResourceKey = keyof typeof RESOURCES;

/** Every valid permission, as a type: "invoices:issue" compiles, "invoices:delete" does not. */
export type Permission = {
  [
    Resource in ResourceKey
  ]: `${Resource}:${(typeof RESOURCES)[Resource]['actions'][number]}`;
}[ResourceKey];

export const ALL_PERMISSIONS: readonly Permission[] = (
  Object.keys(RESOURCES) as ResourceKey[]
).flatMap((resource) =>
  RESOURCES[resource].actions.map(
    (action) => `${resource}:${action}` as Permission,
  ),
);

const known = new Set<string>(ALL_PERMISSIONS);

export const isPermission = (value: unknown): value is Permission =>
  typeof value === 'string' && known.has(value);

/** The product a permission belongs to. */
export const productOf = (permission: Permission): ProductOrCore =>
  RESOURCES[permission.slice(0, permission.indexOf(':')) as ResourceKey]
    .product;

/** Every permission of one product, or of core. */
export const permissionsOf = (product: ProductOrCore): Permission[] =>
  ALL_PERMISSIONS.filter((permission) => productOf(permission) === product);

/**
 * The permissions a user may actually hold: the ones their roles grant,
 * minus anything that is not a real permission, minus anything that belongs
 * to a product the business does not have.
 *
 * So not even the owner holds a Payroll permission without Payroll, and a
 * permission that was removed from the registry stops working at once. Core
 * permissions are never dropped.
 */
export const effectivePermissions = (
  granted: readonly string[],
  enabledProducts: readonly ProductKey[],
): Permission[] => {
  const enabled = new Set<ProductOrCore>([CORE, ...enabledProducts]);
  return [...new Set(granted)]
    .filter(isPermission)
    .filter((permission) => enabled.has(productOf(permission)));
};

/** Strings that are not in the registry. For validating a role before it is saved. */
export const findUnknownPermissions = (
  permissions: readonly string[],
): string[] => permissions.filter((permission) => !isPermission(permission));

/**
 * What is wrong with the permissions a product manifest lists: each must be
 * in the registry, and must belong to that product. An empty list means the
 * manifest and the registry agree.
 */
export const findManifestPermissionIssues = (manifest: {
  key: ProductKey;
  permissions: readonly string[];
}): string[] => {
  const issues: string[] = [];
  for (const permission of manifest.permissions) {
    if (!isPermission(permission)) {
      issues.push(`"${permission}" is not in the permission registry`);
    } else if (productOf(permission) !== manifest.key) {
      issues.push(
        `"${permission}" belongs to ${productOf(permission)}, not to ${manifest.key}`,
      );
    }
  }
  for (const permission of permissionsOf(manifest.key)) {
    if (!manifest.permissions.includes(permission)) {
      issues.push(`"${permission}" is in the registry but not in the manifest`);
    }
  }
  return issues;
};
