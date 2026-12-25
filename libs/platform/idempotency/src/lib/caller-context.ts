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

/**
 * Runs `action` with `caller` as the caller of every idempotent call in it.
 *
 * NOT BUILT YET: the failure-path tests come first (a money path, plan row
 * 1.4). This runs `action` and stores nothing, so the tests marked
 * it.failing fail until the code PR.
 */
export const runWithIdempotencyCaller = <T>(
  caller: IdempotencyCaller,
  action: () => T,
): T => {
  void caller;
  return action();
};

/** The caller of the request being handled, or undefined. NOT BUILT YET. */
export const currentIdempotencyCaller = (): IdempotencyCaller | undefined =>
  undefined;
