CREATE TABLE "bot_users" (
	"chat_id" bigint PRIMARY KEY NOT NULL,
	"username" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "bot_users_username_unique" ON "bot_users" USING btree ("username");