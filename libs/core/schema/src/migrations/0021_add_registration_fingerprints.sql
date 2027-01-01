CREATE TABLE "core"."registration_fingerprints" (
	"business_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"country" text NOT NULL,
	"field" text NOT NULL,
	"fingerprint" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "registration_fingerprints_pk" PRIMARY KEY("business_id","field"),
	CONSTRAINT "registration_fingerprints_fingerprint" CHECK ("core"."registration_fingerprints"."fingerprint" ~ '^[0-9a-f]{64}$')
);

CREATE INDEX "registration_fingerprints_match_idx" ON "core"."registration_fingerprints" USING btree ("country","field","fingerprint");
