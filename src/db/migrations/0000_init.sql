CREATE TYPE "public"."alert_state" AS ENUM('open', 'acknowledged', 'closed');--> statement-breakpoint
CREATE TYPE "public"."severity" AS ENUM('info', 'notice', 'warning', 'critical');--> statement-breakpoint
CREATE TYPE "public"."source_kind" AS ENUM('app', 'server');--> statement-breakpoint
CREATE TABLE "alert_events" (
	"alert_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	CONSTRAINT "alert_events_alert_id_source_id_event_id_pk" PRIMARY KEY("alert_id","source_id","event_id")
);
--> statement-breakpoint
CREATE TABLE "alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_id" text NOT NULL,
	"group_key" text NOT NULL,
	"severity" "severity" NOT NULL,
	"state" "alert_state" DEFAULT 'open' NOT NULL,
	"title" text NOT NULL,
	"reason" text NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"event_count" integer DEFAULT 0 NOT NULL,
	"source_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"acknowledged_by" text,
	"closed_by" text,
	"note" text,
	"summary" jsonb,
	"notified_severity" text
);
--> statement-breakpoint
CREATE TABLE "events" (
	"source_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"severity" "severity" NOT NULL,
	"ip" "inet",
	"country" char(2),
	"asn" integer,
	"user_agent" text,
	"actor_sub" text,
	"actor_key" text,
	"actor_name" text,
	"actor_role" text,
	"target" text,
	"attributes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "events_source_id_id_pk" PRIMARY KEY("source_id","id")
);
--> statement-breakpoint
CREATE TABLE "mutes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_id" text NOT NULL,
	"group_key" text NOT NULL,
	"until" timestamp with time zone,
	"reason" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operators" (
	"subject" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by" text
);
--> statement-breakpoint
CREATE TABLE "recipients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"phone" text,
	"sms_critical" boolean DEFAULT false NOT NULL,
	"email_all" boolean DEFAULT false NOT NULL,
	"digest" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rule_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "rule_settings" (
	"rule_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"key_hash" text NOT NULL,
	"prefix" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "source_keys_keyHash_unique" UNIQUE("key_hash")
);
--> statement-breakpoint
CREATE TABLE "sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" "source_kind" NOT NULL,
	"environment" text NOT NULL,
	"expected_interval_seconds" integer DEFAULT 60 NOT NULL,
	"trap_paths" text[],
	"last_seen_at" timestamp with time zone,
	"agent_version" text,
	"dropped_total" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"disabled_at" timestamp with time zone,
	CONSTRAINT "sources_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "traffic_minutes" (
	"source_id" uuid NOT NULL,
	"minute" timestamp with time zone NOT NULL,
	"status2xx" integer DEFAULT 0 NOT NULL,
	"status3xx" integer DEFAULT 0 NOT NULL,
	"status4xx" integer DEFAULT 0 NOT NULL,
	"status5xx" integer DEFAULT 0 NOT NULL,
	"count401" integer DEFAULT 0 NOT NULL,
	"count403" integer DEFAULT 0 NOT NULL,
	"count404" integer DEFAULT 0 NOT NULL,
	"count429" integer DEFAULT 0 NOT NULL,
	"avg_ms" integer DEFAULT 0 NOT NULL,
	"max_ms" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "traffic_minutes_source_id_minute_pk" PRIMARY KEY("source_id","minute")
);
--> statement-breakpoint
CREATE TABLE "traffic_top_ips" (
	"source_id" uuid NOT NULL,
	"minute" timestamp with time zone NOT NULL,
	"ip" "inet" NOT NULL,
	"requests" integer DEFAULT 0 NOT NULL,
	"errors4xx" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "traffic_top_ips_source_id_minute_ip_pk" PRIMARY KEY("source_id","minute","ip")
);
--> statement-breakpoint
ALTER TABLE "alert_events" ADD CONSTRAINT "alert_events_alert_id_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."alerts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_keys" ADD CONSTRAINT "source_keys_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "traffic_minutes" ADD CONSTRAINT "traffic_minutes_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "traffic_top_ips" ADD CONSTRAINT "traffic_top_ips_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "alerts_open_rule_group_uq" ON "alerts" USING btree ("rule_id","group_key") WHERE state <> 'closed';--> statement-breakpoint
CREATE INDEX "alerts_state_last_seen_at_idx" ON "alerts" USING btree ("state","last_seen_at");--> statement-breakpoint
CREATE INDEX "events_kind_occurred_at_idx" ON "events" USING btree ("kind","occurred_at");--> statement-breakpoint
CREATE INDEX "events_ip_occurred_at_idx" ON "events" USING btree ("ip","occurred_at");--> statement-breakpoint
CREATE INDEX "events_actor_sub_occurred_at_idx" ON "events" USING btree ("actor_sub","occurred_at");--> statement-breakpoint
CREATE INDEX "events_actor_key_occurred_at_idx" ON "events" USING btree ("actor_key","occurred_at");--> statement-breakpoint
CREATE INDEX "events_source_id_occurred_at_idx" ON "events" USING btree ("source_id","occurred_at");--> statement-breakpoint
CREATE INDEX "mutes_rule_group_idx" ON "mutes" USING btree ("rule_id","group_key");--> statement-breakpoint
CREATE INDEX "source_keys_source_id_idx" ON "source_keys" USING btree ("source_id");