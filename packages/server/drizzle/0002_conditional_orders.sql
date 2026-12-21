CREATE TABLE "conditional_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"sso_user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"exchange" text NOT NULL,
	"market" text NOT NULL,
	"symbol" text NOT NULL,
	"side" text NOT NULL,
	"amount" double precision NOT NULL,
	"kind" text NOT NULL,
	"when" text NOT NULL,
	"trigger_price" double precision,
	"trail_percent" double precision,
	"trail_amount" double precision,
	"peak_price" double precision,
	"order_type" text NOT NULL,
	"limit_price" double precision,
	"reduce_only" boolean DEFAULT false NOT NULL,
	"oco_group" text,
	"status" text DEFAULT 'active' NOT NULL,
	"order_id" text,
	"message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fired_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "conditional_orders" ADD CONSTRAINT "conditional_orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conditional_orders_status_idx" ON "conditional_orders" USING btree ("status");--> statement-breakpoint
CREATE INDEX "conditional_orders_user_id_idx" ON "conditional_orders" USING btree ("user_id");