import type { AuditLog } from '@hk/core/audit/application';
import { createEntitlementsAudit } from './audit';
import type { EntitlementsAuditEvent } from './ports';

const SCOPE = { tenantId: 'tenant', businessId: 'business' };
const grant = {
  action: 'create' as const,
  entityType: 'core.entitlement_claim',
  entityId: 'claim-1',
  details: { product: 'sales', source: 'GRANT' },
};

/** What goes in the business's trail, and what in the platform's. */
const recorded = async (event: EntitlementsAuditEvent) => {
  const business: unknown[][] = [];
  const platform: unknown[] = [];
  const record: AuditLog['record'] = async (...call) => {
    business.push(call);
    return {} as never;
  };
  await createEntitlementsAudit({ record }, async (input) => {
    platform.push(input);
  }).record(event);
  return { business, platform };
};

describe('entitlements’ events in the audit trails (ADR 0125)', () => {
  it('puts a staff grant in the business’s trail and the platform’s, with the business named there', async () => {
    expect(
      await recorded({ ...grant, scope: SCOPE, staffId: 'staff-1' }),
    ).toEqual({
      business: [
        [SCOPE, { ...grant, actor: { type: 'staff', id: 'staff-1' } }],
      ],
      platform: [
        {
          ...grant,
          actor: { type: 'staff', id: 'staff-1' },
          details: {
            product: 'sales',
            source: 'GRANT',
            tenantId: 'tenant',
            businessId: 'business',
          },
        },
      ],
    });
  });

  it('puts HK’s policy in the platform trail only: it belongs to no business', async () => {
    const policy = {
      action: 'update' as const,
      entityType: 'core.entitlement_policy',
      entityId: 'platform',
      details: { graceDays: 7 },
    };
    expect(
      await recorded({ ...policy, scope: null, staffId: 'staff-1' }),
    ).toEqual({
      business: [],
      platform: [{ ...policy, actor: { type: 'staff', id: 'staff-1' } }],
    });
  });

  it('does not record again a claim written for billing: billing’s own entry says it (ADR 0103)', async () => {
    const claim = { ...grant, details: { product: 'sales', source: 'TRIAL' } };
    expect(await recorded({ ...claim, scope: SCOPE, staffId: null })).toEqual({
      business: [],
      platform: [],
    });
  });
});
