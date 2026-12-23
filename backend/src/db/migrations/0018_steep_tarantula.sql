CREATE TYPE "public"."custom_field_scope" AS ENUM('all', 'income', 'expense');--> statement-breakpoint
CREATE TYPE "public"."custom_field_type" AS ENUM('text', 'number', 'date', 'select', 'boolean');--> statement-breakpoint
CREATE TYPE "public"."ledger_entry_type" AS ENUM('income', 'expense');--> statement-breakpoint
CREATE TYPE "public"."ledger_payment_method" AS ENUM('cash', 'upi', 'bank_transfer', 'card', 'other');--> statement-breakpoint
CREATE TYPE "public"."ledger_status" AS ENUM('paid', 'pending', 'cancelled');--> statement-breakpoint
CREATE TABLE "expense_categories" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"name" text NOT NULL,
	"type" "ledger_entry_type" NOT NULL,
	"color" text DEFAULT '#64748B' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 100 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expense_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"type" "ledger_entry_type" NOT NULL,
	"category_id" text NOT NULL,
	"title" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"entry_date" date NOT NULL,
	"payment_method" "ledger_payment_method" DEFAULT 'upi' NOT NULL,
	"status" "ledger_status" DEFAULT 'paid' NOT NULL,
	"party_name" text,
	"reference_no" text,
	"notes" text,
	"receipt_url" text,
	"custom_fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source_payment_id" text,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expense_field_definitions" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"field_type" "custom_field_type" DEFAULT 'text' NOT NULL,
	"applies_to" "custom_field_scope" DEFAULT 'all' NOT NULL,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"required" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 100 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "expense_entries" ADD CONSTRAINT "expense_entries_category_id_expense_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."expense_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expense_categories_business_type_idx" ON "expense_categories" USING btree ("business_id","type","active");--> statement-breakpoint
CREATE INDEX "expense_entries_business_date_idx" ON "expense_entries" USING btree ("business_id","entry_date");--> statement-breakpoint
CREATE INDEX "expense_entries_business_type_status_idx" ON "expense_entries" USING btree ("business_id","type","status");--> statement-breakpoint
CREATE INDEX "expense_entries_business_category_idx" ON "expense_entries" USING btree ("business_id","category_id");--> statement-breakpoint
CREATE UNIQUE INDEX "expense_field_defs_business_key_idx" ON "expense_field_definitions" USING btree ("business_id","key");--> statement-breakpoint
CREATE INDEX "expense_field_defs_business_active_idx" ON "expense_field_definitions" USING btree ("business_id","active");