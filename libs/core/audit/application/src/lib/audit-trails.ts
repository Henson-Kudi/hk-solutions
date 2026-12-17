import {
  AUDIT_ERRORS,
  accountAuditScope,
  type AuditEvent,
  type AuditScope,
} from '@hk/core/audit/domain';
import { DomainError } from '@hk/platform/universal';
import type { AuditLog } from './audit-log';

/**
 * Reading the audit trails (ADR 0108): a business's, for those allowed to
 * see it, and a person's own account trail, for that person.
 *
 * Neither runs offline: the trails are kept on the server only.
 */
export const AUDIT_TRAIL_USE_CASES = {
  listBusiness: { name: 'core.audit.list_business', offline: false },
  listMine: { name: 'core.audit.list_mine', offline: false },
} as const;

/** The permission that reads a business's trail (@hk/contracts/permissions). The owner needs none. */
export const AUDIT_VIEW_PERMISSION = 'audit:view';

/** Who is asking, as their membership stands now. */
export interface AuditTrailActor {
  userId: string;
  isOwner: boolean;
  permissions: readonly string[];
  /** The branches they are limited to; null or left out when not limited. */
  branchIds?: readonly string[] | null;
}

/**
 * Runs a read as one unit: inside one business for its trail, outside any
 * business for a person's own.
 */
export interface AuditTrailsUnitOfWork {
  tenant<T>(scope: AuditScope, action: () => Promise<T>): Promise<T>;
  system<T>(action: () => Promise<T>): Promise<T>;
}

export interface AuditTrailsOptions {
  /** The trails of businesses. */
  business: AuditLog;
  /** The trails of accounts (ADR 0023). */
  account: AuditLog;
  /** Rejects someone who may not be in the business now. */
  gate: { enter(actor: AuditTrailActor): Promise<void> };
  unitOfWork: AuditTrailsUnitOfWork;
}

/** One page of a trail. */
export interface AuditPageQuery {
  /** 'asc', the default, is oldest first; 'desc' is newest first. */
  order?: 'asc' | 'desc';
  /** Only events after this sequence. */
  after?: number;
  /** Only events before this sequence. */
  before?: number;
  /** 1 to 100. Defaults to 50. */
  limit?: number;
}

export interface AuditPage {
  events: AuditEvent[];
  /**
   * Where the next page starts: the `after` to send for oldest first, the
   * `before` for newest first. Null when there is no more.
   */
  next: number | null;
}

export interface AuditTrailsService {
  listBusiness(
    input: AuditPageQuery & { scope: AuditScope; actor: AuditTrailActor },
  ): Promise<AuditPage>;
  /** The person's own trail: sign-ins, password and identifier changes. */
  listMine(input: AuditPageQuery & { userId: string }): Promise<AuditPage>;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const denied = (): DomainError =>
  new DomainError(
    AUDIT_ERRORS.ACCESS_DENIED,
    'You do not have access to do this.',
    { kind: 'forbidden' },
  );

export const createAuditTrails = (
  options: AuditTrailsOptions,
): AuditTrailsService => {
  const { business, account, gate, unitOfWork } = options;

  const page = async (
    log: AuditLog,
    scope: AuditScope,
    query: AuditPageQuery,
  ): Promise<AuditPage> => {
    const limit = query.limit ?? DEFAULT_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new DomainError(
        AUDIT_ERRORS.EVENT_INVALID,
        `limit must be a whole number from 1 to ${MAX_LIMIT}.`,
      );
    }
    // One more than asked shows whether another page follows.
    const found = await log.list(scope, {
      afterSequence: query.after ?? 0,
      beforeSequence: query.before ?? null,
      limit: limit + 1,
      order: query.order ?? 'asc',
    });
    const events = found.slice(0, limit);
    const last = events[events.length - 1];
    return {
      events,
      next: found.length > limit && last ? last.sequence : null,
    };
  };

  return {
    listBusiness: ({ scope, actor, ...query }) =>
      unitOfWork.tenant(scope, async () => {
        await gate.enter(actor);
        if (
          !actor.isOwner &&
          !actor.permissions.includes(AUDIT_VIEW_PERMISSION)
        ) {
          throw denied();
        }
        // The trail is the whole business's: someone limited to some
        // branches would see what happened in the others.
        if (!actor.isOwner && (actor.branchIds ?? null) !== null) {
          throw denied();
        }
        return page(business, scope, query);
      }),

    listMine: ({ userId, ...query }) =>
      unitOfWork.system(() => page(account, accountAuditScope(userId), query)),
  };
};
