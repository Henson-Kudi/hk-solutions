-- A contact's country, the rest of its address and an attention line
-- (ADR 0114, ADR 0116). Nothing is dropped or renamed: "address" stays the
-- first street line and "city" the city.

-- The country is added empty, filled with the business's, and only then
-- required: a NOT NULL column without a default cannot be added to a table
-- that has rows.
ALTER TABLE "core"."contacts" ADD COLUMN "country" text;

UPDATE "core"."contacts" AS "c" SET "country" = "b"."country" FROM "core"."businesses" AS "b" WHERE "b"."id" = "c"."business_id";

ALTER TABLE "core"."contacts" ALTER COLUMN "country" SET NOT NULL;

ALTER TABLE "core"."contacts" ADD COLUMN "address_line2" text;

ALTER TABLE "core"."contacts" ADD COLUMN "area" text;

ALTER TABLE "core"."contacts" ADD COLUMN "region" text;

ALTER TABLE "core"."contacts" ADD COLUMN "postal_code" text;

ALTER TABLE "core"."contacts" ADD COLUMN "po_box" text;

ALTER TABLE "core"."contacts" ADD COLUMN "attention" text;

ALTER TABLE "core"."contacts" ADD CONSTRAINT "contacts_country" CHECK ("core"."contacts"."country" ~ '^[A-Z]{2}$');
