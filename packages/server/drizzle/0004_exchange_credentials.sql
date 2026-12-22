CREATE TABLE "exchange_credentials" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"exchange" text NOT NULL,
	"label" text,
	"read_only" boolean NOT NULL,
	"sealed" text NOT NULL,
	"key_id" text NOT NULL,
	"created_at_us" bigint NOT NULL,
	"updated_at_us" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "exchange_credentials" ADD CONSTRAINT "exchange_credentials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "exchange_credentials_user_id_idx" ON "exchange_credentials" USING btree ("user_id");