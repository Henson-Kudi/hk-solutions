CREATE TABLE "core"."authenticators" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"secret_key_id" text NOT NULL,
	"checked_at" timestamp (3) with time zone,
	"checks" integer NOT NULL,
	"last_step" bigint,
	"created_at" timestamp (3) with time zone NOT NULL,
	"confirmed_at" timestamp (3) with time zone,
	"expires_at" timestamp (3) with time zone,
	CONSTRAINT "authenticators_status" CHECK ("core"."authenticators"."status" in ('pending', 'active')),
	CONSTRAINT "authenticators_state" CHECK (("core"."authenticators"."status" = 'pending') = ("core"."authenticators"."expires_at" is not null) and ("core"."authenticators"."status" = 'active') = ("core"."authenticators"."confirmed_at" is not null)),
	CONSTRAINT "authenticators_checks" CHECK ("core"."authenticators"."checks" >= 0)
);

CREATE TABLE "core"."backup_codes" (
	"user_id" uuid NOT NULL,
	"code_set" text NOT NULL,
	"code_hash" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"used_at" timestamp (3) with time zone,
	CONSTRAINT "backup_codes_user_id_code_set_code_hash_pk" PRIMARY KEY("user_id","code_set","code_hash"),
	CONSTRAINT "backup_codes_set" CHECK ("core"."backup_codes"."code_set" in ('pending', 'active')),
	CONSTRAINT "backup_codes_used" CHECK ("core"."backup_codes"."used_at" is null or "core"."backup_codes"."code_set" = 'active')
);

ALTER TABLE "core"."step_up_starts" DROP CONSTRAINT "step_up_starts_factor";

ALTER TABLE "core"."step_up_starts" DROP CONSTRAINT "step_up_starts_proof";

ALTER TABLE "core"."authenticators" ADD CONSTRAINT "authenticators_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "core"."backup_codes" ADD CONSTRAINT "backup_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;

CREATE INDEX "authenticators_expiry_idx" ON "core"."authenticators" USING btree ("expires_at");

CREATE INDEX "backup_codes_pending_idx" ON "core"."backup_codes" USING btree ("created_at") WHERE "core"."backup_codes"."code_set" = 'pending';

ALTER TABLE "core"."step_up_starts" ADD CONSTRAINT "step_up_starts_factor" CHECK ("core"."step_up_starts"."factor" in ('passkey', 'authenticator', 'password_and_code', 'code'));

ALTER TABLE "core"."step_up_starts" ADD CONSTRAINT "step_up_starts_proof" CHECK (("core"."step_up_starts"."factor" = 'passkey') = ("core"."step_up_starts"."passkey_challenge" is not null) and ("core"."step_up_starts"."factor" in ('password_and_code', 'code')) = ("core"."step_up_starts"."code_hash" is not null));
