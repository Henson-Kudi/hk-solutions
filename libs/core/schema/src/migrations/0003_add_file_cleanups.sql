CREATE TABLE "core"."file_cleanups" (
	"file_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"due_at" timestamp (3) with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_cleanups_reason" CHECK ("core"."file_cleanups"."reason" in ('upload', 'removal')),
	CONSTRAINT "file_cleanups_attempts" CHECK ("core"."file_cleanups"."attempts" >= 0)
);

CREATE INDEX "file_cleanups_due_idx" ON "core"."file_cleanups" USING btree ("due_at","file_id");
