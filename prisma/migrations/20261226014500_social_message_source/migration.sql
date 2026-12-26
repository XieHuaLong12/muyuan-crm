-- Existing rows deliberately remain NULL. Never infer past message origins from a later entry into a thread.
ALTER TABLE `SocialMessage`
  ADD COLUMN `source` VARCHAR(32) NULL,
  ADD COLUMN `adId` VARCHAR(191) NULL,
  ADD COLUMN `adName` VARCHAR(191) NULL;

CREATE INDEX `SocialMessage_adId_sentAt_idx` ON `SocialMessage`(`adId`, `sentAt`);
