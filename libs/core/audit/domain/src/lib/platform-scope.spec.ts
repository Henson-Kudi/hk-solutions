import {
  ACCOUNT_AUDIT_TENANT_ID,
  accountAuditScope,
  isAccountAuditScope,
} from './account-scope';
import { findAuditEventIssues } from './audit-event';
import { sealEvent, verifyChain } from './chain';
import { PLATFORM_AUDIT_SCOPE, isPlatformAuditScope } from './platform-scope';
import { insecureTestHash } from './test-hash';

// Every id in this file is invented.

const STAFF = '019400c0-0000-7000-8000-0000000000a1';
const USER = '018f0000-0000-7000-8000-0000000000a1';
const BUSINESS = {
  tenantId: '018f0000-0000-7000-8000-00000000f001',
  businessId: '018f0000-0000-7000-8000-00000000b001',
};

const staffSignIn = (n: number) => ({
  id: `019400c0-0000-7000-8000-00000000e${String(n).padStart(3, '0')}`,
  occurredAt: '2026-12-25T09:00:00.000Z',
  actor: { type: 'staff', id: STAFF } as const,
  action: 'create' as const,
  entityType: 'platform.staff_session',
  entityId: `session-${n}`,
  details: { secondStep: 'authenticator' },
  requestId: null,
});

describe('the platform audit scope (ADR 0120)', () => {
  it('is the nil uuid twice, which no tenant, business or account can have', () => {
    expect(PLATFORM_AUDIT_SCOPE).toEqual({
      tenantId: ACCOUNT_AUDIT_TENANT_ID,
      businessId: ACCOUNT_AUDIT_TENANT_ID,
    });
    expect(Object.isFrozen(PLATFORM_AUDIT_SCOPE)).toBe(true);
  });

  it('is told apart from an account’s chain and a business’s', () => {
    expect(isPlatformAuditScope(PLATFORM_AUDIT_SCOPE)).toBe(true);
    expect(isPlatformAuditScope({ ...PLATFORM_AUDIT_SCOPE })).toBe(true);
    expect(isAccountAuditScope(PLATFORM_AUDIT_SCOPE)).toBe(false);
    expect(isPlatformAuditScope(accountAuditScope(USER))).toBe(false);
    expect(isPlatformAuditScope(BUSINESS)).toBe(false);
  });

  it('is a chain the chain code verifies, and no other chain’s', () => {
    const first = sealEvent(
      null,
      PLATFORM_AUDIT_SCOPE,
      staffSignIn(1),
      insecureTestHash,
    );
    const second = sealEvent(
      first,
      PLATFORM_AUDIT_SCOPE,
      staffSignIn(2),
      insecureTestHash,
    );
    expect(
      verifyChain(PLATFORM_AUDIT_SCOPE, [first, second], insecureTestHash),
    ).toEqual({
      ok: true,
      checked: 2,
      head: { sequence: 2, hash: second.hash },
    });
    expect(
      verifyChain(accountAuditScope(USER), [first], insecureTestHash),
    ).toMatchObject({ ok: false, reason: 'scope' });
  });
});

describe('a staff actor', () => {
  it('is a staff member by uuid, never by name or without an id', () => {
    expect(findAuditEventIssues(staffSignIn(1))).toEqual([]);
    expect(
      findAuditEventIssues({
        ...staffSignIn(1),
        actor: { type: 'staff', id: 'ada' },
      }),
    ).toEqual(['a staff actor id is not a UUID']);
    expect(
      findAuditEventIssues({
        ...staffSignIn(1),
        actor: { type: 'staff', id: null },
      }),
    ).toEqual(['a staff actor needs an id']);
  });
});
