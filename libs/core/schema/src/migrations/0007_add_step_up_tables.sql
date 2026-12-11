CREATE TABLE "core"."step_up_starts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"business_id" uuid,
	"action" text NOT NULL,
	"service" text NOT NULL,
	"request_hash" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"factor" text NOT NULL,
	"passkey_challenge" text,
	"code_hash" text,
	"answers" integer NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "step_up_starts_factor" CHECK ("core"."step_up_starts"."factor" in ('passkey', 'password_and_code', 'code')),
	CONSTRAINT "step_up_starts_proof" CHECK (("core"."step_up_starts"."factor" = 'passkey') = ("core"."step_up_starts"."passkey_challenge" is not null) and ("core"."step_up_starts"."factor" = 'passkey') = ("core"."step_up_starts"."code_hash" is null)),
	CONSTRAINT "step_up_starts_answers" CHECK ("core"."step_up_starts"."answers" >= 0)
);

CREATE TABLE "core"."step_up_lockouts" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"count" integer NOT NULL,
	"last_attempt_at" timestamp (3) with time zone,
	"locked_until" timestamp (3) with time zone,
	CONSTRAINT "step_up_lockouts_count" CHECK ("core"."step_up_lockouts"."count" >= 0)
);

ALTER TABLE "core"."step_up_starts" ADD CONSTRAINT "step_up_starts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "core"."step_up_lockouts" ADD CONSTRAINT "step_up_lockouts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;

CREATE INDEX "step_up_starts_user_idx" ON "core"."step_up_starts" USING btree ("user_id","created_at");

CREATE INDEX "step_up_starts_expiry_idx" ON "core"."step_up_starts" USING btree ("expires_at");
