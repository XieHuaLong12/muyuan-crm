-- CreateTable
CREATE TABLE `AdVerifiedDay` (
    `accountId` VARCHAR(191) NOT NULL,
    `metricDate` DATE NOT NULL,
    `runId` VARCHAR(191) NOT NULL,
    `syncedAt` DATETIME(3) NOT NULL,
    `rowCount` INTEGER NOT NULL,
    `facts` JSON NOT NULL,

    INDEX `AdVerifiedDay_metricDate_idx`(`metricDate`),
    PRIMARY KEY (`accountId`, `metricDate`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
