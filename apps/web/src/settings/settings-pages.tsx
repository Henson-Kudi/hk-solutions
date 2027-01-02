import { ApiProblem } from '@hk/client/data-client';
import { AppShell } from '@hk/client/design-system';
import {
  ChartOfAccounts,
  SettingsNav,
  chartRightsOf,
  isSettingsPageKey,
  settingsPagesFor,
  type SettingsPageKey,
} from '@hk/client/settings';
import type { BranchView, MyAccess, MyBusiness } from '@hk/contracts/core-api';
import { Navigate, Outlet, useOutletContext, useParams } from 'react-router';
import { frameworkOf } from '../app/countries';
import { AccountMenu, LoadFailedPage, Starting } from '../app/frame';
import { useServices } from '../app/services';
import { businessPath, settingsPath } from '../app/paths';
import { initialsOf } from '../business/choose-business';
import { useAccess, useBranches, useMyBusinesses } from '../business/queries';

/** What every settings page reads: useSettings(). */
export interface SettingsContext {
  readonly business: MyBusiness;
  readonly access: MyAccess;
  readonly branches: readonly BranchView[];
}

export function useSettings(): SettingsContext {
  return useOutletContext<SettingsContext>();
}

const shutOut = (error: unknown) =>
  error instanceof ApiProblem &&
  (error.problem.status === 403 || error.problem.status === 404);

/**
 * /b/:businessId/settings: the settings frame (row 4.3d), its own menu in
 * place of the business's, with a way back. A page the person may not see
 * sends them to the first one they may, or back to the business.
 */
export function SettingsLayout() {
  const { businessId = '', page } = useParams();
  const businesses = useMyBusinesses();
  const access = useAccess(businessId);
  const branches = useBranches(businessId);

  const queries = [businesses, access, branches];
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
  if (!businesses.isSuccess || !access.isSuccess || !branches.isSuccess)
    return <Starting />;
  const business = businesses.data.businesses.find(
    (each) => each.businessId === businessId,
  );
  if (business === undefined) return <Navigate to="/businesses" replace />;

  const pages = settingsPagesFor(access.data);
  const current: SettingsPageKey | null = isSettingsPageKey(page) ? page : null;
  if (current === null || !pages.includes(current)) {
    const first = pages[0];
    return (
      <Navigate
        to={
          first === undefined
            ? businessPath(businessId)
            : settingsPath(businessId, first)
        }
        replace
      />
    );
  }

  const context: SettingsContext = {
    business,
    access: access.data,
    branches: branches.data.branches,
  };
  return (
    <AppShell
      navigation={
        <SettingsNav
          business={{
            name: business.name,
            initials: initialsOf(business.name),
          }}
          pages={pages}
          current={current}
          hrefOf={(key) => settingsPath(businessId, key)}
          backHref={businessPath(businessId)}
        />
      }
      topBarEnd={
        <AccountMenu showBusinesses={businesses.data.businesses.length > 1} />
      }
    >
      <div className="mx-auto w-full max-w-5xl p-4 lg:p-8">
        <Outlet context={context} />
      </div>
    </AppShell>
  );
}

/** /b/:businessId/settings/:page: the page the layout let through. */
export function SettingsPage() {
  const { page } = useParams();
  // The layout sends every other page away before this draws.
  return page === 'accounts' ? <ChartSettingsPage /> : null;
}

/** /b/:businessId/settings/accounts: the chart of accounts. */
function ChartSettingsPage() {
  const { business, access, branches } = useSettings();
  const { chart } = useServices();
  return (
    <ChartOfAccounts
      chart={chart}
      place={{ businessId: business.businessId }}
      rights={chartRightsOf(access)}
      branches={branches.map((branch) => ({
        id: branch.id,
        name: branch.name,
      }))}
      {...frameworkProp(business.country)}
    />
  );
}

const frameworkProp = (country: string) => {
  const framework = frameworkOf(country);
  return framework === undefined ? {} : { frameworkName: framework };
};
