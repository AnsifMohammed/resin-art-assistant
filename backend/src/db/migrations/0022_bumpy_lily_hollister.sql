ALTER TABLE "employee_profiles" ADD COLUMN "alternate_phone" text;--> statement-breakpoint
ALTER TABLE "employee_profiles" ADD COLUMN "personal_email" text;--> statement-breakpoint
ALTER TABLE "employee_profiles" ADD COLUMN "blood_group" text;--> statement-breakpoint
ALTER TABLE "employee_profiles" ADD COLUMN "marital_status" text;--> statement-breakpoint
ALTER TABLE "employee_profiles" ADD COLUMN "qualification" text;--> statement-breakpoint
ALTER TABLE "employee_profiles" ADD COLUMN "years_of_experience" integer;--> statement-breakpoint
ALTER TABLE "employee_profiles" ADD COLUMN "employment_type" text;--> statement-breakpoint
ALTER TABLE "employee_profiles" ADD COLUMN "work_location" text;--> statement-breakpoint
ALTER TABLE "employee_profiles" ADD COLUMN "skills" text;--> statement-breakpoint
ALTER TABLE "employee_profiles" ADD COLUMN "linkedin_url" text;--> statement-breakpoint
ALTER TABLE "employee_profiles" ADD COLUMN "previous_employer" text;--> statement-breakpoint
ALTER TABLE "employee_profiles" ADD COLUMN "notice_period_days" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "blocked_reason" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "blocked_at" timestamp;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "blocked_by_user_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "deleted_at" timestamp;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "deleted_by_user_id" text;