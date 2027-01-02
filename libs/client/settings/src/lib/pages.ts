import type { MyAccess } from '@hk/contracts/core-api';

/** The groups of the settings menu, in order, as in the designs. */
export const SETTINGS_GROUPS = [
  'business',
  'accounting',
  'sales',
  'account',
  'you',
] as const;
export type SettingsGroup = (typeof SETTINGS_GROUPS)[number];

/**
 * The settings pages that exist, each in its group, with the permission
 * that shows it. Pages join as they are built: branches in part d3.
 */
export const SETTINGS_PAGES = [
  { key: 'accounts', group: 'accounting', permission: 'accounts:view' },
] as const satisfies readonly {
  readonly key: string;
  readonly group: SettingsGroup;
  readonly permission: string;
}[];
export type SettingsPageKey = (typeof SETTINGS_PAGES)[number]['key'];

export const isSettingsPageKey = (value: unknown): value is SettingsPageKey =>
  SETTINGS_PAGES.some((page) => page.key === value);

/**
 * The pages the person sees: the owner all, anyone else those they hold
 * the permission for. The menu only guides; core checks every request.
 */
export function settingsPagesFor(
  access: Pick<MyAccess, 'isOwner' | 'permissions'>,
): SettingsPageKey[] {
  const held = new Set(access.permissions);
  return SETTINGS_PAGES.filter(
    (page) => access.isOwner || held.has(page.permission),
  ).map((page) => page.key);
}

/** What the person may do to the chart, from their permissions. */
export interface ChartRights {
  readonly add: boolean;
  readonly change: boolean;
  readonly archive: boolean;
}

export function chartRightsOf(
  access: Pick<MyAccess, 'isOwner' | 'permissions'>,
): ChartRights {
  const held = new Set(access.permissions);
  const may = (permission: string) => access.isOwner || held.has(permission);
  return {
    add: may('accounts:create'),
    change: may('accounts:update'),
    archive: may('accounts:archive'),
  };
}
