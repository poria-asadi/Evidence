-- The bibliographic database each record came from. Existing records stay NULL
-- and are filled in from their stored raw record the first time the import
-- step of their review is opened.
ALTER TABLE `references` ADD `source_database` text;--> statement-breakpoint
CREATE INDEX `idx_duplicate_pairs_right` ON `duplicate_pairs` (`right_reference_id`,`status`);--> statement-breakpoint
CREATE INDEX `idx_duplicate_pairs_left` ON `duplicate_pairs` (`left_reference_id`,`status`);
