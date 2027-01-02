import { ApiProblem } from '@hk/client/data-client';
import {
  AppShell,
  BankIcon,
  BookIcon,
  BoxIcon,
  BranchSwitcher,
  BusinessSwitcher,
  ChartIcon,
  DocumentIcon,
  HomeIcon,
  PeopleIcon,
  SellIcon,
  SettingsIcon,
  SideNav,
  TaxIcon,
  WalletIcon,
  type NavGroup,
} from '@hk/client/design-system';
import type {
  BranchView,
  EntitlementView,
  MyAccess,
  MyBusiness,
} from '@hk/contracts/core-api';
import { useEffect, useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import {
  Navigate,
  Outlet,
  useNavigate,
  useOutletContext,
  useParams,
} from 'react-router';
import { AccountMenu, LoadFailedPage, Starting } from '../app/frame';
import { useServices } from '../app/services';
import { settingsPagesFor } from '@hk/client/settings';
import { NEW_BUSINESS_PATH, businessPath, settingsPath } from '../app/paths';
import { initialsOf } from './choose-business';
import {
  chosenBranch,
  rememberBranch,
  rememberBusiness,
  resolveBranch,
} from './choices';
import {
  useAccess,
  useBranches,
  useEntitlements,
  useMyBusinesses,
} from './queries';
import { sectionsFor, type Section, type SectionKey } from './sections';

/** What every page inside a business reads: useBusiness(). */
export interface BusinessContext {
  readonly business: MyBusiness;
  readonly access: MyAccess;
  readonly entitlements: readonly EntitlementView[];
  readonly branches: readonly BranchView[];
  /** The branch worked in, or null for all of them. */
  readonly branchId: string | null;
  readonly sections: readonly Section[];
}

export function useBusiness(): BusinessContext {
  return useOutletContext<BusinessContext>();
}

const ICONS: Record<SectionKey, ReactNode> = {
  sell: <SellIcon />,
  sales: <DocumentIcon />,
  purchases: <WalletIcon />,
  banking: <BankIcon />,
  inventory: <BoxIcon />,
  contacts: <PeopleIcon />,
  accounting: <BookIcon />,
  reports: <ChartIcon />,
  tax: <TaxIcon />,
};

/** A refusal that means the person may no longer be in this business. */
const shutOut = (error: unknown) =>
  error instanceof ApiProblem &&
  (error.problem.status === 403 || error.problem.status === 404);

/**
 * /b/:businessId: the frame of a business (row 4.2). It reads what the
 * person may do there (ADR 0135), what the business has, and its
 * branches, then draws the menu from them. A business the person has left
 * sends them back to the list.
 */
export function BusinessLayout() {
  const { businessId = '' } = useParams();
  const businesses = useMyBusinesses();
  const access = useAccess(businessId);
  const entitlements = useEntitlements(businessId);
  const branches = useBranches(businessId);
  const { storage } = useServices();

  useEffect(() => {
    if (access.isSuccess) rememberBusiness(storage, businessId);
  }, [access.isSuccess, storage, businessId]);

  const queries = [businesses, access, entitlements, branches];
  if (queries.some((query) => query.isError && shutOut(query.error)))
    return <Navigate to="/businesses" replace />;
  if (queries.some((query) => query.isError))
    return (
      <LoadFailedPage
        onRetry={() => {
          for (const query of queries) if (query.isError) void query.refetch();
        }}
      />
    );
  if (
    !businesses.isSuccess ||
    !access.isSuccess ||
    !entitlements.isSuccess ||
    !branches.isSuccess
  )
    return <Starting />;

  const business = businesses.data.businesses.find(
    (each) => each.businessId === businessId,
  );
  if (business === undefined) return <Navigate to="/businesses" replace />;

  return (
    <Frame
      // A fresh frame per business: its branch choice is its own.
      key={businessId}
      business={business}
      businesses={businesses.data.businesses}
      access={access.data}
      entitlements={entitlements.data.entitlements}
      branches={branches.data.branches}
    />
  );
}

function Frame({
  business,
  businesses,
  access,
  entitlements,
  branches,
}: {
  readonly business: MyBusiness;
  readonly businesses: readonly MyBusiness[];
  readonly access: MyAccess;
  readonly entitlements: readonly EntitlementView[];
  readonly branches: readonly BranchView[];
}) {
  const intl = useIntl();
  const navigate = useNavigate();
  const { storage } = useServices();
  const { section: current } = useParams();
  const id = business.businessId;

  // Core lists only the branches the person may work in.
  const branchIds = branches.map((branch) => branch.id);
  const allowAll = access.branchIds === null;
  const [branchId, setBranchId] = useState(() =>
    resolveBranch(chosenBranch(storage, id), branchIds, allowAll),
  );
  const sections = sectionsFor(access, entitlements);

  const home = {
    id: 'home',
    label: intl.formatMessage({ id: 'web.nav.home' }),
    href: businessPath(id),
    icon: <HomeIcon />,
    isCurrent: current === undefined,
  };
  const itemsOf = (group: Section['group']) =>
    sections
      .filter((section) => section.group === group)
      .map((section) => ({
        id: section.key,
        label: intl.formatMessage({ id: `web.nav.${section.key}` }),
        href: `${businessPath(id)}/${section.key}`,
        icon: ICONS[section.key],
        isCurrent: current === section.key,
        isLocked: section.state === 'locked',
      }));
  const groups: NavGroup[] = [
    { id: 'start', items: [home, ...itemsOf('start')] },
    ...(['money', 'books'] as const)
      .map((group) => ({
        id: group,
        label: intl.formatMessage({ id: `web.nav.${group}` }),
        items: itemsOf(group),
      }))
      .filter((group) => group.items.length > 0),
    // Settings for whoever may see one of its pages.
    ...(settingsPagesFor(access).length > 0
      ? [
          {
            id: 'settings',
            items: [
              {
                id: 'settings',
                label: intl.formatMessage({ id: 'web.nav.settings' }),
                href: settingsPath(id),
                icon: <SettingsIcon />,
              },
            ],
          },
        ]
      : []),
  ];

  const context: BusinessContext = {
    business,
    access,
    entitlements,
    branches,
    branchId,
    sections,
  };

  return (
    <AppShell
      navigation={
        <SideNav
          business={{
            name: business.name,
            initials: initialsOf(business.name),
          }}
          groups={groups}
        />
      }
      topBarStart={
        <BusinessSwitcher
          businesses={businesses.map((each) => ({
            id: each.businessId,
            name: each.name,
            initials: initialsOf(each.name),
          }))}
          currentId={id}
          onSwitch={(next) => void navigate(businessPath(next))}
          onAdd={() => void navigate(NEW_BUSINESS_PATH)}
        />
      }
      topBarMiddle={
        <BranchSwitcher
          branches={branches.map((branch) => ({
            id: branch.id,
            name: branch.name,
          }))}
          currentId={branchId}
          allowAll={allowAll}
          onSwitch={(next) => {
            rememberBranch(storage, id, next);
            setBranchId(next);
          }}
        />
      }
      topBarEnd={<AccountMenu showBusinesses={businesses.length > 1} />}
    >
      <Outlet context={context} />
    </AppShell>
  );
}
