CREATE TABLE "core"."staff_roles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"permissions" text[] NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "staff_roles_key" CHECK ("core"."staff_roles"."key" is null or "core"."staff_roles"."key" = 'hk_admin')
);

CREATE TABLE "core"."staff_members" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"role_id" uuid NOT NULL,
	"status" text NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"invited_by" uuid,
	CONSTRAINT "staff_members_status" CHECK ("core"."staff_members"."status" in ('active', 'suspended', 'removed')),
	CONSTRAINT "staff_members_email_lower" CHECK ("core"."staff_members"."email" = lower("core"."staff_members"."email"))
);

CREATE TABLE "core"."staff_invites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"role_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by" uuid,
	"created_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"accepted_at" timestamp (3) with time zone,
	"revoked_at" timestamp (3) with time zone,
	"setup_secret_ciphertext" text,
	"setup_secret_key_id" text,
	CONSTRAINT "staff_invites_setup_secret" CHECK (("core"."staff_invites"."setup_secret_ciphertext" is null) = ("core"."staff_invites"."setup_secret_key_id" is null))
);

CREATE TABLE "core"."staff_authenticators" (
	"staff_id" uuid PRIMARY KEY NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"secret_key_id" text NOT NULL,
	"last_step" bigint
);

CREATE TABLE "core"."staff_backup_codes" (
	"staff_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"used_at" timestamp (3) with time zone,
	CONSTRAINT "staff_backup_codes_staff_id_code_hash_pk" PRIMARY KEY("staff_id","code_hash")
);

CREATE TABLE "core"."staff_attempts" (
	"staff_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"count" integer NOT NULL,
	"last_attempt_at" timestamp (3) with time zone,
	"locked_until" timestamp (3) with time zone,
	CONSTRAINT "staff_attempts_staff_id_kind_pk" PRIMARY KEY("staff_id","kind"),
	CONSTRAINT "staff_attempts_kind" CHECK ("core"."staff_attempts"."kind" in ('password', 'code')),
	CONSTRAINT "staff_attempts_count" CHECK ("core"."staff_attempts"."count" >= 0)
);

CREATE TABLE "core"."staff_pending_sign_ins" (
	"id" uuid PRIMARY KEY NOT NULL,
	"staff_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"used_at" timestamp (3) with time zone
);

CREATE TABLE "core"."staff_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"staff_id" uuid NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"ends_at" timestamp (3) with time zone NOT NULL,
	"second_step" text NOT NULL,
	"access_hash" text NOT NULL,
	"access_expires_at" timestamp (3) with time zone NOT NULL,
	"refresh_hash" text NOT NULL,
	"previous_refresh_hash" text,
	"rotated_at" timestamp (3) with time zone,
	"ended_at" timestamp (3) with time zone,
	"end_reason" text,
	CONSTRAINT "staff_sessions_second_step" CHECK ("core"."staff_sessions"."second_step" in ('authenticator', 'backup_code')),
	CONSTRAINT "staff_sessions_end_reason" CHECK (("core"."staff_sessions"."ended_at" is null and "core"."staff_sessions"."end_reason" is null) or ("core"."staff_sessions"."ended_at" is not null and "core"."staff_sessions"."end_reason" in ('signed_out', 'suspended', 'removed', 'role_changed', 'reuse_detected'))),
	CONSTRAINT "staff_sessions_ends_after_start" CHECK ("core"."staff_sessions"."ends_at" > "core"."staff_sessions"."started_at")
);

ALTER TABLE "core"."staff_members" ADD CONSTRAINT "staff_members_role_id_staff_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "core"."staff_roles"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."staff_invites" ADD CONSTRAINT "staff_invites_role_id_staff_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "core"."staff_roles"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."staff_authenticators" ADD CONSTRAINT "staff_authenticators_staff_id_staff_members_id_fk" FOREIGN KEY ("staff_id") REFERENCES "core"."staff_members"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."staff_backup_codes" ADD CONSTRAINT "staff_backup_codes_staff_id_staff_members_id_fk" FOREIGN KEY ("staff_id") REFERENCES "core"."staff_members"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."staff_attempts" ADD CONSTRAINT "staff_attempts_staff_id_staff_members_id_fk" FOREIGN KEY ("staff_id") REFERENCES "core"."staff_members"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."staff_pending_sign_ins" ADD CONSTRAINT "staff_pending_sign_ins_staff_id_staff_members_id_fk" FOREIGN KEY ("staff_id") REFERENCES "core"."staff_members"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."staff_sessions" ADD CONSTRAINT "staff_sessions_staff_id_staff_members_id_fk" FOREIGN KEY ("staff_id") REFERENCES "core"."staff_members"("id") ON DELETE no action ON UPDATE no action;

CREATE UNIQUE INDEX "staff_roles_key_uq" ON "core"."staff_roles" USING btree ("key") WHERE "core"."staff_roles"."key" is not null;

CREATE UNIQUE INDEX "staff_roles_name_key_uq" ON "core"."staff_roles" USING btree ("name_key");

CREATE UNIQUE INDEX "staff_members_email_uq" ON "core"."staff_members" USING btree ("email") WHERE "core"."staff_members"."status" <> 'removed';

CREATE INDEX "staff_members_role_idx" ON "core"."staff_members" USING btree ("role_id");

CREATE UNIQUE INDEX "staff_invites_token_hash_uq" ON "core"."staff_invites" USING btree ("token_hash");

CREATE INDEX "staff_invites_email_idx" ON "core"."staff_invites" USING btree ("email");

CREATE INDEX "staff_invites_role_idx" ON "core"."staff_invites" USING btree ("role_id");

CREATE UNIQUE INDEX "staff_pending_sign_ins_token_hash_uq" ON "core"."staff_pending_sign_ins" USING btree ("token_hash");

CREATE UNIQUE INDEX "staff_sessions_access_hash_uq" ON "core"."staff_sessions" USING btree ("access_hash");

CREATE UNIQUE INDEX "staff_sessions_refresh_hash_uq" ON "core"."staff_sessions" USING btree ("refresh_hash");

CREATE UNIQUE INDEX "staff_sessions_previous_refresh_hash_uq" ON "core"."staff_sessions" USING btree ("previous_refresh_hash") WHERE "core"."staff_sessions"."previous_refresh_hash" is not null;

CREATE INDEX "staff_sessions_staff_idx" ON "core"."staff_sessions" USING btree ("staff_id");
