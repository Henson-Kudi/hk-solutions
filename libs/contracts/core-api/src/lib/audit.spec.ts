import {
  AUDIT_EVENTS_PREFIX,
  CORE_AUDIT_ROUTES,
  auditEventPage,
  auditEventsQuery,
} from './audit';
import { CORE_PUBLIC_ROUTES } from './gateway';
import { ME_PREFIX } from './me';

const event = {
  sequence: 1,
  id: '018f2c1e-7a3b-7c4d-8e5f-60718293a4b5',
  tenantId: '018f2c1e-7a3b-7c4d-8e5f-60718293a4b6',
  businessId: '018f2c1e-7a3b-7c4d-8e5f-60718293a4b7',
  occurredAt: '2026-12-16T09:00:00.000Z',
  actor: { type: 'user', id: '018f2c1e-7a3b-7c4d-8e5f-60718293a4b8' },
  action: 'update',
  entityType: 'core.contact',
  entityId: '018f2c1e-7a3b-7c4d-8e5f-60718293a4b9',
  details: { fields: ['name'], nested: { ok: true, list: [1, 'two', null] } },
  requestId: null,
  previousHash: '0'.repeat(64),
  hash: 'a'.repeat(64),
};

describe('the audit routes', () => {
  it("sit where the gateway forwards a business's, and a person's own", () => {
    expect(
      CORE_AUDIT_ROUTES.businessEvents.startsWith(AUDIT_EVENTS_PREFIX),
    ).toBe(true);
    expect(CORE_PUBLIC_ROUTES).toContainEqual({
      prefix: AUDIT_EVENTS_PREFIX,
      kind: 'business',
    });
    expect(CORE_AUDIT_ROUTES.myEvents.startsWith(`${ME_PREFIX}/`)).toBe(true);
    expect(CORE_PUBLIC_ROUTES).toContainEqual({
      prefix: ME_PREFIX,
      kind: 'account',
    });
  });
});

describe('a page of the trail', () => {
  it('is asked for oldest first, 50 at a time, unless said otherwise', () => {
    expect(auditEventsQuery.parse({})).toEqual({ order: 'asc', limit: 50 });
    expect(
      auditEventsQuery.parse({ order: 'desc', before: '9', limit: '10' }),
    ).toEqual({ order: 'desc', before: 9, limit: 10 });
  });

  it.each([
    [{ order: 'sideways' }],
    [{ limit: '0' }],
    [{ limit: '101' }],
    [{ after: '0' }],
    [{ before: '-1' }],
    [{ after: '1.5' }],
    [{ after: '5', before: '5' }],
    [{ search: 'x' }],
  ])('refuses %j', (query) => {
    expect(auditEventsQuery.safeParse(query).success).toBe(false);
  });

  it('accepts a range', () => {
    expect(
      auditEventsQuery.safeParse({ after: '2', before: '6' }).success,
    ).toBe(true);
  });

  it('carries every field the hash covers, and nothing else', () => {
    expect(auditEventPage.parse({ events: [event], next: 1 })).toEqual({
      events: [event],
      next: 1,
    });
    expect(
      auditEventPage.safeParse({
        events: [{ ...event, extra: true }],
        next: null,
      }).success,
    ).toBe(false);
    expect(
      auditEventPage.safeParse({
        events: [{ ...event, hash: 'not a hash' }],
        next: null,
      }).success,
    ).toBe(false);
  });
});
