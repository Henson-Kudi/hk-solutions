import {
  ADMIN_ROUTES,
  type AdminRoute,
  type AdminRouteKind,
} from '@hk/contracts/core-api';
import {
  createPrefixTable,
  type PrefixMatch,
  type PrefixTable,
} from '@hk/platform/edge';

/**
 * Which public URL is which route of the admin gateway (ADR 0121). Every
 * one goes to core:
 *
 *   /v1/staff/roles   ->  core, asked for /staff/roles, with a staff token
 *   /v1/staff/auth/…  ->  core, with the admin gateway's own token
 *
 * The longest prefix wins, by whole segments. A path that could be read
 * two ways has no route (`@hk/platform/edge`).
 */
export interface Route {
  prefix: string;
  kind: AdminRouteKind;
}

export type RouteMatch = PrefixMatch<Route>;
export type RouteTable = PrefixTable<Route>;

export const createRouteTable = (
  routes: readonly AdminRoute[] = ADMIN_ROUTES,
): RouteTable =>
  createPrefixTable(routes.map(({ prefix, kind }) => ({ prefix, kind })));
