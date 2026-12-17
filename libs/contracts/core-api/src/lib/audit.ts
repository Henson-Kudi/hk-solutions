import { z } from 'zod';

/**
 * Reading the audit trails (ADR 0013, ADR 0023, ADR 0108). Nothing here
 * writes: every service records its own events, in the transaction of the
 * change.
 *
 * A business's trail is under /audit-events, a prefix of the `business`
 * kind, for the owner and those with `audit:view`. A person's own trail,
 * kept outside any business (sign-ins, password and identifier changes),
 * is under /me, of the `account` kind.
 *
 * Each event comes with the hashes that chain it to the one before, and
 * with everything they cover, so that whoever reads the trail can check
 * it has not been changed.
 */
export const AUDIT_EVENTS_PREFIX = '/audit-events';

export const CORE_AUDIT_ROUTES = {
  /** GET: the business's trail, a page at a time. `audit:view`. */
  businessEvents: '/audit-events',
  /** GET: the signed-in person's own trail, a page at a time. */
  myEvents: '/me/audit-events',
} as const;

const sequence = z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

export const auditEventsQuery = z
  .strictObject({
    /** asc, the default, is oldest first; desc is newest first. */
    order: z.enum(['asc', 'desc']).default('asc'),
    /** Only events after this sequence: the `next` of an oldest-first page. */
    after: sequence.optional(),
    /** Only events before this sequence: the `next` of a newest-first page. */
    before: sequence.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine(
    (query) =>
      query.after === undefined ||
      query.before === undefined ||
      query.after < query.before,
    { message: 'after must be less than before', path: ['before'] },
  );
export type AuditEventsQuery = z.infer<typeof auditEventsQuery>;

const json: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(json),
    z.record(z.string(), json),
  ]),
);

export const auditEventView = z.strictObject({
  /** Its place in the chain, from 1. */
  sequence: z.number().int().min(1),
  id: z.uuid(),
  /** The chain's owner: the business, or for a person's own trail a fixed tenant and their user id. */
  tenantId: z.uuid(),
  businessId: z.uuid(),
  occurredAt: z.iso.datetime(),
  /** A user by id, a service by name, or the system (no id). */
  actor: z.strictObject({
    type: z.enum(['user', 'service', 'system']),
    id: z.string().nullable(),
  }),
  action: z.enum([
    'create',
    'update',
    'delete',
    'approve',
    'reject',
    'login',
    'login_failed',
    'logout',
    'export',
  ]),
  /** What kind of record: "core.contact", "core.member". */
  entityType: z.string(),
  entityId: z.string().nullable(),
  /** What changed, as plain data. Never secrets or personal identifiers. */
  details: z.record(z.string(), json),
  requestId: z.string().nullable(),
  /** The hash of the event before it; 64 zeros for the first. */
  previousHash: z.string().regex(/^[0-9a-f]{64}$/),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type AuditEventView = z.infer<typeof auditEventView>;

export const auditEventPage = z.strictObject({
  events: z.array(auditEventView),
  /**
   * The next page: send it as `after` when reading oldest first, as
   * `before` when reading newest first. Null on the last page.
   */
  next: z.number().int().min(1).nullable(),
});
export type AuditEventPage = z.infer<typeof auditEventPage>;
