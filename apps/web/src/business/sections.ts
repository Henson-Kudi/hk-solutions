import type { EntitlementView, MyAccess } from '@hk/contracts/core-api';
import { ALL_PERMISSIONS, permissionsOf } from '@hk/contracts/permissions';
import { CORE, type ProductOrCore } from '@hk/contracts/product-manifest';

/** The parts of a business the menu leads to, after Home. */
export const SECTION_KEYS = [
  'sell',
  'sales',
  'purchases',
  'banking',
  'inventory',
  'contacts',
  'accounting',
  'reports',
  'tax',
] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export type SectionGroup = 'start' | 'money' | 'books';

interface SectionDef {
  readonly key: SectionKey;
  readonly group: SectionGroup;
  /** The product it belongs to; core's are in every business. */
  readonly product: ProductOrCore;
  /** For a part of core: the resources whose permissions show it. */
  readonly resources?: readonly string[];
}

/** In the menu's order, grouped as the designs show them. */
const SECTIONS: readonly SectionDef[] = [
  { key: 'sell', group: 'start', product: 'pos' },
  { key: 'sales', group: 'money', product: 'sales' },
  { key: 'purchases', group: 'money', product: 'purchases' },
  { key: 'banking', group: 'money', product: 'banking' },
  { key: 'inventory', group: 'money', product: 'inventory' },
  { key: 'contacts', group: 'money', product: CORE, resources: ['contacts'] },
  { key: 'accounting', group: 'books', product: 'accounting' },
  { key: 'reports', group: 'books', product: CORE, resources: ['reports'] },
  { key: 'tax', group: 'books', product: 'tax' },
];

/**
 * open: usable. read_only: seen, not changed, until it is paid for.
 * locked: not in the business's plan; the owner sees it, to add it.
 */
export type SectionState = 'open' | 'read_only' | 'locked';

export interface Section {
  readonly key: SectionKey;
  readonly group: SectionGroup;
  readonly product: ProductOrCore;
  readonly state: SectionState;
}

const permissionsFor = (section: SectionDef): readonly string[] =>
  section.resources === undefined
    ? permissionsOf(section.product)
    : ALL_PERMISSIONS.filter((permission) =>
        section.resources?.includes(
          permission.slice(0, permission.indexOf(':')),
        ),
      );

const stateOf = (
  product: ProductOrCore,
  entitlements: readonly EntitlementView[],
): SectionState => {
  if (product === CORE) return 'open';
  const standing = entitlements.find(
    (each) => each.product === product,
  )?.standing;
  if (standing === undefined || standing === 'ARCHIVED') return 'locked';
  return standing === 'READ_ONLY' ? 'read_only' : 'open';
};

/**
 * The sections the person sees in this business (ADR 0135): the owner all
 * of them, anyone else those they hold a permission in. Core already drops
 * the permissions of a product the business lacks, so a member never sees
 * a locked section: only the owner, who can add it.
 *
 * The menu only guides. Each service still checks every request.
 */
export function sectionsFor(
  access: Pick<MyAccess, 'isOwner' | 'permissions'>,
  entitlements: readonly EntitlementView[],
): Section[] {
  const held = new Set(access.permissions);
  return SECTIONS.filter(
    (section) =>
      access.isOwner ||
      permissionsFor(section).some((permission) => held.has(permission)),
  ).map((section) => ({
    key: section.key,
    group: section.group,
    product: section.product,
    state: stateOf(section.product, entitlements),
  }));
}

export const isSectionKey = (value: unknown): value is SectionKey =>
  typeof value === 'string' &&
  (SECTION_KEYS as readonly string[]).includes(value);
