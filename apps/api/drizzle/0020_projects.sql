CREATE TABLE IF NOT EXISTS "budget_lines" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"block" text NOT NULL,
	"team" text DEFAULT '' NOT NULL,
	"item" text NOT NULL,
	"unit_cost" bigint DEFAULT 0 NOT NULL,
	"qty" double precision DEFAULT 1 NOT NULL,
	"unit" text DEFAULT '' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_events" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"detail" jsonb,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_gaps" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"role" text NOT NULL,
	"plan" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"raised_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_settings" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"money_viewers" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_teams" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"team" text NOT NULL,
	"lead_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"confirmed_by" text,
	"confirmed_at" timestamp with time zone,
	"position" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "projects" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"client" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"stage" text DEFAULT 'brief' NOT NULL,
	"start_month" text NOT NULL,
	"months" integer DEFAULT 1 NOT NULL,
	"kickoff_date" text,
	"bd_lead_id" text,
	"exec_lead_id" text,
	"space_id" text,
	"quote_no" text DEFAULT '' NOT NULL,
	"quote_version" text DEFAULT '' NOT NULL,
	"quote_date" text DEFAULT '' NOT NULL,
	"quote_amount" bigint DEFAULT 0 NOT NULL,
	"vat_rate" double precision DEFAULT 11 NOT NULL,
	"brief" jsonb NOT NULL,
	"budget_status" text DEFAULT 'draft' NOT NULL,
	"budget_source" text DEFAULT 'cos' NOT NULL,
	"budget_note" text DEFAULT '' NOT NULL,
	"budget_submitted_by" text,
	"budget_approved_by" text,
	"budget_approved_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "budget_lines_project" ON "budget_lines" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_events_project_at" ON "project_events" USING btree ("project_id","at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_gaps_project" ON "project_gaps" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_teams_project" ON "project_teams" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "projects_ws" ON "projects" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "projects_ws_quote" ON "projects" USING btree ("workspace_id","quote_no","quote_version") WHERE quote_no <> '';