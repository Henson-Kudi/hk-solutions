CREATE TABLE "core"."pending_sign_ins" (
	"id" uuid PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"user_id" uuid NOT NULL,
	"method" text NOT NULL,
	"device_name" text,
	"checks" integer NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "pending_sign_ins_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "pending_sign_ins_method" CHECK ("core"."pending_sign_ins"."method" in ('password', 'otp')),
	CONSTRAINT "pending_sign_ins_checks" CHECK ("core"."pending_sign_ins"."checks" >= 0)
);

ALTER TABLE "core"."sessions" ADD COLUMN "second_step" text;

ALTER TABLE "core"."pending_sign_ins" ADD CONSTRAINT "pending_sign_ins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;

CREATE INDEX "pending_sign_ins_expiry_idx" ON "core"."pending_sign_ins" USING btree ("expires_at");

CREATE INDEX "pending_sign_ins_user_idx" ON "core"."pending_sign_ins" USING btree ("user_id");

ALTER TABLE "core"."sessions" ADD CONSTRAINT "sessions_second_step" CHECK ("core"."sessions"."second_step" is null or "core"."sessions"."second_step" in ('authenticator', 'backup_code'));
