ALTER TABLE "attachments" ADD COLUMN "comment_id" text;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "draft" boolean DEFAULT false NOT NULL;