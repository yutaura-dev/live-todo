ALTER TABLE `tasks` ADD `number` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_number_unique` ON `tasks` (`number`);