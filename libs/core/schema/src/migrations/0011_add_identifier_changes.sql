CREATE TABLE "core"."identifier_changes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"old_value" text,
	"new_value" text NOT NULL,
	"cancel_token_hash" text NOT NULL,
	"status" text NOT NULL,
	"made_at" timestamp (3) with time zone NOT NULL,
	"settles_at" timestamp (3) with time zone NOT NULL,
	"cancelled_at" timestamp (3) with time zone,
	CONSTRAINT "identifier_changes_cancel_token_hash_unique" UNIQUE("cancel_token_hash"),
	CONSTRAINT "identifier_changes_kind" CHECK ("core"."identifier_changes"."kind" in ('phone', 'email')),
	CONSTRAINT "identifier_changes_status" CHECK ("core"."identifier_changes"."status" in ('made', 'cancelled')),
	CONSTRAINT "identifier_changes_cancelled" CHECK (("core"."identifier_changes"."status" = 'cancelled') = ("core"."identifier_changes"."cancelled_at" is not null)),
	CONSTRAINT "identifier_changes_values" CHECK ("core"."identifier_changes"."old_value" is null or "core"."identifier_changes"."old_value" <> "core"."identifier_changes"."new_value"),
	CONSTRAINT "identifier_changes_times" CHECK ("core"."identifier_changes"."settles_at" > "core"."identifier_changes"."made_at")
);

ALTER TABLE "core"."otp_challenges" DROP CONSTRAINT "otp_challenges_purpose";

ALTER TABLE "core"."sessions" DROP CONSTRAINT "sessions_revoke_reason";

ALTER TABLE "core"."identifier_changes" ADD CONSTRAINT "identifier_changes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;

CREATE INDEX "identifier_changes_user_kind_idx" ON "core"."identifier_changes" USING btree ("user_id","kind","made_at");

CREATE INDEX "identifier_changes_new_idx" ON "core"."identifier_changes" USING btree ("kind","new_value");

CREATE INDEX "identifier_changes_old_idx" ON "core"."identifier_changes" USING btree ("kind","old_value");

CREATE INDEX "identifier_changes_made_idx" ON "core"."identifier_changes" USING btree ("made_at");

ALTER TABLE "core"."otp_challenges" ADD CONSTRAINT "otp_challenges_purpose" CHECK ("core"."otp_challenges"."purpose" in ('verify_identifier', 'login', 'password_reset', 'recovery', 'identifier_change'));

ALTER TABLE "core"."sessions" ADD CONSTRAINT "sessions_revoke_reason" CHECK ("core"."sessions"."revoke_reason" is null or "core"."sessions"."revoke_reason" in ('signed_out', 'signed_out_everywhere', 'password_changed', 'reuse_detected', 'recovered', 'identifier_change_cancelled'));
