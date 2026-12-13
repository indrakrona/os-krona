ALTER TABLE "tasks" ADD COLUMN "changed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_ws_changed" ON "tasks" USING btree ("workspace_id","changed_at");--> statement-breakpoint
UPDATE "tasks" SET "changed_at" = "updated_at";--> statement-breakpoint
CREATE OR REPLACE FUNCTION kos_task_changed() RETURNS trigger AS $$
BEGIN
  NEW.changed_at := clock_timestamp();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS tasks_changed ON "tasks";--> statement-breakpoint
CREATE TRIGGER tasks_changed BEFORE UPDATE ON "tasks" FOR EACH ROW EXECUTE FUNCTION kos_task_changed();
