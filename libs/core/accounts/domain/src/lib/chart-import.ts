import {
  isSystemRole,
  type ChartTemplate,
  type SystemRole,
} from '@hk/country-packs/kernel';
import { err, localizedText, ok, type Result } from '@hk/platform/universal';
import Papa from 'papaparse';
import { ACCOUNT_RULES, type Account } from './account';
import { findChartIssues, type ChartRules } from './chart-rules';
import { ACCOUNT_ERRORS } from './errors';
import { accountFailure, isAccountType } from './fields';
import { missingRoles } from './template';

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

const invalid = (
  reason: string,
  line: number | null = null,
  extra: Record<string, string | number> = {},
) =>
  accountFailure(
    ACCOUNT_ERRORS.IMPORT_INVALID,
    'The file could not be read as a chart of accounts.',
    // The line and why. Never the cell's own text.
    { reason, line, ...extra },
  );

const HEADERS: Record<string, keyof ChartImportRow | 'name'> = {
  code: 'code',
  name: 'name',
  name_en: 'nameEn',
  name_fr: 'nameFr',
  type: 'type',
  parent: 'parentCode',
  parent_code: 'parentCode',
  subtype: 'subtype',
  role: 'role',
  system_role: 'role',
  currency: 'currency',
};

/** Reads a CSV file into rows. Checks its shape, not what the rows say. */
export const parseChartCsv = (text: unknown): Result<ChartImportRow[]> => {
  if (typeof text !== 'string' || text.trim() === '') {
    return err(invalid('empty'));
  }
  if (text.length > CHART_IMPORT_MAX_LENGTH) return err(invalid('too_large'));

  // A file saved by a spreadsheet often starts with a byte-order mark.
  const parsed = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), {
    skipEmptyLines: 'greedy',
  });
  const fatal = parsed.errors.find((error) => error.type === 'Quotes');
  if (fatal) return err(invalid('quotes', (fatal.row ?? 0) + 1));

  const [header, ...lines] = parsed.data;
  if (!header) return err(invalid('empty'));
  const columns = header.map(
    (cell) =>
      HEADERS[
        cell
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, '_')
      ],
  );
  if (columns.some((column) => column === undefined)) {
    return err(invalid('unknown_column', 1));
  }
  if (new Set(columns).size !== columns.length) {
    return err(invalid('duplicate_column', 1));
  }
  const hasName =
    columns.includes('name') ||
    (columns.includes('nameEn') && columns.includes('nameFr'));
  if (!columns.includes('code') || !columns.includes('type') || !hasName) {
    return err(invalid('missing_column', 1));
  }
  if (lines.length === 0) return err(invalid('no_rows'));
  if (lines.length > ACCOUNT_RULES.maxAccounts) {
    return err(
      invalid('too_many_rows', null, { max: ACCOUNT_RULES.maxAccounts }),
    );
  }

  const rows: ChartImportRow[] = [];
  for (const [index, cells] of lines.entries()) {
    const line = index + 2;
    if (cells.length > columns.length)
      return err(invalid('too_many_cells', line));
    const cell = (column: keyof ChartImportRow | 'name'): string => {
      const at = columns.indexOf(column);
      return at < 0 ? '' : (cells[at] ?? '').trim();
    };
    const name = cell('name');
    const optional = (column: keyof ChartImportRow): string | null =>
      cell(column) === '' ? null : cell(column);
    rows.push({
      line,
      code: cell('code'),
      // One name serves both languages until the business translates it.
      nameEn: cell('nameEn') || name || cell('nameFr'),
      nameFr: cell('nameFr') || name || cell('nameEn'),
      type: cell('type').toUpperCase(),
      parentCode: optional('parentCode'),
      subtype: optional('subtype')?.toUpperCase() ?? null,
      role: optional('role'),
      currency: optional('currency')?.toUpperCase() ?? null,
    });
  }
  return ok(rows);
};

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

/** The role each code holds once the file's own roles and the mapping are combined. */
const rolesByCode = (
  rows: readonly ChartImportRow[],
  mapping: Readonly<Record<string, string>>,
): Map<string, string> => {
  const mapped = new Set(Object.keys(mapping));
  const byCode = new Map<string, string>();
  for (const row of rows) {
    // A role the mapping places elsewhere is not also kept where the file had it.
    if (row.role !== null && !mapped.has(row.role))
      byCode.set(row.code, row.role);
  }
  for (const [role, code] of Object.entries(mapping)) byCode.set(code, role);
  return byCode;
};

