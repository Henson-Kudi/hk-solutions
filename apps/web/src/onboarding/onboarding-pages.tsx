import {
  CompanyStep,
  MoneyStep,
  OpeningBalancesStep,
  ProductsStep,
  RoleStep,
  STARTING_POINTS,
  SecurityGate,
  StartStep,
  StartingMoneyStep,
  type StartingPoint,
} from '@hk/client/onboarding';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Navigate,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router';
import { SETUP_COUNTRIES, defaultCountry } from '../app/countries';
import { AccountMenu, LoadFailedPage, Starting } from '../app/frame';
import { useServices } from '../app/services';
import { businessPath, setupPath, setupStepPath } from '../app/paths';
import {
  queryKeys,
  useAccess,
  useBranches,
  useBusinessDetails,
  useMyBusinesses,
} from '../business/queries';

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
 * business stands (GET /onboarding): the person's role, then the books
 * from the country's chart, then the starting point, the money, the
 * starting money or the opening balances, and the products, which open
 * the business and lead Home.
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
  // Books set up and products still to choose: the steps between them
  // keep nothing on the server yet, so they start again from the first.
  if (progress.data.next === 'products')
    return <Navigate to={setupStepPath(businessId, 'start')} replace />;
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
        void navigate(setupStepPath(businessId, 'start'), { replace: true });
      }}
    />
  );
}

const isStartingPoint = (value: string | null): value is StartingPoint =>
  STARTING_POINTS.some((point) => point === value);

/**
 * /b/:businessId/setup/start: a new business, or one moving its books to
 * HK. The choice travels in the address to the steps after it.
 */
export function StartingPointPage() {
  const { businessId = '' } = useParams();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const from = search.get('from');
  return (
    <StartStep
      initial={isStartingPoint(from) ? from : null}
      topEnd={<AccountMenu showBusinesses />}
      onChoose={(point) =>
        void navigate(setupStepPath(businessId, 'money', point))
      }
    />
  );
}

/**
 * /b/:businessId/setup/money: the business's tills, banks and wallets,
 * added to its chart beneath the accounts of its country's template.
 */
export function MoneyPage() {
  const { businessId = '' } = useParams();
  const [search] = useSearchParams();
  const { chart } = useServices();
  const navigate = useNavigate();
  const businesses = useMyBusinesses();
  const from = search.get('from');
  if (!isStartingPoint(from))
    return <Navigate to={setupStepPath(businessId, 'start')} replace />;
  if (businesses.isPending) return <Starting />;
  if (businesses.isError)
    return <LoadFailedPage onRetry={() => void businesses.refetch()} />;
  const business = businesses.data.businesses.find(
    (one) => one.businessId === businessId,
  );
  // A business started a moment ago may be missing from the list kept
  // from before: wait for the list being fetched again.
  if (business === undefined && businesses.isFetching) return <Starting />;
  const country = SETUP_COUNTRIES.find((one) => one.code === business?.country);
  if (country === undefined)
    return <Navigate to={businessPath(businessId)} replace />;
  return (
    <MoneyStep
      country={country}
      chart={chart}
      place={{ businessId }}
      startingPoint={from}
      topEnd={<AccountMenu showBusinesses />}
      onBack={() => void navigate(setupStepPath(businessId, 'start', from))}
      onContinue={() =>
        void navigate(
          setupStepPath(
            businessId,
            from === 'new' ? 'starting-money' : 'opening-balances',
            from,
          ),
        )
      }
    />
  );
}

