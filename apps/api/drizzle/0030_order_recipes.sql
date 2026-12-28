CREATE TABLE "order_recipes" (
	"order_id" integer PRIMARY KEY NOT NULL,
	"recipe_name" text NOT NULL,
	"base" text NOT NULL,
	"modifiers" text[] NOT NULL,
	"spices" text[] NOT NULL,
	"weight_grams" integer NOT NULL,
	"price_amd" integer,
	CONSTRAINT "order_recipes_price_non_negative" CHECK ("order_recipes"."price_amd" IS NULL OR "order_recipes"."price_amd" >= 0)
);
--> statement-breakpoint
ALTER TABLE "order_recipes" ADD CONSTRAINT "order_recipes_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;