CREATE TYPE "public"."courier_level" AS ENUM('novice', 'trusted');--> statement-breakpoint
CREATE TYPE "public"."courier_status" AS ENUM('registering', 'pending', 'approved', 'blocked');--> statement-breakpoint
CREATE TABLE "courier_selfies" (
	"courier_id" integer PRIMARY KEY NOT NULL,
	"image" "bytea" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "couriers" (
	"id" serial PRIMARY KEY NOT NULL,
	"telegram_user_id" bigint NOT NULL,
	"telegram_username" text,
	"first_name" text,
	"last_name" text,
	"district" text,
	"phone" text,
	"status" "courier_status" DEFAULT 'registering' NOT NULL,
	"level" "courier_level" DEFAULT 'novice' NOT NULL,
	"is_favourite" boolean DEFAULT false NOT NULL,
	"id_seen" boolean DEFAULT false NOT NULL,
	"owner_note" text,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "couriers_telegram_user_id_unique" UNIQUE("telegram_user_id")
);
--> statement-breakpoint
ALTER TABLE "courier_selfies" ADD CONSTRAINT "courier_selfies_courier_id_couriers_id_fk" FOREIGN KEY ("courier_id") REFERENCES "public"."couriers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "couriers_status_idx" ON "couriers" USING btree ("status","id");