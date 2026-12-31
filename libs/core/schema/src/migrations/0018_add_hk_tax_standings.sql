CREATE TABLE "core"."billing_tax_standings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"country" text NOT NULL,
	"kind" text NOT NULL,
	"tax_number" text,
	"valid_from" timestamp (3) with time zone NOT NULL,
	"set_by" uuid NOT NULL,
	"set_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_tax_standings_kind" CHECK ("core"."billing_tax_standings"."kind" in ('registered', 'by_customer', 'reverse_charge', 'not_liable')),
	CONSTRAINT "billing_tax_standings_tax_number" CHECK (("core"."billing_tax_standings"."kind" in ('registered', 'by_customer')) = ("core"."billing_tax_standings"."tax_number" is not null))
);

CREATE UNIQUE INDEX "billing_tax_standings_country_from_uq" ON "core"."billing_tax_standings" USING btree ("country","valid_from");

revoke update, delete, truncate on table core.billing_tax_standings from hk_core_app;
