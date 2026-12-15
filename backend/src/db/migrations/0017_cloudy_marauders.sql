CREATE TYPE "public"."attendance_status" AS ENUM('present', 'late', 'half_day', 'absent');--> statement-breakpoint
CREATE TYPE "public"."task_priority" AS ENUM('low', 'medium', 'high', 'urgent');--> statement-breakpoint
CREATE TYPE "public"."task_status" AS ENUM('pending', 'in_progress', 'completed', 'overdue');--> statement-breakpoint
CREATE TABLE "attendance_records" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"business_id" text NOT NULL,
	"work_date" date NOT NULL,
	"check_in_at" timestamp,
	"check_out_at" timestamp,
	"total_hours" numeric(5, 2),
	"status" "attendance_status" DEFAULT 'present' NOT NULL,
	"break_minutes" integer DEFAULT 0 NOT NULL,
	"notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "daily_tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"assigned_to_user_id" text NOT NULL,
	"assigned_by_user_id" text NOT NULL,
	"lead_id" text,
	"priority" "task_priority" DEFAULT 'medium' NOT NULL,
	"task_date" date NOT NULL,
	"due_at" timestamp,
	"status" "task_status" DEFAULT 'pending' NOT NULL,
	"completed_at" timestamp,
	"remarks" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "employee_login_history" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"business_id" text NOT NULL,
	"login_at" timestamp DEFAULT now() NOT NULL,
	"logout_at" timestamp,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_user_date_idx" ON "attendance_records" USING btree ("user_id","work_date");--> statement-breakpoint
CREATE INDEX "attendance_business_date_idx" ON "attendance_records" USING btree ("business_id","work_date");--> statement-breakpoint
CREATE INDEX "daily_tasks_business_date_idx" ON "daily_tasks" USING btree ("business_id","task_date");--> statement-breakpoint
CREATE INDEX "daily_tasks_assignee_status_idx" ON "daily_tasks" USING btree ("assigned_to_user_id","status");--> statement-breakpoint
CREATE INDEX "login_history_business_login_idx" ON "employee_login_history" USING btree ("business_id","login_at");--> statement-breakpoint
CREATE INDEX "login_history_user_idx" ON "employee_login_history" USING btree ("user_id");