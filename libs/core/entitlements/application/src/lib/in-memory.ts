import {
  ENTITLEMENT_ERRORS,
  type AccessPolicy,
  type Claim,
} from '@hk/core/entitlements/domain';
import { DomainError } from '@hk/platform/universal';
import type {
  BusinessScope,
  ClaimRepository,
  EntitlementsAudit,
  EntitlementsAuditEvent,
  EntitlementsClock,
  EntitlementsUnitOfWork,
  PolicyStore,
  StoredPolicy,
} from './ports';

/**
 * Entitlements in memory, FOR TESTS: it passes the conformance suites
 * like every other storage. Writing claims is the server's.
 */

const keyOf = (scope: BusinessScope): string =>
  `${scope.tenantId}/${scope.businessId}`;

export interface InMemoryEntitlementsStore {
  claims: ClaimRepository;
  policies: PolicyStore;
  unitOfWork: EntitlementsUnitOfWork;
}

export const createInMemoryEntitlementsStore =
  (): InMemoryEntitlementsStore => {
    let books: Record<string, Claim[]> = {};
    let stored: StoredPolicy | null = null;
    let place: BusinessScope | null = null;
    let inSystem = false;
    const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

    const outside = (what: string): DomainError =>
      new DomainError('TRANSACTION_MISSING', 'Used outside its unit of work.', {
        kind: 'invariant',
        details: { what },
      });

    const here = (what: string): Claim[] => {
      if (!place) throw outside(what);
      return (books[keyOf(place)] ??= []);
    };

    const conflict = (code: string, message: string): DomainError =>
      new DomainError(code, message, { kind: 'conflict' });

    const claims: ClaimRepository = {
      listClaims: async () =>
        copy(
          [...here('listClaims')].sort((a, b) =>
            a.startsAt === b.startsAt
              ? a.id < b.id
                ? -1
                : 1
              : a.startsAt < b.startsAt
                ? -1
                : 1,
          ),
        ),
      findClaim: async (claimId) =>
        copy(here('findClaim').find((claim) => claim.id === claimId) ?? null),
      insertClaim: async (claim) => {
        const held = here('insertClaim');
        const same = (source: Claim['source']) =>
          claim.source === source &&
          held.some(
            (other) =>
              other.source === source && other.product === claim.product,
          );
        if (same('TRIAL')) {
          throw conflict(
            ENTITLEMENT_ERRORS.TRIAL_ALREADY_USED,
            'The business has tried this product before.',
          );
        }
        if (
          same('SUBSCRIPTION') ||
          held.some((other) => other.id === claim.id)
        ) {
          throw conflict(ENTITLEMENT_ERRORS.FIELD_INVALID, 'The claim exists.');
        }
        held.push(copy(claim));
      },
      findSubscriptionClaim: async (product) =>
        copy(
          here('findSubscriptionClaim').find(
            (claim) =>
              claim.source === 'SUBSCRIPTION' && claim.product === product,
          ) ?? null,
        ),
      updateClaimTerms: async (claimId, terms) => {
        const claim = here('updateClaimTerms').find(
          (each) => each.id === claimId,
        );
        if (claim) {
          claim.included = copy(terms.included);
          claim.startsAt = terms.startsAt;
          claim.endsAt = terms.endsAt;
        }
      },
      revokeClaim: async (claimId, at, by) => {
        const claim = here('revokeClaim').find((each) => each.id === claimId);
        if (claim && claim.revokedAt === null) {
          claim.revokedAt = at;
          claim.revokedBy = by;
        }
      },
    };

    const policies: PolicyStore = {
      getPolicy: async () => {
        // Read in a unit of work of either kind: it belongs to no business.
        if (!inSystem && !place) throw outside('getPolicy');
        return copy(stored);
      },
      savePolicy: async (policy: AccessPolicy, version) => {
        if (!inSystem) throw outside('savePolicy');
        if ((stored?.version ?? 0) !== version) {
          throw conflict(
            ENTITLEMENT_ERRORS.CHANGED_MEANWHILE,
            'Someone else changed it first.',
          );
        }
        stored = { policy: copy(policy), version: version + 1 };
        return copy(stored);
      },
    };

    const nested = (): DomainError =>
      new DomainError(
        'TRANSACTION_KIND_MISMATCH',
        'A unit of work of another kind is already open.',
        { kind: 'invariant' },
      );

    const unitOfWork: EntitlementsUnitOfWork = {
      tenant: async (scope, action) => {
        if (inSystem) throw nested();
        if (place) {
          if (keyOf(place) !== keyOf(scope)) throw nested();
          return action();
        }
        const before = copy(books);
        place = scope;
        try {
          return await action();
        } catch (error) {
          books = before;
          throw error;
        } finally {
          place = null;
        }
      },
      system: async (action) => {
        if (place || inSystem) throw nested();
        const before = copy(stored);
        inSystem = true;
        try {
          return await action();
        } catch (error) {
          stored = before;
          throw error;
        } finally {
          inSystem = false;
        }
      },
    };

    return { claims, policies, unitOfWork };
  };

/** A clock FOR TESTS that moves only when told. */
export const createFixedEntitlementsClock = (
  start = '2026-03-15T09:00:00.000Z',
): EntitlementsClock & { set(now: string): void } => {
  let current = start;
  return {
    now: () => current,
    set: (now) => {
      current = now;
    },
  };
};

export const createRecordingEntitlementsAudit = (): EntitlementsAudit & {
  events: EntitlementsAuditEvent[];
} => {
  const events: EntitlementsAuditEvent[] = [];
  return {
    events,
    record: async (event) => {
      events.push(event);
    },
  };
};
