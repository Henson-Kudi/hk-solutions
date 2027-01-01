import { CompanyStep, RoleStep, SecurityGate } from '@hk/client/onboarding';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, useNavigate, useParams } from 'react-router';
import { SETUP_COUNTRIES, defaultCountry } from '../app/countries';
import { AccountMenu, LoadFailedPage, Starting } from '../app/frame';
import { useServices } from '../app/services';
import { businessPath, setupPath } from '../app/paths';
import { queryKeys, useAccess } from '../business/queries';

/**
 * /new-business: the account secured first (ADR 0095), then the company.
 * Once it exists it is listed, in setup, and the steps go on in it.
 */
export function NewBusinessPage() {
  const { security, passkeys, onboarding } = useServices();
  const queries = useQueryClient();
  const navigate = useNavigate();
  return (
    <SecurityGate
      security={security}
      passkeys={passkeys}
      topEnd={<AccountMenu />}
    >
      <CompanyStep
        countries={SETUP_COUNTRIES}
        defaultCountry={defaultCountry()}
        onboarding={onboarding}
        topEnd={<AccountMenu />}
        onStarted={({ businessId }) => {
          void queries.invalidateQueries({ queryKey: queryKeys.businesses });
          void navigate(setupPath(businessId), { replace: true });
        }}
      />
    </SecurityGate>
  );
}

const progressKey = (businessId: string) =>
  [...queryKeys.business(businessId), 'onboarding'] as const;

/**
 * /b/:businessId/setup: the steps after the company, from where the
 * business stands (GET /onboarding). Part c1 has the person's role, then
 * the books from the country's chart; the starting point, money and
 * products come in c2 and c3, and until then the person goes on to Home.
 */
export function SetupPage() {
  const { businessId = '' } = useParams();
  const { core, onboarding } = useServices();
  const queries = useQueryClient();
  const navigate = useNavigate();
  const place = { businessId };
  const progress = useQuery({
    queryKey: progressKey(businessId),
    queryFn: ({ signal }) => onboarding.progress(place, signal),
  });
  const access = useAccess(businessId);
  if (progress.isPending || access.isPending) return <Starting />;
  if (progress.isError || access.isError)
    return (
      <LoadFailedPage
        onRetry={() => {
          void progress.refetch();
          void access.refetch();
        }}
      />
    );
  if (progress.data.next !== 'books')
    return <Navigate to={businessPath(businessId)} replace />;
  return (
    <RoleStep
      initial={access.data.homeFocus}
      topEnd={<AccountMenu showBusinesses />}
      onChoose={async (focus) => {
        await core.setHomeFocus(place, focus);
        await onboarding.setUpBooks(place, { chart: { from: 'template' } });
        await queries.invalidateQueries({
          queryKey: queryKeys.business(businessId),
        });
        void navigate(businessPath(businessId), { replace: true });
      }}
    />
  );
}
