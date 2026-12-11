CREATE TABLE "core"."recovery_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"identifier_kind" text NOT NULL,
	"identifier_value" text NOT NULL,
	"cancel_token_hash" text NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"ready_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"ended_at" timestamp (3) with time zone,
	"cancelled_by" text,
	CONSTRAINT "recovery_requests_cancel_token_hash_unique" UNIQUE("cancel_token_hash"),
	CONSTRAINT "recovery_requests_kind" CHECK ("core"."recovery_requests"."identifier_kind" in ('phone', 'email')),
	CONSTRAINT "recovery_requests_status" CHECK ("core"."recovery_requests"."status" in ('open', 'cancelled', 'completed', 'expired')),
	CONSTRAINT "recovery_requests_cancelled_by" CHECK ("core"."recovery_requests"."cancelled_by" is null or "core"."recovery_requests"."cancelled_by" in ('link', 'session', 'sign_in')),
	CONSTRAINT "recovery_requests_ended" CHECK (("core"."recovery_requests"."status" = 'open') = ("core"."recovery_requests"."ended_at" is null)),
	CONSTRAINT "recovery_requests_canceller" CHECK (("core"."recovery_requests"."status" = 'cancelled') = ("core"."recovery_requests"."cancelled_by" is not null)),
	CONSTRAINT "recovery_requests_times" CHECK ("core"."recovery_requests"."ready_at" > "core"."recovery_requests"."started_at" and "core"."recovery_requests"."expires_at" > "core"."recovery_requests"."ready_at")
);

ALTER TABLE "core"."otp_challenges" DROP CONSTRAINT "otp_challenges_purpose";

ALTER TABLE "core"."sessions" DROP CONSTRAINT "sessions_revoke_reason";

ALTER TABLE "core"."recovery_requests" ADD CONSTRAINT "recovery_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;

CREATE UNIQUE INDEX "recovery_requests_open_uq" ON "core"."recovery_requests" USING btree ("user_id") WHERE "core"."recovery_requests"."status" = 'open';

CREATE INDEX "recovery_requests_user_started_idx" ON "core"."recovery_requests" USING btree ("user_id","started_at");

CREATE INDEX "recovery_requests_started_idx" ON "core"."recovery_requests" USING btree ("started_at");

ALTER TABLE "core"."otp_challenges" ADD CONSTRAINT "otp_challenges_purpose" CHECK ("core"."otp_challenges"."purpose" in ('verify_identifier', 'login', 'password_reset', 'recovery'));

ALTER TABLE "core"."sessions" ADD CONSTRAINT "sessions_revoke_reason" CHECK ("core"."sessions"."revoke_reason" is null or "core"."sessions"."revoke_reason" in ('signed_out', 'signed_out_everywhere', 'password_changed', 'reuse_detected', 'recovered'));
