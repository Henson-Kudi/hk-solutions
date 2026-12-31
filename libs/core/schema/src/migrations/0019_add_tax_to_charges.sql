ALTER TABLE "core"."billing_charges" DROP CONSTRAINT "billing_charges_amounts";

ALTER TABLE "core"."billing_charges" ADD COLUMN "tax_treatment" text;

ALTER TABLE "core"."billing_charges" ADD COLUMN "tax_standing_id" uuid;

ALTER TABLE "core"."billing_charges" ADD COLUMN "tax_code" text;

ALTER TABLE "core"."billing_charges" ADD COLUMN "tax_amount" numeric(20, 4) DEFAULT '0' NOT NULL;

ALTER TABLE "core"."billing_charges" ADD COLUMN "total" numeric(20, 4) GENERATED ALWAYS AS (amount + tax_amount) STORED;

ALTER TABLE "core"."billing_charges" ADD CONSTRAINT "billing_charges_tax" CHECK (("core"."billing_charges"."tax_treatment" is null and "core"."billing_charges"."tax_standing_id" is null
              and "core"."billing_charges"."tax_code" is null and "core"."billing_charges"."tax_amount" = 0)
          or ("core"."billing_charges"."tax_treatment" = 'standard' and "core"."billing_charges"."tax_standing_id" is not null
              and "core"."billing_charges"."tax_code" is not null)
          or ("core"."billing_charges"."tax_treatment" in ('reverse_charge', 'not_liable')
              and "core"."billing_charges"."tax_standing_id" is not null
              and "core"."billing_charges"."tax_code" is null and "core"."billing_charges"."tax_amount" = 0));

ALTER TABLE "core"."billing_charges" ADD CONSTRAINT "billing_charges_amounts" CHECK ("core"."billing_charges"."amount" >= 0 and "core"."billing_charges"."tax_amount" >= 0
          and "core"."billing_charges"."credit_applied" >= 0
          and "core"."billing_charges"."due" = "core"."billing_charges"."amount" + "core"."billing_charges"."tax_amount" - "core"."billing_charges"."credit_applied"
          and "core"."billing_charges"."due" >= 0);
