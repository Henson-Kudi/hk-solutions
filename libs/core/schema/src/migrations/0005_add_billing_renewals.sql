CREATE TABLE "core"."billing_renewals" (
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"due_at" timestamp (3) with time zone NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_renewals_pk" PRIMARY KEY("tenant_id","business_id"),
	CONSTRAINT "billing_renewals_revision" CHECK ("core"."billing_renewals"."revision" >= 1)
);

CREATE INDEX "billing_renewals_due_idx" ON "core"."billing_renewals" USING btree ("due_at","business_id");
