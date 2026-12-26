-- CreateTable
CREATE TABLE `OutreachExposure` (
    `customerId` VARCHAR(191) NOT NULL,
    `groupKey` VARCHAR(191) NOT NULL,
    `firstAt` DATETIME(3) NOT NULL,
    `assignedAt` DATETIME(3) NULL,
    `assignedScriptId` VARCHAR(191) NULL,
    `assignedCode` VARCHAR(32) NULL,
    `observedScriptId` VARCHAR(191) NULL,
    `observedCode` VARCHAR(32) NULL,
    `matchType` VARCHAR(8) NOT NULL,
    `grade` VARCHAR(1) NOT NULL,
    `language` VARCHAR(4) NOT NULL,
    `channel` VARCHAR(16) NOT NULL,
    `country` VARCHAR(191) NOT NULL,
    `product` VARCHAR(191) NOT NULL,
    `leadAttributionId` VARCHAR(191) NULL,
    `adId` VARCHAR(191) NULL,
    `recordedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `OutreachExposure_groupKey_key`(`groupKey`),
    INDEX `OutreachExposure_firstAt_assignedScriptId_idx`(`firstAt`, `assignedScriptId`),
    PRIMARY KEY (`customerId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `OutreachExposure` ADD CONSTRAINT `OutreachExposure_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `Customer`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
