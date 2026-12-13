CREATE INDEX "events_occurred_at_idx" ON "events" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "traffic_minutes_minute_idx" ON "traffic_minutes" USING btree ("minute");--> statement-breakpoint
CREATE INDEX "traffic_top_ips_minute_idx" ON "traffic_top_ips" USING btree ("minute");