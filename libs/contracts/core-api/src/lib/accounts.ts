import { PRODUCT_KEYS } from '@hk/contracts/product-manifest';
import { z } from 'zod';
import { IMPORTED_CHART_MAX_LENGTH } from './onboarding';

/**
 * The chart of accounts of a business (ADR 0027, ADR 0028, ADR 0104), under
 * /accounts, a prefix of the `business` kind.
 *
 * The chart itself is made once, while the business is set up
 * (CORE_ONBOARDING_ROUTES.books). Here it is read and changed.
 *
 * Every route but the preview takes `branchId`: the branch the person acts
 * for. Someone whose membership limits them to branches must name one of
 * theirs; left out, the person acts for the whole business.
 */
export const ACCOUNTS_PREFIX = '/accounts';

export const CORE_ACCOUNT_ROUTES = {
  /** GET: the chart, by code. `accounts:view`. POST: adds one. `accounts:create`. */
  accounts: '/accounts',
  /**
   * PATCH: its name, code, currency... `accounts:update`. DELETE: one never
   * used. `accounts:archive`.
   */
  account: '/accounts/:accountId',
  /** POST: closes one whose balance is zero. `accounts:archive`. */
  archive: '/accounts/:accountId/archive',
  /** POST: opens it again. `accounts:archive`. */
  restore: '/accounts/:accountId/restore',
  /** PUT: which account plays a role, such as "ar.trade". `accounts:update`. */
  role: '/accounts/roles/:role',
  /**
   * GET: the roles of core and of `?products=` that no account plays yet,
   * each with the country's account for it (ADR 0145). `accounts:view`.
   */
  missingRoles: '/accounts/roles/missing',
  /** POST: reads a CSV file and says what is missing. Stores nothing. `accounts:create`. */
  importPreview: '/accounts/import/preview',
} as const;

/**
 * Core checks what each value means with a code of its own ("the code is
 * taken", "the type of its parent"); here only the shape is checked.
 */
const text = (max: number) => z.string().min(1).max(max);
const branchId = z.uuid();

const accountType = z.enum([
  'ASSET',
  'LIABILITY',
  'EQUITY',
  'INCOME',
  'EXPENSE',
]);

/**
 * What branches may do with an account. `INHERIT`: as the account above it.
 * `BRANCH_EXTENDABLE`: they may add accounts of their own beneath it.
 * `BRANCH_RESTRICTED`: only those named see it. `HIDDEN_IN_BRANCHES`: none.
 */
const branchPolicy = z.enum([
  'INHERIT',
  'BRANCH_EXTENDABLE',
  'BRANCH_RESTRICTED',
  'HIDDEN_IN_BRANCHES',
]);

/** A name in each language: English and French always, Arabic if given. */
const nameView = z.object({
  en: z.string(),
  fr: z.string(),
  ar: z.string().optional(),
});
const name = z.strictObject({
  en: text(300),
  fr: text(300),
  ar: text(300).optional(),
});

export const listAccountsQuery = z.strictObject({
  branchId: branchId.optional(),
  /** In an address: "?includeArchived=true". Left out: only those in use. */
  includeArchived: z.enum(['true', 'false']).optional(),
});
export type ListAccountsQuery = z.infer<typeof listAccountsQuery>;

/** Who a change is made for, in the address of every change. */
export const actingBranchQuery = z.strictObject({
  branchId: branchId.optional(),
});
export type ActingBranchQuery = z.infer<typeof actingBranchQuery>;

const choices = {
  code: text(100),
  name,
  subtype: text(100),
  frameworkClass: text(50).nullable(),
  /** Keeps the account in one currency: a bank account's, for example. */
  currency: z.string().length(3).nullable(),
  branchPolicy,
  /** The branches of a `BRANCH_RESTRICTED` account. */
  allowedBranchIds: z.array(branchId).max(1000).nullable(),
};

export const addAccountRequest = z.strictObject({
  code: choices.code,
  name,
  /** The account it sits beneath. Left out: none. */
  parentId: z.uuid().nullable().optional(),
  /** Needed without a parent. With one, it is the parent's. */
  type: accountType.optional(),
  subtype: choices.subtype.optional(),
  frameworkClass: choices.frameworkClass.optional(),
  currency: choices.currency.optional(),
  branchPolicy: branchPolicy.optional(),
  allowedBranchIds: choices.allowedBranchIds.optional(),
  /**
   * True for the first account beneath one in use: it takes over the
   * balance and the role of that one, which is posted to no more. Without
   * it, such a request is refused with ACCOUNTS_PARENT_NEEDS_HEIR.
   */
  takesOverParent: z.boolean().optional(),
});
export type AddAccountRequest = z.infer<typeof addAccountRequest>;

