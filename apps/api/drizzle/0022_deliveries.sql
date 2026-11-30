CREATE TYPE "public"."delivery_status" AS ENUM('offered', 'accepted', 'picked_up', 'delivered', 'cancelled');--> statement-breakpoint
CREATE TABLE "deliveries" (
	"id" serial PRIMARY KEY NOT NULL,
	"order_id" integer NOT NULL,
	"courier_id" integer,
	"only_courier_id" integer,
	"status" "delivery_status" DEFAULT 'offered' NOT NULL,
	"fee_amd" integer NOT NULL,
	"area" text,
	"code" text NOT NULL,
	"code_attempts" integer DEFAULT 0 NOT NULL,
	"offered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone,
	"picked_up_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"fee_paid_at" timestamp with time zone,
	CONSTRAINT "deliveries_fee_non_negative" CHECK ("deliveries"."fee_amd" >= 0)
);
--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_courier_id_couriers_id_fk" FOREIGN KEY ("courier_id") REFERENCES "public"."couriers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_only_courier_id_couriers_id_fk" FOREIGN KEY ("only_courier_id") REFERENCES "public"."couriers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "deliveries_one_live_per_order" ON "deliveries" USING btree ("order_id") WHERE "deliveries"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "deliveries_courier_idx" ON "deliveries" USING btree ("courier_id","status");--> statement-breakpoint
CREATE INDEX "deliveries_status_idx" ON "deliveries" USING btree ("status","id");