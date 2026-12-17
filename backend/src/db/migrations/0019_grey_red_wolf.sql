CREATE TABLE "task_activity" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"business_id" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"from_json" jsonb,
	"to_json" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_attachments" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"business_id" text NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_boards" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"team_id" text,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_checklist_items" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"business_id" text NOT NULL,
	"text" text NOT NULL,
	"done" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_columns" (
	"id" text PRIMARY KEY NOT NULL,
	"board_id" text NOT NULL,
	"business_id" text NOT NULL,
	"name" text NOT NULL,
	"key" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"wip_limit" integer,
	"is_done" boolean DEFAULT false NOT NULL,
	"color" text DEFAULT '#64748B' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_comments" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"business_id" text NOT NULL,
	"user_id" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_members" (
	"id" text PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"user_id" text NOT NULL,
	"business_id" text NOT NULL,
	"joined_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "teams" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"lead_user_id" text NOT NULL,
	"color" text DEFAULT '#0EA5E9' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "daily_tasks" ALTER COLUMN "assigned_to_user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_tasks" ADD COLUMN "board_id" text;--> statement-breakpoint
ALTER TABLE "daily_tasks" ADD COLUMN "column_id" text;--> statement-breakpoint
ALTER TABLE "daily_tasks" ADD COLUMN "position" text DEFAULT 'a0' NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_tasks" ADD COLUMN "team_id" text;--> statement-breakpoint
ALTER TABLE "daily_tasks" ADD COLUMN "reporter_id" text;--> statement-breakpoint
ALTER TABLE "daily_tasks" ADD COLUMN "parent_task_id" text;--> statement-breakpoint
ALTER TABLE "daily_tasks" ADD COLUMN "labels" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_tasks" ADD COLUMN "start_date" date;--> statement-breakpoint
ALTER TABLE "daily_tasks" ADD COLUMN "estimate_minutes" integer;--> statement-breakpoint
ALTER TABLE "daily_tasks" ADD COLUMN "is_overdue" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_tasks" ADD COLUMN "archived_at" timestamp;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "manager_id" text;--> statement-breakpoint
CREATE INDEX "task_activity_task_created_idx" ON "task_activity" USING btree ("task_id","created_at");--> statement-breakpoint
CREATE INDEX "task_attachments_task_idx" ON "task_attachments" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "task_boards_business_team_idx" ON "task_boards" USING btree ("business_id","team_id");--> statement-breakpoint
CREATE INDEX "task_checklist_task_pos_idx" ON "task_checklist_items" USING btree ("task_id","position");--> statement-breakpoint
CREATE INDEX "task_columns_board_pos_idx" ON "task_columns" USING btree ("board_id","position");--> statement-breakpoint
CREATE INDEX "task_comments_task_created_idx" ON "task_comments" USING btree ("task_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "team_members_team_user_idx" ON "team_members" USING btree ("team_id","user_id");--> statement-breakpoint
CREATE INDEX "team_members_team_idx" ON "team_members" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "team_members_user_idx" ON "team_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "teams_business_name_idx" ON "teams" USING btree ("business_id","name");--> statement-breakpoint
CREATE INDEX "teams_lead_idx" ON "teams" USING btree ("lead_user_id");--> statement-breakpoint
CREATE INDEX "daily_tasks_board_col_pos_idx" ON "daily_tasks" USING btree ("business_id","board_id","column_id","position");--> statement-breakpoint
CREATE INDEX "daily_tasks_assignee_col_idx" ON "daily_tasks" USING btree ("assigned_to_user_id","column_id");--> statement-breakpoint
CREATE INDEX "daily_tasks_team_due_idx" ON "daily_tasks" USING btree ("team_id","due_at");--> statement-breakpoint
CREATE INDEX "daily_tasks_business_archived_idx" ON "daily_tasks" USING btree ("business_id","archived_at");