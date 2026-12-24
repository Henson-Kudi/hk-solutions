CREATE TABLE "core"."platform_audit_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"sequence" bigint NOT NULL,
	"occurred_at" timestamp (3) with time zone NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"details" jsonb NOT NULL,
	"request_id" text,
	"previous_hash" text NOT NULL,
	"hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_audit_events_sequence_positive" CHECK ("core"."platform_audit_events"."sequence" > 0),
	CONSTRAINT "platform_audit_events_hash_format" CHECK ("core"."platform_audit_events"."hash" ~ '^[0-9a-f]{64}$' and "core"."platform_audit_events"."previous_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "platform_audit_events_actor" CHECK (("core"."platform_audit_events"."actor_type" = 'staff' and "core"."platform_audit_events"."actor_id" is not null) or ("core"."platform_audit_events"."actor_type" = 'system' and "core"."platform_audit_events"."actor_id" is null))
);

CREATE UNIQUE INDEX "platform_audit_events_sequence_uq" ON "core"."platform_audit_events" USING btree ("sequence");

revoke update, delete, truncate on table core.platform_audit_events from hk_core_app;
