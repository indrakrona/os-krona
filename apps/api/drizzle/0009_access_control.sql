CREATE TABLE IF NOT EXISTS "access_events" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"location_type" text NOT NULL,
	"location_id" text NOT NULL,
	"principal" text NOT NULL,
	"member_id" text NOT NULL,
	"from_level" text,
	"to_level" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "member_access" text DEFAULT 'open-full' NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "access_events_ws_at" ON "access_events" USING btree ("workspace_id","at");