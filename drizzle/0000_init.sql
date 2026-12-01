CREATE TABLE `contacts` (
	`chat_id` text PRIMARY KEY NOT NULL,
	`channel` text DEFAULT 'whatsapp' NOT NULL,
	`name` text,
	`status` text DEFAULT 'none' NOT NULL,
	`guide_replied_at` integer,
	`chitchat_replied_at` integer,
	`reply_at` integer,
	`last_message_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `itinerary_days` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`trip_id` integer NOT NULL,
	`date` text NOT NULL,
	`program` text NOT NULL,
	`meeting_point` text,
	`meeting_time` text,
	`hotel` text,
	FOREIGN KEY (`trip_id`) REFERENCES `trips`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `itinerary_trip_date_idx` ON `itinerary_days` (`trip_id`,`date`);--> statement-breakpoint
CREATE TABLE `messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chat_id` text NOT NULL,
	`role` text NOT NULL,
	`text` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`chat_id`) REFERENCES `contacts`(`chat_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `messages_chat_id_idx` ON `messages` (`chat_id`,`id`);--> statement-breakpoint
CREATE TABLE `pending_messages` (
	`message_id` text PRIMARY KEY NOT NULL,
	`chat_id` text NOT NULL,
	`text` text NOT NULL,
	`received_at` integer NOT NULL,
	`category` text NOT NULL,
	`reply` text NOT NULL,
	`reaction` text,
	`reply_token` text,
	`read_token` text,
	FOREIGN KEY (`chat_id`) REFERENCES `contacts`(`chat_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `pending_chat_id_idx` ON `pending_messages` (`chat_id`,`received_at`);--> statement-breakpoint
CREATE TABLE `processed_messages` (
	`message_id` text PRIMARY KEY NOT NULL,
	`chat_id` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `processed_chat_id_idx` ON `processed_messages` (`chat_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `trip_members` (
	`trip_id` integer NOT NULL,
	`chat_id` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`trip_id`, `chat_id`),
	FOREIGN KEY (`trip_id`) REFERENCES `trips`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chat_id`) REFERENCES `contacts`(`chat_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `trip_members_chat_id_idx` ON `trip_members` (`chat_id`);--> statement-breakpoint
CREATE TABLE `trips` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`starts_on` text NOT NULL,
	`ends_on` text NOT NULL,
	`time_zone` text NOT NULL,
	`countries` text,
	`notes` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
