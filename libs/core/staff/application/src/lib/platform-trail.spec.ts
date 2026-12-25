import { InMemoryAuditStore, createAuditLog } from '@hk/core/audit/application';
import { PLATFORM_AUDIT_SCOPE, insecureTestHash } from '@hk/core/audit/domain';
import { FixedClock } from '@hk/platform/universal';
import { auditPlatformTrail } from './platform-trail';

// Every id here is invented.
const STAFF = '019400c0-0000-7000-8000-0000000000a1';

describe('the platform trail over the audit log (ADR 0120)', () => {
  it('records staff events, and the system’s, in the platform chain', async () => {
    const store = new InMemoryAuditStore();
    let n = 0;
    const log = createAuditLog({
      store,
      sha256: insecureTestHash,
      clock: new FixedClock(new Date('2026-12-25T10:00:00.000Z')),
      newId: () =>
        `019400c0-0000-7000-8000-00000000e${String((n += 1)).padStart(3, '0')}`,
    });
    const trail = auditPlatformTrail(log);
    await trail.record({
      actorStaffId: null,
      action: 'create',
      entityType: 'platform.staff_invite',
      entityId: 'invite-1',
      details: { first: true },
    });
    await trail.record({
      actorStaffId: STAFF,
      action: 'update',
      entityType: 'platform.staff_role',
      entityId: 'role-1',
      details: { name: 'Support' },
    });
    const events = await log.list(PLATFORM_AUDIT_SCOPE);
    expect(
      events.map((event) => [event.sequence, event.actor, event.entityType]),
    ).toEqual([
      [1, { type: 'system', id: null }, 'platform.staff_invite'],
      [2, { type: 'staff', id: STAFF }, 'platform.staff_role'],
    ]);
    expect(await log.verify(PLATFORM_AUDIT_SCOPE)).toMatchObject({
      ok: true,
      checked: 2,
    });
  });
});
