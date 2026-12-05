import {
  AUDIT_CHECK_ERRORS,
  type AuditScope,
  type SavedHead,
} from '@hk/core/audit/domain';
import { DomainError } from '@hk/platform/universal';
import type { ChainDirectory, HeadVault } from './chain-check';

const keyOf = (scope: AuditScope): string =>
  `${scope.tenantId}/${scope.businessId}`;

/** ChainDirectory's order: by tenant id, then business id. */
export const compareChains = (a: AuditScope, b: AuditScope): number =>
  a.tenantId.localeCompare(b.tenantId) ||
  a.businessId.localeCompare(b.businessId);

const page = (
  scopes: Iterable<AuditScope>,
  after: AuditScope | null,
  limit: number,
): AuditScope[] =>
  [...scopes]
    .sort(compareChains)
    .filter((scope) => after === null || compareChains(scope, after) > 0)
    .slice(0, limit);

/** The chains to check, in memory. For tests. */
export class InMemoryChainDirectory implements ChainDirectory {
  private readonly chains = new Map<string, AuditScope>();

  add(...scopes: AuditScope[]): void {
    for (const scope of scopes) {
      this.chains.set(keyOf(scope), { ...scope });
    }
  }

  /** FOR TESTS: as if someone deleted the chain's row. */
  remove(scope: AuditScope): void {
    this.chains.delete(keyOf(scope));
  }

  async list(after: AuditScope | null, limit: number): Promise<AuditScope[]> {
    return page(this.chains.values(), after, limit);
  }
}

/**
 * Saved heads, in memory. For tests. Write-once unless told otherwise: it
 * keeps every head saved, and none can be changed.
 */
export class InMemoryHeadVault implements HeadVault {
  private readonly heads = new Map<string, SavedHead[]>();

  constructor(private readonly writeOnce = true) {}

  async assertWriteOnce(): Promise<void> {
    if (!this.writeOnce) {
      throw new DomainError(
        AUDIT_CHECK_ERRORS.HEADS_NOT_WRITE_ONCE,
        'The place audit heads are saved in does not keep them write-once.',
        { kind: 'invariant' },
      );
    }
  }

  async latest(scope: AuditScope): Promise<SavedHead | null> {
    const saved = this.heads.get(keyOf(scope)) ?? [];
    return saved[saved.length - 1] ?? null;
  }

  async save(head: SavedHead): Promise<void> {
    const key = keyOf(head.scope);
    this.heads.set(key, [
      ...(this.heads.get(key) ?? []),
      Object.freeze({ ...head, scope: { ...head.scope } }),
    ]);
  }

  async list(after: AuditScope | null, limit: number): Promise<AuditScope[]> {
    return page(
      [...this.heads.values()].map((saved) => (saved[0] as SavedHead).scope),
      after,
      limit,
    );
  }

  /** FOR TESTS: every head saved for the chain, oldest first. */
  all(scope: AuditScope): readonly SavedHead[] {
    return this.heads.get(keyOf(scope)) ?? [];
  }
}
