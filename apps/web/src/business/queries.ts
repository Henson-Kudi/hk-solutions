import { ApiProblem } from '@hk/client/data-client';
import { QueryClient, useQuery } from '@tanstack/react-query';
import { useServices } from '../app/services';

/**
 * The cache's keys. Everything about a business sits under its id, so
 * leaving it, or signing out, drops it in one go.
 */
export const queryKeys = {
  businesses: ['me', 'businesses'] as const,
  business: (businessId: string) => ['business', businessId] as const,
  details: (businessId: string) => ['business', businessId, 'details'] as const,
  access: (businessId: string) => ['business', businessId, 'access'] as const,
  entitlements: (businessId: string) =>
    ['business', businessId, 'entitlements'] as const,
  branches: (businessId: string) =>
    ['business', businessId, 'branches'] as const,
};

/**
 * Tries again only when no answer came, twice: a refusal (4xx) says the
 * same the second time.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        retry: (failures, error) =>
          failures < 2 &&
          !(error instanceof ApiProblem && error.problem.status < 500),
      },
    },
  });
}

export function useMyBusinesses() {
  const { core } = useServices();
  return useQuery({
    queryKey: queryKeys.businesses,
    queryFn: ({ signal }) => core.myBusinesses(signal),
  });
}

export function useAccess(businessId: string) {
  const { core } = useServices();
  return useQuery({
    queryKey: queryKeys.access(businessId),
    queryFn: ({ signal }) => core.access({ businessId }, signal),
  });
}

export function useEntitlements(businessId: string) {
  const { core } = useServices();
  return useQuery({
    queryKey: queryKeys.entitlements(businessId),
    queryFn: ({ signal }) => core.entitlements({ businessId }, signal),
  });
}

/** The business itself: its legal form, time zone and fiscal year. */
export function useBusinessDetails(businessId: string) {
  const { core } = useServices();
  return useQuery({
    queryKey: queryKeys.details(businessId),
    queryFn: ({ signal }) => core.business({ businessId }, signal),
  });
}

export function useBranches(businessId: string) {
  const { core } = useServices();
  return useQuery({
    queryKey: queryKeys.branches(businessId),
    queryFn: ({ signal }) => core.branches({ businessId }, signal),
  });
}
