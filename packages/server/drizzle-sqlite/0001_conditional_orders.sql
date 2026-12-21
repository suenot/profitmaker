CREATE TABLE `conditional_orders` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`sso_user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`exchange` text NOT NULL,
	`market` text NOT NULL,
	`symbol` text NOT NULL,
	`side` text NOT NULL,
	`amount` real NOT NULL,
	`kind` text NOT NULL,
	`when` text NOT NULL,
	`trigger_price` real,
	`trail_percent` real,
	`trail_amount` real,
	`peak_price` real,
	`order_type` text NOT NULL,
	`limit_price` real,
	`reduce_only` integer DEFAULT false NOT NULL,
	`oco_group` text,
	`status` text DEFAULT 'active' NOT NULL,
	`order_id` text,
	`message` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`fired_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `conditional_orders_status_idx` ON `conditional_orders` (`status`);--> statement-breakpoint
CREATE INDEX `conditional_orders_user_id_idx` ON `conditional_orders` (`user_id`);