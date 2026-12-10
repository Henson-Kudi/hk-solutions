CREATE TABLE "core"."audit_chains" (
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_chains_pk" PRIMARY KEY("tenant_id","business_id")
);

revoke update, delete, truncate on table core.audit_chains from hk_core_app;
