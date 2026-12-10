CREATE TABLE IF NOT EXISTS "clickup_sync" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"token_sealed" text NOT NULL,
	"team_id" text NOT NULL,
	"team_name" text DEFAULT '' NOT NULL,
	"space_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"space_names" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"include_closed" boolean DEFAULT true NOT NULL,
	"include_comments" boolean DEFAULT true NOT NULL,
	"auto" text DEFAULT 'off' NOT NULL,
	"saved_by" text NOT NULL,
	"last_synced_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "kind" text DEFAULT 'import' NOT NULL;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "started_by" text;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "progress" jsonb DEFAULT '{"listsDone":0,"listsTotal":0,"tasks":0,"step":""}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "heartbeat_at" timestamp with time zone;