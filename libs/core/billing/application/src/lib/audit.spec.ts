import type { AuditLog } from '@hk/core/audit/application';
import { createBillingAudit } from './audit';

const SCOPE = { tenantId: 'tenant', businessId: 'business' };
const event = {
  action: 'update' as const,
  entityType: 'core.subscription',
  entityId: 'subscription',
  details: { change: 'cancel' },
};

describe('billing’s events in the audit trails (ADR 0103, ADR 0125)', () => {
  const recorded = async (
    given: Parameters<ReturnType<typeof createBillingAudit>['record']>[0],
  ) => {
    const calls: unknown[][] = [];
    const record: AuditLog['record'] = async (...call) => {
      calls.push(call);
      return {} as never;
    };
    await createBillingAudit({ record }, async () => undefined).record(given);
    return calls;
  };

  /** What goes in the business's trail, and what in the platform's. */
  const bothTrails = async (
    given: Parameters<ReturnType<typeof createBillingAudit>['record']>[0],
  ) => {
    const business: unknown[][] = [];
    const platform: unknown[] = [];
    await createBillingAudit(
      {
        record: async (...call) => {
          business.push(call);
          return {} as never;
        },
      },
      async (input) => {
        platform.push(input);
      },
    ).record(given);
    return { business, platform };
  };

  it('go in the trail of the business, with who made the change', async () => {
    expect(
      await recorded({
        ...event,
        scope: SCOPE,
        actorId: 'owner',
        actorType: 'user',
      }),
    ).toEqual([[SCOPE, { ...event, actor: { type: 'user', id: 'owner' } }]]);
  });

  it('are the system’s when no one made it', async () => {
    expect(
      await recorded({
        ...event,
        scope: SCOPE,
        actorId: null,
        actorType: 'system',
      }),
    ).toEqual([[SCOPE, { ...event, actor: { type: 'system', id: null } }]]);
  });

  it('go in no business’s trail when they are about none', async () => {
    expect(
      await recorded({
        ...event,
        scope: null,
        actorId: 'staff-1',
        actorType: 'staff',
      }),
    ).toEqual([]);
  });

  describe('what HK’s staff do (ADR 0125)', () => {
    it('goes in the business’s trail and the platform’s, with the business named there', async () => {
      expect(
        await bothTrails({
          ...event,
          scope: SCOPE,
          actorId: 'staff-1',
          actorType: 'staff',
        }),
      ).toEqual({
        business: [
          [SCOPE, { ...event, actor: { type: 'staff', id: 'staff-1' } }],
        ],
        platform: [
          {
            ...event,
            actor: { type: 'staff', id: 'staff-1' },
            details: {
              change: 'cancel',
              tenantId: 'tenant',
              businessId: 'business',
            },
          },
        ],
      });
    });

    it('goes in the platform trail only when it is about no business: a price book', async () => {
      expect(
        await bothTrails({
          ...event,
          scope: null,
          actorId: 'staff-1',
          actorType: 'staff',
        }),
      ).toEqual({
        business: [],
        platform: [{ ...event, actor: { type: 'staff', id: 'staff-1' } }],
      });
    });

    it('never puts a person’s or the system’s change in the platform trail', async () => {
      for (const [actorId, actorType] of [
        ['owner', 'user'],
        [null, 'system'],
      ] as const) {
        expect(
          (await bothTrails({ ...event, scope: SCOPE, actorId, actorType }))
            .platform,
        ).toEqual([]);
      }
    });

    it('records no one but the system when no one is named', async () => {
      expect(
        (
          await bothTrails({
            ...event,
            scope: SCOPE,
            actorId: null,
            actorType: 'staff',
          })
        ).business,
      ).toEqual([[SCOPE, { ...event, actor: { type: 'system', id: null } }]]);
    });
  });
});
