ALTER TABLE "core"."sessions" DROP CONSTRAINT "sessions_revoke_reason";

ALTER TABLE "core"."roles" ADD COLUMN "requires_strong_factor" boolean DEFAULT false NOT NULL;

ALTER TABLE "core"."user_businesses" ADD COLUMN "strong_factor_required" boolean DEFAULT false NOT NULL;

ALTER TABLE "core"."sessions" ADD CONSTRAINT "sessions_revoke_reason" CHECK ("core"."sessions"."revoke_reason" is null or "core"."sessions"."revoke_reason" in ('signed_out', 'signed_out_everywhere', 'password_changed', 'reuse_detected', 'recovered', 'identifier_change_cancelled', 'role_changed', 'strong_factor_required'));

-- Back-fill (ADR 0094): every owner role carries the mark, and every owner's
-- line in the directory says so, so that owners from before this migration
-- meet the rule too. No other role is marked yet.
UPDATE "core"."roles" SET "requires_strong_factor" = true WHERE "key" = 'owner';

UPDATE "core"."user_businesses" AS "ub" SET "strong_factor_required" = true FROM "core"."memberships" AS "m" JOIN "core"."roles" AS "r" ON "r"."id" = "m"."role_id" AND "r"."business_id" = "m"."business_id" WHERE "m"."user_id" = "ub"."user_id" AND "m"."business_id" = "ub"."business_id" AND "r"."requires_strong_factor";
