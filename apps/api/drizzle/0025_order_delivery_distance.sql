ALTER TABLE "orders" ADD COLUMN "delivery_lat" double precision;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "delivery_lng" double precision;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "delivery_distance_m" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "courier_fee_amd" integer;