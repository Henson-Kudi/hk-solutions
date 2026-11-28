import { type AccountType, type BranchPolicy } from '@hk/country-packs/kernel';
import {
  DomainError,
  type LocalizedText,
  type Result,
} from '@hk/platform/universal';
import { notImplemented } from './not-implemented';

/**
 * The checks on one field of an account. Used when an account is added or
 * changed, when a template is turned into a chart, and when a chart is
 * imported, so a value is judged the same way wherever it comes from.
 */

export const accountFailure: (
  code: string,
  message: string,
  details?: Record<string, string | number | boolean | null>,
) => DomainError = () => notImplemented();

/**
 * An account's code: letters, digits, ".", "-" and "_", starting with a
 * letter or a digit, at most 20 characters. Otherwise free: a business
 * numbers its accounts as it likes, unless its country's framework imposes
 * a pattern (SYSCOHADA codes start with their class digit).
 */
export const parseAccountCode: (
  input: unknown,
  pattern?: RegExp | null,
) => Result<string> = () => notImplemented();

/** An account's name: English and French are both needed. */
export const parseAccountName: (input: unknown) => Result<LocalizedText> = () =>
  notImplemented();

export const isAccountType = notImplemented as unknown as (
  value: unknown,
) => value is AccountType;

export const isBranchPolicy = notImplemented as unknown as (
  value: unknown,
) => value is BranchPolicy;

/** A subtype as the packs write them: "BANK", "VAT_OUTPUT". */
export const parseSubtype: (input: unknown) => Result<string> = () =>
  notImplemented();

/** A currency an account is restricted to, or null for none. */
export const parseAccountCurrency: (
  input: unknown,
) => Result<string | null> = () => notImplemented();

/**
 * Checks a branch policy with the list of branches that goes with it. Only
 * BRANCH_RESTRICTED has a list, and it must name at least one branch.
 */
export const parseBranchPolicy: (
  policy: unknown,
  allowedBranchIds: unknown,
) => Result<{
  branchPolicy: BranchPolicy;
  allowedBranchIds: readonly string[] | null;
}> = () => notImplemented();