/**
 * The roles, of those needed, that would be left without an account if the
 * rows were imported with this mapping. For the screen that asks the
 * person to map them.
 */
export const unmappedRoles = (
  rows: readonly ChartImportRow[],
  mapping: Readonly<Record<string, string>>,
  required: readonly SystemRole[],
): SystemRole[] => {
  const held = new Set(rolesByCode(rows, mapping).values());
  return [...new Set(required)].filter((role) => !held.has(role));
};

/**
 * Suggests which of the file's accounts could hold each role, by looking
 * for the code the country's template uses for it. Only accounts with no
 * sub-accounts in the file are suggested, and never one the file already
 * gives a role.
 */
export const suggestRoleMapping = (
  rows: readonly ChartImportRow[],
  template: ChartTemplate,
  roles: readonly SystemRole[],
): Record<string, string> => {
  const parents = new Set(rows.map((row) => row.parentCode));
  const suggestions: Record<string, string> = {};
  for (const role of unmappedRoles(rows, {}, roles)) {
    const code = template.accounts.find(
      (item) => item.systemRole === role,
    )?.code;
    const row = rows.find((item) => item.code === code);
    if (row && row.role === null && !parents.has(row.code)) {
      suggestions[role] = row.code;
    }
  }
  return suggestions;
};

/**
 * Turns rows into a chart. Every rule of a chart is checked, and every
 * role the business's products need must be held, or nothing is returned.
 */
export const planChartImport = (
  rows: readonly ChartImportRow[],
  options: ChartImportOptions,
): Result<Account[]> => {
  if (rows.length === 0) return err(invalid('no_rows'));
  const mapping = options.roleMapping ?? {};
  const lineOf = new Map<string, number>();
  for (const row of rows) {
    if (lineOf.has(row.code)) return err(invalid('code_duplicate', row.line));
    lineOf.set(row.code, row.line);
  }
  for (const [role, code] of Object.entries(mapping)) {
    if (!isSystemRole(role)) return err(invalid('role_unknown'));
    if (!lineOf.has(code)) return err(invalid('role_account_missing'));
  }

  const ids = new Map(rows.map((row) => [row.code, options.newId()]));
  const byCode = new Map(rows.map((row) => [row.code, row]));
  const parents = new Set(rows.map((row) => row.parentCode));
  const roles = rolesByCode(rows, mapping);

  const chart: Account[] = [];
  for (const row of rows) {
    if (!isAccountType(row.type)) return err(invalid('type_invalid', row.line));
    if (row.parentCode !== null && !byCode.has(row.parentCode)) {
      return err(invalid('parent_missing', row.line));
    }
    if (row.nameEn === '' || row.nameFr === '') {
      return err(invalid('name_invalid', row.line));
    }
    const role = roles.get(row.code) ?? null;
    if (role !== null && !isSystemRole(role)) {
      return err(invalid('role_unknown', row.line));
    }
    // A sub-account with no subtype of its own takes the nearest one above it.
    let subtype = row.subtype;
    let above = row.parentCode;
    const seen = new Set<string>([row.code]);
    while (subtype === null && above !== null && !seen.has(above)) {
      seen.add(above);
      const parent = byCode.get(above);
      subtype = parent?.subtype ?? null;
      above = parent?.parentCode ?? null;
    }
    chart.push({
      id: ids.get(row.code) as string,
      code: row.code,
      name: localizedText(row.nameEn, row.nameFr),
      type: row.type,
      subtype: subtype ?? 'GENERAL',
      frameworkClass: null,
      parentId:
        row.parentCode === null ? null : (ids.get(row.parentCode) as string),
      isPostable: !parents.has(row.code),
      systemRole: role,
      // An imported chart is the business's own: nothing in it is locked.
      locked: false,
      branchPolicy: 'INHERIT',
      allowedBranchIds: null,
      ownerBranchId: null,
      currency: row.currency,
      status: 'ACTIVE',
      version: 1,
    });
  }

  const issue = findChartIssues(chart, options)[0];
  if (issue) {
    const account = chart.find((item) => item.id === issue.accountId);
    return err(
      invalid(issue.kind, account ? (lineOf.get(account.code) ?? null) : null),
    );
  }
  const missing = missingRoles(chart, options.requiredRoles);
  if (missing.length > 0) {
    return err(
      accountFailure(
        ACCOUNT_ERRORS.IMPORT_ROLES_UNMAPPED,
        'Some roles your products need are not on any account. Choose an account for each.',
        { count: missing.length, first: missing[0] ?? null },
      ),
    );
  }
  return ok(chart);
};
