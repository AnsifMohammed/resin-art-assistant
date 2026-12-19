CREATE TYPE "public"."interview_mode" AS ENUM('online', 'onsite');--> statement-breakpoint
CREATE TYPE "public"."interview_status" AS ENUM('scheduled', 'rescheduled', 'completed', 'cancelled');--> statement-breakpoint
CREATE TABLE "interviews" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"conversation_id" text,
	"scheduled_at" timestamp NOT NULL,
	"duration_minutes" integer DEFAULT 30 NOT NULL,
	"mode" "interview_mode" DEFAULT 'online' NOT NULL,
	"location_or_link" text,
	"interviewer_user_id" text,
	"role_applied" text,
	"status" "interview_status" DEFAULT 'scheduled' NOT NULL,
	"notes" text,
	"cancel_reason" text,
	"confirmation_sent_at" timestamp,
	"created_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "resume_file_name" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "resume_mime_type" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "resume_size_bytes" integer;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "role_applied" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "must_change_password" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "interviews_business_idx" ON "interviews" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "interviews_customer_idx" ON "interviews" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "interviews_business_scheduled_idx" ON "interviews" USING btree ("business_id","status","scheduled_at");--> statement-breakpoint
CREATE INDEX "interviews_interviewer_idx" ON "interviews" USING btree ("interviewer_user_id");