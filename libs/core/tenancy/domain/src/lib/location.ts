import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { TENANCY_ERRORS } from './errors';

/**
 * Branches and warehouses: the places a business works in.
 *
 *   Business
 *     └─ Branch       a location: a shop, an office. Every business has one
 *                     "main" branch from the day it is created.
 *          └─ Warehouse   where stock is kept. Core only keeps the
 *                         register of them; the stock itself belongs to
 *                         the inventory product.
 *
 * Most of what a business records carries a branch, and reports are drawn
 * per branch or for the whole business. A member can be limited to some
 * branches (core/identity).
 */
export const LOCATION_RULES = {
  nameMinLength: 2,
  nameMaxLength: 60,
  codeMinLength: 2,
  codeMaxLength: 8,
  /** Branches one business can have, archived ones not counted. A plan may allow fewer. */
  maxBranchesPerBusiness: 50,
  /** Warehouses one business can have, archived ones not counted. */
  maxWarehousesPerBusiness: 100,
} as const;

/**
 *   active     in use
 *   archived   closed: kept for the records made in it, hidden from new work
 */
export const LOCATION_STATUSES = ['active', 'archived'] as const;

export type LocationStatus = (typeof LOCATION_STATUSES)[number];

export interface Branch {
  id: string;
  name: string;
  /**
   * A short code, unique in the business: "MAIN", "DLA2". Document numbers
   * use it (INV-DLA2-2026-00012), so it is kept short and plain.
   */
  code: string;
  /** The branch the business started with. There is exactly one, and it cannot be archived. */
  isMain: boolean;
  status: LocationStatus;
  /** ISO 8601 instant. */
  createdAt: string;
  version: number;
}

export interface Warehouse {
  id: string;
  /** The branch it belongs to. A warehouse does not move between branches. */
  branchId: string;
  name: string;
  /** A short code, unique in the business. */
  code: string;
  status: LocationStatus;
  /** ISO 8601 instant. */
  createdAt: string;
  version: number;
}

/** What a business's first branch is called until its owner renames it. */
export const MAIN_BRANCH = { name: 'Main', code: 'MAIN' } as const;

const fail = (code: string, message: string): DomainError =>
  new DomainError(code, message);

/** A branch's or a warehouse's name: one line, 2 to 60 characters. */
export const parseLocationName = (input: unknown): Result<string> => {
  const name =
    typeof input === 'string'
      ? input
          .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      : '';
  const length = Array.from(name).length;
  return length >= LOCATION_RULES.nameMinLength &&
    length <= LOCATION_RULES.nameMaxLength
    ? ok(name)
    : err(
        fail(
          TENANCY_ERRORS.NAME_INVALID,
          `A name is ${LOCATION_RULES.nameMinLength} to ${LOCATION_RULES.nameMaxLength} characters.`,
        ),
      );
};

const CODE = /^[A-Z0-9]+$/;

/**
 * A branch's or a warehouse's code: 2 to 8 letters and digits, stored in
 * capitals. Only A to Z and 0 to 9, because it is printed inside document
 * numbers and typed by hand.
 */
export const parseLocationCode = (input: unknown): Result<string> => {
  const code = typeof input === 'string' ? input.trim().toUpperCase() : '';
  return code.length >= LOCATION_RULES.codeMinLength &&
    code.length <= LOCATION_RULES.codeMaxLength &&
    CODE.test(code)
    ? ok(code)
    : err(
        fail(
          TENANCY_ERRORS.CODE_INVALID,
          `A code is ${LOCATION_RULES.codeMinLength} to ${LOCATION_RULES.codeMaxLength} letters and digits.`,
        ),
      );
};

/** How names are compared, so "Douala" and " douala " are one name. */
export const locationNameKey = (name: string): string =>
  name.trim().toLowerCase();

/**
 * Whether a person may work in a branch. `branchIds` is the list their
 * membership limits them to; null or undefined means every branch.
 */
export const mayWorkInBranch = (
  branchIds: readonly string[] | null | undefined,
  branchId: string,
): boolean =>
  branchIds === null || branchIds === undefined || branchIds.includes(branchId);

export type BranchArchiveVerdict =
  | { allowed: true }
  | { allowed: false; reason: 'main' | 'has_warehouses' };

/**
 * Whether a branch may be archived. The main branch never: a business
 * always has somewhere to work. A branch with warehouses still open, not
 * until they are archived: stock would be left in a place nobody can reach.
 */
export const judgeBranchArchive = (
  branch: Pick<Branch, 'isMain'>,
  activeWarehouses: number,
): BranchArchiveVerdict => {
  if (branch.isMain) return { allowed: false, reason: 'main' };
  if (activeWarehouses > 0) return { allowed: false, reason: 'has_warehouses' };
  return { allowed: true };
};