/** Today where the person is, as "2027-01-02". */
function todayHere(): string {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** Today in a time zone, as "2027-01-02". */
function todayIn(timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: string) =>
    parts.find((one) => one.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Step 5 of a business moving in: its opening balances, in its main branch. */
export function OpeningBalancesPage() {
  const { businessId = '' } = useParams();
  const [search] = useSearchParams();
  const { chart, ledger } = useServices();
  const navigate = useNavigate();
  const details = useBusinessDetails(businessId);
  const branches = useBranches(businessId);
  // A new business gives its starting money instead (c2b).
  if (search.get('from') !== 'existing')
    return <Navigate to={setupStepPath(businessId, 'start')} replace />;
  if (details.isPending || branches.isPending) return <Starting />;
  if (details.isError || branches.isError)
    return (
      <LoadFailedPage
        onRetry={() => {
          void details.refetch();
          void branches.refetch();
        }}
      />
    );
  const business = details.data;
  const country = SETUP_COUNTRIES.find((one) => one.code === business.country);
  const main = branches.data.branches.find((one) => one.isMain);
  if (country === undefined || main === undefined)
    return <Navigate to={businessPath(businessId)} replace />;
  const next = () =>
    void navigate(setupStepPath(businessId, 'products', 'existing'));
  return (
    <OpeningBalancesStep
      country={country}
      chart={chart}
      ledger={ledger}
      place={{ businessId }}
      currency={business.currency}
      legalForm={business.legalForm}
      fiscalYearStartMonth={business.fiscalYearStartMonth}
      branchId={main.id}
      today={todayIn(business.timeZone)}
      topEnd={<AccountMenu showBusinesses />}
      onBack={() =>
        void navigate(setupStepPath(businessId, 'money', 'existing'))
      }
      onContinue={next}
      onSkip={next}
    />
  );
}

/** Step 5 of a new business: its starting money, into its main branch. */
export function StartingMoneyPage() {
  const { businessId = '' } = useParams();
  const [search] = useSearchParams();
  const { chart, ledger } = useServices();
  const navigate = useNavigate();
  const businesses = useMyBusinesses();
  const branches = useBranches(businessId);
  // A business that was running already gives its balances instead (c2c).
  if (search.get('from') !== 'new')
    return <Navigate to={setupStepPath(businessId, 'start')} replace />;
  if (businesses.isPending || branches.isPending) return <Starting />;
  if (businesses.isError || branches.isError)
    return (
      <LoadFailedPage
        onRetry={() => {
          void businesses.refetch();
          void branches.refetch();
        }}
      />
    );
  const business = businesses.data.businesses.find(
    (one) => one.businessId === businessId,
  );
  if (business === undefined && businesses.isFetching) return <Starting />;
  const country = SETUP_COUNTRIES.find((one) => one.code === business?.country);
  const main = branches.data.branches.find((one) => one.isMain);
  if (business === undefined || country === undefined || main === undefined)
    return <Navigate to={businessPath(businessId)} replace />;
  const next = () =>
    void navigate(setupStepPath(businessId, 'products', 'new'));
  return (
    <StartingMoneyStep
      country={country}
      chart={chart}
      ledger={ledger}
      place={{ businessId }}
      currency={business.currency}
      branchId={main.id}
      today={todayHere()}
      topEnd={<AccountMenu showBusinesses />}
      onBack={() => void navigate(setupStepPath(businessId, 'money', 'new'))}
      onContinue={next}
      onSkip={next}
    />
  );
}

/**
 * The last step: the products the business switches on, and their trial.
 * It opens the business to its team, then Home. Back goes to the step
 * before it, starting money or opening balances.
 */
export function ProductsPage() {
  const { businessId = '' } = useParams();
  const [search] = useSearchParams();
  const { billing, onboarding } = useServices();
  const queries = useQueryClient();
  const navigate = useNavigate();
  const access = useAccess(businessId);
  const from = search.get('from');
  const startingPoint = isStartingPoint(from) ? from : undefined;
  if (access.isPending) return <Starting />;
  if (access.isError)
    return <LoadFailedPage onRetry={() => void access.refetch()} />;
  return (
    <ProductsStep
      billing={billing}
      onboarding={onboarding}
      place={{ businessId }}
      focus={access.data.homeFocus}
      startingPoint={startingPoint}
      topEnd={<AccountMenu showBusinesses />}
      onBack={() =>
        void navigate(
          startingPoint === 'existing'
            ? setupStepPath(businessId, 'opening-balances', 'existing')
            : setupStepPath(businessId, 'starting-money', 'new'),
        )
      }
      onDone={() => {
        // Open now, with its products: every answer about it changes.
        void queries
          .invalidateQueries({ queryKey: queryKeys.business(businessId) })
          .then(() =>
            queries.invalidateQueries({ queryKey: queryKeys.businesses }),
          )
          .then(() => navigate(businessPath(businessId), { replace: true }));
      }}
    />
  );
}