/** What is left out stays as it is. Type, parent and role do not change here. */
export const changeAccountRequest = z
  .strictObject({
    ...z.strictObject(choices).partial().shape,
    /** The version that was read: refused with 409 if it changed since. */
    version: z.number().int().positive(),
  })
  .refine(
    (value) =>
      Object.entries(value).some(
        ([field, given]) => field !== 'version' && given !== undefined,
      ),
    'changes nothing',
  );
export type ChangeAccountRequest = z.infer<typeof changeAccountRequest>;

export const assignRoleRequest = z.strictObject({
  /** The account to play it, or null for none. */
  accountId: z.uuid().nullable(),
});
export type AssignRoleRequest = z.infer<typeof assignRoleRequest>;

export const previewChartImportRequest = z.strictObject({
  csv: text(IMPORTED_CHART_MAX_LENGTH),
  /** Which account, by code, plays each role. */
  roleMapping: z.record(text(100), text(100)).optional(),
});
export type PreviewChartImportRequest = z.infer<
  typeof previewChartImportRequest
>;

export const accountView = z.object({
  id: z.uuid(),
  code: z.string(),
  name: nameView,
  type: accountType,
  subtype: z.string(),
  frameworkClass: z.string().nullable(),
  parentId: z.uuid().nullable(),
  /** False for an account with others beneath it: nothing is posted to it. */
  isPostable: z.boolean(),
  /** What HK posts to it for: "ar.trade". */
  systemRole: z.string().nullable(),
  /** Its code, role and subtype are fixed, and it cannot be removed. */
  locked: z.boolean(),
  branchPolicy,
  allowedBranchIds: z.array(z.uuid()).nullable(),
  /** The branch that added it for itself, or null. */
  ownerBranchId: z.uuid().nullable(),
  currency: z.string().nullable(),
  status: z.enum(['ACTIVE', 'ARCHIVED']),
  version: z.number().int(),
});
export type AccountView = z.infer<typeof accountView>;

export const accountList = z.object({ accounts: z.array(accountView) });
export type AccountList = z.infer<typeof accountList>;

export const accountAdded = z.object({
  account: accountView,
  /** What it took over from the account above it, or null. */
  takeover: z
    .object({
      fromAccountId: z.uuid(),
      role: z.string().nullable(),
      /** A journal moved the balance to it, dated today. */
      balanceMoved: z.boolean(),
    })
    .nullable(),
});
export type AccountAdded = z.infer<typeof accountAdded>;

export const roleAssigned = z.object({
  /** The account that gave the role up, or null. */
  previous: accountView.nullable(),
  /** The account that plays it now. Null when it already did, or none does. */
  holder: accountView.nullable(),
});
export type RoleAssigned = z.infer<typeof roleAssigned>;

/** In an address: "?products=sales,inventory". */
export const missingRolesQuery = z.strictObject({
  products: z
    .string()
    .max(500)
    .transform((value) => value.split(','))
    .pipe(z.array(z.enum(PRODUCT_KEYS)).min(1).max(PRODUCT_KEYS.length)),
});
export type MissingRolesQuery = z.infer<typeof missingRolesQuery>;

export const missingRolesView = z.object({
  /** Core's first, then each product's in the order asked. */
  roles: z.array(
    z.object({
      role: z.string(),
      /** The account of the country's chart that plays it, or null. */
      template: z.object({ code: z.string(), name: nameView }).nullable(),
    }),
  ),
});
export type MissingRolesView = z.infer<typeof missingRolesView>;

export const chartImportPreview = z.object({
  /** How many accounts the file holds. */
  accounts: z.number().int(),
  /** Each of them, in the file's order, to choose from for a role. */
  rows: z.array(
    z.object({
      code: z.string(),
      name: nameView,
      /** As the file writes it: checked when the chart is imported. */
      type: z.string(),
      parentCode: z.string().nullable(),
      /** The role the file gives it. */
      role: z.string().nullable(),
      /** No account of the file is beneath it. */
      isPostable: z.boolean(),
    }),
  ),
  /** Roles the business's products need that no account in it plays yet. */
  unmappedRoles: z.array(z.string()),
  /** For those, the accounts of the file that may suit, by code. */
  suggestedMapping: z.record(z.string(), z.string()),
});
export type ChartImportPreview = z.infer<typeof chartImportPreview>;
