import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Who sends a request that is in no business (ADR 0123): a person on
 * their own account (`/me`), or a member of HK's staff. Outside a
 * business, their Idempotency-Keys are theirs alone: the scope is the
 * caller, not "public".
 *
 * The internal-auth middleware sets it from the token, as it sets the
 * tenant context for a business's member, so the scope never depends on a
 * handler passing it on.
 */
export interface IdempotencyCaller {
  readonly kind: 'person' | 'staff';
  /** The person's user id, or the staff member's id. */
  readonly id: string;
}

const storage = new AsyncLocalStorage<IdempotencyCaller>();

/** Runs `action` with `caller` as the caller of every idempotent call in it. */
export const runWithIdempotencyCaller = <T>(
  caller: IdempotencyCaller,
  action: () => T,
): T => storage.run({ kind: caller.kind, id: caller.id }, action);

/** The caller of the request being handled, or undefined. */
export const currentIdempotencyCaller = (): IdempotencyCaller | undefined =>
  storage.getStore();
