CREATE TABLE `exchange_credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`exchange` text NOT NULL,
	`label` text,
	`read_only` integer NOT NULL,
	`sealed` text NOT NULL,
	`key_id` text NOT NULL,
	`created_at_us` integer NOT NULL,
	`updated_at_us` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `exchange_credentials_user_id_idx` ON `exchange_credentials` (`user_id`);