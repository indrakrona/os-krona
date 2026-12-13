-- Merge anything held twice for the same ClickUp id before the unique rules go on. The copy kept is the earliest;
-- everything that pointed at a duplicate (lists, tasks, comments, history, files, time, notices, subtasks,
-- dependencies) is moved onto it, then the duplicate row is removed.
CREATE TEMP TABLE dup_spaces ON COMMIT DROP AS SELECT id, keep FROM (SELECT id, first_value(id) OVER (PARTITION BY workspace_id, external_id ORDER BY position, id) AS keep FROM spaces WHERE external_id IS NOT NULL) x WHERE id <> keep;--> statement-breakpoint
UPDATE folders f SET space_id = d.keep FROM dup_spaces d WHERE f.space_id = d.id;--> statement-breakpoint
UPDATE lists l SET space_id = d.keep FROM dup_spaces d WHERE l.space_id = d.id;--> statement-breakpoint
DELETE FROM spaces WHERE id IN (SELECT id FROM dup_spaces);--> statement-breakpoint
CREATE TEMP TABLE dup_folders ON COMMIT DROP AS SELECT id, keep FROM (SELECT id, first_value(id) OVER (PARTITION BY workspace_id, external_id ORDER BY position, id) AS keep FROM folders WHERE external_id IS NOT NULL) x WHERE id <> keep;--> statement-breakpoint
UPDATE lists l SET folder_id = d.keep FROM dup_folders d WHERE l.folder_id = d.id;--> statement-breakpoint
DELETE FROM folders WHERE id IN (SELECT id FROM dup_folders);--> statement-breakpoint
CREATE TEMP TABLE dup_lists ON COMMIT DROP AS SELECT id, keep FROM (SELECT id, first_value(id) OVER (PARTITION BY workspace_id, external_id ORDER BY position, id) AS keep FROM lists WHERE external_id IS NOT NULL) x WHERE id <> keep;--> statement-breakpoint
UPDATE tasks t SET list_id = d.keep FROM dup_lists d WHERE t.list_id = d.id;--> statement-breakpoint
DELETE FROM lists WHERE id IN (SELECT id FROM dup_lists);--> statement-breakpoint
CREATE TEMP TABLE dup_tasks ON COMMIT DROP AS SELECT id, keep FROM (SELECT id, first_value(id) OVER (PARTITION BY workspace_id, external_id ORDER BY (deleted_at IS NULL) DESC, key, id) AS keep FROM tasks WHERE external_id IS NOT NULL) x WHERE id <> keep;--> statement-breakpoint
UPDATE comments c SET task_id = d.keep FROM dup_tasks d WHERE c.task_id = d.id;--> statement-breakpoint
UPDATE activity a SET task_id = d.keep FROM dup_tasks d WHERE a.task_id = d.id;--> statement-breakpoint
UPDATE notices n SET task_id = d.keep FROM dup_tasks d WHERE n.task_id = d.id;--> statement-breakpoint
UPDATE time_entries e SET task_id = d.keep FROM dup_tasks d WHERE e.task_id = d.id;--> statement-breakpoint
UPDATE attachments a SET task_id = d.keep FROM dup_tasks d WHERE a.task_id = d.id;--> statement-breakpoint
UPDATE tasks t SET parent_id = d.keep FROM dup_tasks d WHERE t.parent_id = d.id;--> statement-breakpoint
UPDATE tasks t SET waiting_on = (SELECT COALESCE(jsonb_agg(DISTINCT COALESCE(d.keep, e.v)), '[]'::jsonb) FROM jsonb_array_elements_text(t.waiting_on) AS e(v) LEFT JOIN dup_tasks d ON d.id = e.v) WHERE EXISTS (SELECT 1 FROM jsonb_array_elements_text(t.waiting_on) AS e(v) JOIN dup_tasks d ON d.id = e.v);--> statement-breakpoint
DELETE FROM tasks WHERE id IN (SELECT id FROM dup_tasks);--> statement-breakpoint
DELETE FROM comments c USING (SELECT id, first_value(id) OVER (PARTITION BY workspace_id, external_id ORDER BY created_at, id) AS keep FROM comments WHERE external_id IS NOT NULL) x WHERE c.id = x.id AND x.id <> x.keep;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "clickup_docs" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"drive_id" text,
	"location" text DEFAULT '' NOT NULL,
	"content_hash" text,
	"archived" boolean DEFAULT false NOT NULL,
	"synced_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "clickup_docs_ws_external" ON "clickup_docs" USING btree ("workspace_id","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "comments_ws_external" ON "comments" USING btree ("workspace_id","external_id") WHERE external_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "folders_ws_external" ON "folders" USING btree ("workspace_id","external_id") WHERE external_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lists_ws_external" ON "lists" USING btree ("workspace_id","external_id") WHERE external_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "spaces_ws_external" ON "spaces" USING btree ("workspace_id","external_id") WHERE external_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tasks_ws_external" ON "tasks" USING btree ("workspace_id","external_id") WHERE external_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "time_entries_ws_external" ON "time_entries" USING btree ("workspace_id","external_id") WHERE external_id is not null;