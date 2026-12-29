-- An order may carry several recipes now: the row gets its own id, and order_id stops being the key.
ALTER TABLE "order_recipes" DROP CONSTRAINT "order_recipes_pkey";--> statement-breakpoint
ALTER TABLE "order_recipes" ADD COLUMN "id" serial PRIMARY KEY NOT NULL;--> statement-breakpoint
CREATE INDEX "order_recipes_order_idx" ON "order_recipes" USING btree ("order_id");
