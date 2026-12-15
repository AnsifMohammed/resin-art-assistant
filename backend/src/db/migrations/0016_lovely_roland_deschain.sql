CREATE TYPE "public"."lead_stage" AS ENUM('new', 'screened', 'shortlisted', 'interview', 'placed', 'rejected');--> statement-breakpoint
ALTER TABLE "conversations" ALTER COLUMN "tag" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."conv_tag";--> statement-breakpoint
CREATE TYPE "public"."conv_tag" AS ENUM('new_enquiry', 'screening', 'interview_scheduled', 'offer_sent', 'follow_up');--> statement-breakpoint
ALTER TABLE "conversations" ALTER COLUMN "tag" SET DATA TYPE "public"."conv_tag" USING "tag"::"public"."conv_tag";--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "role" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."role";--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('super_admin', 'hr_manager', 'team_lead', 'employee');--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "role" SET DATA TYPE "public"."role" USING "role"::"public"."role";--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "lead_stage" "lead_stage" DEFAULT 'new' NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "experience_years" integer;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "experience_level" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "job_preferences" jsonb DEFAULT '{}'::jsonb;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "skills" jsonb DEFAULT '[]'::jsonb;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "lead_category" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "fit_score" integer;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "resume_url" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "assigned_to_user_id" text;--> statement-breakpoint
CREATE INDEX "customers_lead_stage_idx" ON "customers" USING btree ("business_id","lead_stage");--> statement-breakpoint
CREATE INDEX "customers_assigned_user_idx" ON "customers" USING btree ("assigned_to_user_id");