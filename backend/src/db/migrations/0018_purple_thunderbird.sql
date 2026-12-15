ALTER TYPE "public"."broadcast_segment" ADD VALUE 'screened';--> statement-breakpoint
ALTER TYPE "public"."broadcast_segment" ADD VALUE 'shortlisted';--> statement-breakpoint
ALTER TYPE "public"."broadcast_segment" ADD VALUE 'interview';--> statement-breakpoint
ALTER TYPE "public"."broadcast_segment" ADD VALUE 'placed';--> statement-breakpoint
ALTER TYPE "public"."broadcast_segment" ADD VALUE 'rejected';--> statement-breakpoint
ALTER TYPE "public"."escalation_reason" ADD VALUE 'intent_salary_query' BEFORE 'window_closed';--> statement-breakpoint
ALTER TYPE "public"."ig_comment_category" ADD VALUE 'job_enquiry' BEFORE 'compliment';--> statement-breakpoint
ALTER TYPE "public"."ig_comment_category" ADD VALUE 'how_to_apply' BEFORE 'compliment';--> statement-breakpoint
ALTER TYPE "public"."ig_comment_category" ADD VALUE 'salary' BEFORE 'compliment';--> statement-breakpoint
ALTER TYPE "public"."ig_comment_category" ADD VALUE 'eligibility' BEFORE 'compliment';