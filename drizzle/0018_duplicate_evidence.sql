ALTER TABLE `duplicate_pairs` ADD `reasons` text;--> statement-breakpoint
ALTER TABLE `duplicate_pairs` ADD `resolved_by` text;--> statement-breakpoint
ALTER TABLE `duplicate_pairs` ADD `updated_at` integer;--> statement-breakpoint
-- Before this migration, pairs above 90% were confirmed automatically and
-- every other decided pair was a researcher decision.
UPDATE `duplicate_pairs` SET `resolved_by` = CASE
  WHEN `status` = 'confirmed_duplicate' AND `confidence` > 90 THEN 'auto'
  WHEN `status` IN ('confirmed_duplicate', 'keep_both') THEN 'researcher'
  ELSE NULL END;
