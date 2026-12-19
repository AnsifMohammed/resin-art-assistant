CREATE TABLE "employee_profiles" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"user_id" text NOT NULL,
	"employee_code" text,
	"phone" text,
	"date_of_birth" date,
	"gender" text,
	"address_line" text,
	"city" text,
	"state" text,
	"pincode" text,
	"emergency_contact_name" text,
	"emergency_contact_phone" text,
	"emergency_contact_relation" text,
	"designation" text,
	"department" text,
	"joining_date" date,
	"photo_url" text,
	"profile_completed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "login_events" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"user_id" text,
	"email_attempted" text,
	"success" boolean NOT NULL,
	"failure_reason" text,
	"mfa_used" boolean DEFAULT false NOT NULL,
	"ip" text,
	"user_agent" text,
	"device_label" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "presence_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"user_id" text NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"ended_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "user_presence" (
	"user_id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"last_heartbeat_at" timestamp,
	"last_activity_at" timestamp,
	"current_status" text DEFAULT 'offline' NOT NULL,
	"status_since" timestamp
);
--> statement-breakpoint
ALTER TABLE "attendance_records" ADD COLUMN "source" text DEFAULT 'manual';--> statement-breakpoint
ALTER TABLE "attendance_records" ADD COLUMN "late_by_minutes" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mfa_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mfa_secret_encrypted" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mfa_recovery_hashes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mfa_enabled_at" timestamp;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mfa_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "employee_profiles_user_idx" ON "employee_profiles" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "employee_profiles_business_idx" ON "employee_profiles" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "login_events_business_created_idx" ON "login_events" USING btree ("business_id","created_at");--> statement-breakpoint
CREATE INDEX "login_events_user_idx" ON "login_events" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "presence_sessions_business_started_idx" ON "presence_sessions" USING btree ("business_id","started_at");--> statement-breakpoint
CREATE INDEX "presence_sessions_user_idx" ON "presence_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "user_presence_business_idx" ON "user_presence" USING btree ("business_id");