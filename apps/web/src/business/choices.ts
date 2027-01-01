import type { ChoiceStorage } from '../app/services';

/**
 * The small choices the app remembers on this device: the business last
 * opened, and the branch chosen in each. Ids only, nothing personal.
 */
const LAST_BUSINESS = 'hk.web.lastBusiness';
const branchKey = (businessId: string) => `hk.web.branch.${businessId}`;

/** Storage that refuses (private mode, full) only means forgetting. */
function attempt<T>(task: () => T, fallback: T): T {
  try {
    return task();
  } catch {
    return fallback;
  }
}

export function lastBusiness(storage: ChoiceStorage | null): string | null {
  return attempt(() => storage?.getItem(LAST_BUSINESS) ?? null, null);
}

export function rememberBusiness(
  storage: ChoiceStorage | null,
  businessId: string,
): void {
  attempt(() => storage?.setItem(LAST_BUSINESS, businessId), undefined);
}

/** The remembered branch, or null for all of them. */
export function chosenBranch(
  storage: ChoiceStorage | null,
  businessId: string,
): string | null {
  return attempt(() => storage?.getItem(branchKey(businessId)) ?? null, null);
}

export function rememberBranch(
  storage: ChoiceStorage | null,
  businessId: string,
  branchId: string | null,
): void {
  attempt(() => {
    if (branchId === null) storage?.removeItem(branchKey(businessId));
    else storage?.setItem(branchKey(businessId), branchId);
  }, undefined);
}

/**
 * The branch to work in: the remembered one while the person may still use
 * it; else all of them when their role allows, or their first branch.
 */
export function resolveBranch(
  remembered: string | null,
  branchIds: readonly string[],
  allowAll: boolean,
): string | null {
  if (remembered !== null && branchIds.includes(remembered)) return remembered;
  if (allowAll) return null;
  return branchIds[0] ?? null;
}
