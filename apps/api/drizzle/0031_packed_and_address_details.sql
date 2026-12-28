ALTER TYPE "public"."order_status" ADD VALUE 'packed' BEFORE 'done';--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "delivery_details" text;