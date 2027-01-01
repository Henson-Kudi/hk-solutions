ALTER TABLE "core"."memberships" ADD COLUMN "home_focus" text;

ALTER TABLE "core"."memberships" ADD CONSTRAINT "memberships_home_focus" CHECK ("core"."memberships"."home_focus" is null or "core"."memberships"."home_focus" in ('owner', 'accountant', 'manager', 'other'));
