-- AlterTable
ALTER TABLE `AdDailyMetric` ADD COLUMN `metaAttribution` VARCHAR(64) NULL,
    ADD COLUMN `metaPurchaseRoas` DECIMAL(20, 6) NULL,
    ADD COLUMN `metaPurchaseValue` DECIMAL(20, 4) NULL,
    ADD COLUMN `metaPurchases` DECIMAL(18, 4) NULL;

-- CreateTable
CREATE TABLE `MetaAdCoverage` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `metricDate` DATE NOT NULL,
    `grain` VARCHAR(24) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `rowCount` INTEGER NOT NULL DEFAULT 0,
    `runId` VARCHAR(191) NOT NULL,
    `syncedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `MetaAdCoverage_accountId_metricDate_grain_key`(`accountId`, `metricDate`, `grain`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
