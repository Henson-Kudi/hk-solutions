import type { AuditLog } from '@hk/core/audit/application';
import { createBillingAudit } from './audit';

const SCOPE = { tenantId: 'tenant', businessId: 'business' };
const event = {
  action: 'update' as const,
  entityType: 'core.subscription',
  entityId: 'subscription',
  details: { change: 'cancel' },
};

describe('billing’s events in the audit trail (ADR 0103)', () => {
  const recorded = async (
    given: Parameters<ReturnType<typeof createBillingAudit>['record']>[0],
  ) => {
    const calls: unknown[][] = [];
    const record: AuditLog['record'] = async (...call) => {
      calls.push(call);
      return {} as never;
    };
    await createBillingAudit({ record }).record(given);
    return calls;
  };

  it('go in the trail of the business, with who made the change', async () => {
    expect(
      await recorded({ ...event, scope: SCOPE, actorId: 'owner' }),
    ).toEqual([[SCOPE, { ...event, actor: { type: 'user', id: 'owner' } }]]);
  });

  it('are the system’s when no one made it', async () => {
    expect(await recorded({ ...event, scope: SCOPE, actorId: null })).toEqual([
      [SCOPE, { ...event, actor: { type: 'system', id: null } }],
    ]);
  });

  it('go in no business’s trail when they are about none', async () => {
    expect(await recorded({ ...event, scope: null, actorId: 'staff' })).toEqual(
      [],
    );
  });
});
