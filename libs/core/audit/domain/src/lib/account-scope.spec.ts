import {
  ACCOUNT_AUDIT_TENANT_ID,
  accountAuditScope,
  accountOf,
  isAccountAuditScope,
} from './account-scope';
import { sealEvent, verifyChain } from './chain';
import { insecureTestHash } from './test-hash';

// Every id in this file is invented.

const USER = '018f0000-0000-7000-8000-0000000000a1';
const OTHER_USER = '018f0000-0000-7000-8000-0000000000a2';
const BUSINESS = {
  tenantId: '018f0000-0000-7000-8000-00000000f001',
  businessId: '018f0000-0000-7000-8000-00000000b001',
};

const signIn = (n: number) => ({
  id: `018f0000-0000-7000-8000-00000000e${String(n).padStart(3, '0')}`,
  occurredAt: '2026-11-28T09:00:00.000Z',
  actor: { type: 'user', id: USER } as const,
  action: 'login' as const,
  entityType: 'core.session',
  entityId: `session-${n}`,
  details: { method: 'password' },
  requestId: null,
});

describe('the account audit scope', () => {
  it('files every account under the nil tenant, which no tenant can have', () => {
    expect(ACCOUNT_AUDIT_TENANT_ID).toBe(
      '00000000-0000-0000-0000-000000000000',
    );
    expect(accountAuditScope(USER)).toEqual({
      tenantId: ACCOUNT_AUDIT_TENANT_ID,
      businessId: USER,
    });
  });

  it('tells an account’s chain from a business’s', () => {
    expect(isAccountAuditScope(accountAuditScope(USER))).toBe(true);
    expect(accountOf(accountAuditScope(USER))).toBe(USER);
    expect(isAccountAuditScope(BUSINESS)).toBe(false);
    expect(accountOf(BUSINESS)).toBeNull();
  });

  it('does not take a malformed scope for an account’s', () => {
    for (const businessId of ['', 'not-a-uuid', ACCOUNT_AUDIT_TENANT_ID]) {
      const scope = { tenantId: ACCOUNT_AUDIT_TENANT_ID, businessId };
      expect(isAccountAuditScope(scope)).toBe(false);
      expect(accountOf(scope)).toBeNull();
    }
    // A user id in the tenant's place does not make it one either.
    expect(isAccountAuditScope({ tenantId: USER, businessId: USER })).toBe(
      false,
    );
  });

  it('gives each account a chain of its own that the chain code verifies', () => {
    const scope = accountAuditScope(USER);
    const first = sealEvent(null, scope, signIn(1), insecureTestHash);
    const second = sealEvent(first, scope, signIn(2), insecureTestHash);
    expect(verifyChain(scope, [first, second], insecureTestHash)).toEqual({
      ok: true,
      checked: 2,
      head: { sequence: 2, hash: second.hash },
    });
    // The same events are not another account's chain, nor a business's.
    expect(
      verifyChain(accountAuditScope(OTHER_USER), [first], insecureTestHash),
    ).toMatchObject({ ok: false, reason: 'scope' });
    expect(verifyChain(BUSINESS, [first], insecureTestHash)).toMatchObject({
      ok: false,
      reason: 'scope',
    });
  });

  it('makes the account part of what is hashed', () => {
    const mine = sealEvent(
      null,
      accountAuditScope(USER),
      signIn(1),
      insecureTestHash,
    );
    const theirs = sealEvent(
      null,
      accountAuditScope(OTHER_USER),
      signIn(1),
      insecureTestHash,
    );
    expect(mine.hash).not.toBe(theirs.hash);
  });
});
