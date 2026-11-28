import { type ChartTemplate, type SystemRole } from '@hk/country-packs/kernel';
import { type Result } from '@hk/platform/universal';
import { type Account } from './account';
import { type ChartRules } from './chart-rules';
import { notImplemented } from './not-implemented';

/**
 * Importing a chart of accounts from a CSV file.
 *
 * A business that already keeps books brings its own chart. The file has
 * one account per row and a header row naming the columns:
 *
 *   code      required
 *   name      required, or name_en and name_fr for the two languages
 *   type      required: ASSET, LIABILITY, EQUITY, INCOME or EXPENSE
 *   parent    the code of the account above it; empty for a top-level one
 *   subtype   optional; a sub-account has its parent's, a top-level one "GENERAL"
 *   role      optional: a system role this account holds
 *   currency  optional: a three-letter code
 *
 * Columns may come in any order, with a comma or a semicolon between them
 * (spreadsheets in French use the semicolon). Reading is in two steps: the
 * file becomes rows, then the rows and a mapping of roles become a chart.
 * Between the two, the person is shown which roles their products need and
 * which accounts could hold them.
 */

/** One row of the file, as text. Nothing is checked yet. */
export interface ChartImportRow {
  /** The line of the file it came from, the header being line 1. */
  line: number;
  code: string;
  nameEn: string;
  nameFr: string;
  type: string;
  parentCode: string | null;
  subtype: string | null;
  role: string | null;
  currency: string | null;
}

/** The largest file read, in characters. A chart is a few hundred lines. */
export const CHART_IMPORT_MAX_LENGTH = 2_000_000;

/** Reads a CSV file into rows. Checks its shape, not what the rows say. */
export const parseChartCsv: (text: unknown) => Result<ChartImportRow[]> = () =>
  notImplemented();

export interface ChartImportOptions extends ChartRules {
  newId: () => string;
  /**
   * Which account holds which role, by code. It is added to the roles the
   * file itself names, and wins where the two disagree.
   */
  roleMapping?: Readonly<Record<string, string>>;
  /** The roles the business's products need. Every one must end up held. */
  requiredRoles: readonly SystemRole[];
}

/**
 * The roles, of those needed, that would be left without an account if the
 * rows were imported with this mapping. For the screen that asks the
 * person to map them.
 */
export const unmappedRoles: (
  rows: readonly ChartImportRow[],
  mapping: Readonly<Record<string, string>>,
  required: readonly SystemRole[],
) => SystemRole[] = () => notImplemented();

/**
 * Suggests which of the file's accounts could hold each role, by looking
 * for the code the country's template uses for it. Only accounts with no
 * sub-accounts in the file are suggested, and never one the file already
 * gives a role.
 */
export const suggestRoleMapping: (
  rows: readonly ChartImportRow[],
  template: ChartTemplate,
  roles: readonly SystemRole[],
) => Record<string, string> = () => notImplemented();

/**
 * Turns rows into a chart. Every rule of a chart is checked, and every
 * role the business's products need must be held, or nothing is returned.
 */
export const planChartImport: (
  rows: readonly ChartImportRow[],
  options: ChartImportOptions,
) => Result<Account[]> = () => notImplemented();
