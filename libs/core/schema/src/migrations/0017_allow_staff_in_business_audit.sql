ALTER TABLE "core"."audit_events" DROP CONSTRAINT "audit_events_actor_type";

ALTER TABLE "core"."audit_events" ADD CONSTRAINT "audit_events_actor_type" CHECK ("core"."audit_events"."actor_type" in ('user', 'service', 'system', 'staff'));
