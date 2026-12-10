CREATE INDEX "outbox_published_idx" ON "core"."outbox" USING btree ("published_at","id") WHERE "core"."outbox"."published_at" is not null;

CREATE INDEX "inbox_received_idx" ON "core"."inbox" USING btree ("received_at","consumer","event_id");
