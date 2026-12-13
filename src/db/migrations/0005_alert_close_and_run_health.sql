ALTER TABLE "alerts" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "alerts" ADD COLUMN "notify_pending_since" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "rule_runs" ADD COLUMN "succeeded" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "rule_runs" ADD COLUMN "failed_rules" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
CREATE INDEX "alerts_rule_group_closed_at_idx" ON "alerts" USING btree ("rule_id","group_key","closed_at");--> statement-breakpoint
-- Backfill: closed alerts get their last activity as the close time; pending notifications count from the first
-- sighting; finished runs whose window loaded (no `window:` error) count as succeeded.
UPDATE "alerts" SET "closed_at" = "last_seen_at" WHERE "state" = 'closed';--> statement-breakpoint
UPDATE "alerts" SET "notify_pending_since" = "first_seen_at";--> statement-breakpoint
UPDATE "rule_runs" SET "succeeded" = true WHERE "finished_at" IS NOT NULL AND ("error" IS NULL OR "error" NOT LIKE 'window:%');
