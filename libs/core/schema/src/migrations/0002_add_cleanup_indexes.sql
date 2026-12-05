CREATE INDEX "otp_challenges_expiry_idx" ON "core"."otp_challenges" USING btree ("expires_at");

CREATE INDEX "sessions_revoked_idx" ON "core"."sessions" USING btree ("revoked_at") WHERE "core"."sessions"."revoked_at" is not null;

CREATE INDEX "sessions_idle_idx" ON "core"."sessions" USING btree ("last_used_at") WHERE "core"."sessions"."revoked_at" is null;

CREATE INDEX "session_token_pairs_replaced_idx" ON "core"."session_token_pairs" USING btree ("refresh_expires_at") WHERE "core"."session_token_pairs"."rotated_at" is not null;
