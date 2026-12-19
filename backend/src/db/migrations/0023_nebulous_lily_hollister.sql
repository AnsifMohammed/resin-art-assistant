ALTER TABLE "user_presence" ADD COLUMN "manual_status" text;--> statement-breakpoint
ALTER TABLE "user_presence" ADD COLUMN "status_message" text;--> statement-breakpoint
ALTER TABLE "user_presence" ADD COLUMN "manual_status_expires_at" timestamp;--> statement-breakpoint
ALTER TABLE "user_presence" ADD COLUMN "manual_status_set_at" timestamp;