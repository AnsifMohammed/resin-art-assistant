ALTER TABLE "orders" ALTER COLUMN "gst_rate" SET DATA TYPE numeric(5, 2);--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "gst_rate" SET DEFAULT '0';--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "gst_invoice_number" text;