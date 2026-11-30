CREATE TYPE "public"."courier_transport" AS ENUM('foot', 'bicycle', 'scooter', 'motorcycle', 'car');--> statement-breakpoint
ALTER TABLE "couriers" ADD COLUMN "transport" "courier_transport";