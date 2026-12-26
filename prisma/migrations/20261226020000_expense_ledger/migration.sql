-- CreateTable
CREATE TABLE `ExpenseEntry` (
    `id` VARCHAR(191) NOT NULL,
    `workspaceId` VARCHAR(64) NOT NULL DEFAULT 'system',
    `actorId` VARCHAR(191) NOT NULL,
    `occurredOn` DATE NOT NULL,
    `currency` VARCHAR(3) NOT NULL,
    `amount` DECIMAL(14, 2) NOT NULL,
    `category` VARCHAR(64) NOT NULL,
    `businessLine` VARCHAR(80) NOT NULL DEFAULT '',
    `project` VARCHAR(100) NOT NULL DEFAULT '',
    `kind` VARCHAR(24) NOT NULL,
    `source` VARCHAR(24) NOT NULL DEFAULT 'MANUAL',
    `externalKey` VARCHAR(160) NULL,
    `adAccountId` VARCHAR(191) NULL,
    `adId` VARCHAR(191) NULL,
    `customerId` VARCHAR(191) NULL,
    `orderId` VARCHAR(191) NULL,
    `note` TEXT NOT NULL,
    `status` VARCHAR(24) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `reversalOf` VARCHAR(191) NULL,
    `refundOf` VARCHAR(191) NULL,
    `planId` VARCHAR(191) NULL,
    `allocated` DECIMAL(14, 2) NOT NULL DEFAULT 0,
    `channel` VARCHAR(40) NOT NULL DEFAULT '',
    `exchangeRate` DECIMAL(18, 8) NULL,
    `exchangeCurrency` VARCHAR(3) NULL,
    `exchangeSource` VARCHAR(120) NULL,
    `exchangeOn` DATE NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ExpenseEntry_reversalOf_key`(`reversalOf`),
    INDEX `ExpenseEntry_workspaceId_occurredOn_currency_idx`(`workspaceId`, `occurredOn`, `currency`),
    INDEX `ExpenseEntry_workspaceId_businessLine_occurredOn_idx`(`workspaceId`, `businessLine`, `occurredOn`),
    INDEX `ExpenseEntry_workspaceId_status_occurredOn_idx`(`workspaceId`, `status`, `occurredOn`),
    INDEX `ExpenseEntry_adAccountId_adId_occurredOn_idx`(`adAccountId`, `adId`, `occurredOn`),
    INDEX `ExpenseEntry_customerId_occurredOn_idx`(`customerId`, `occurredOn`),
    INDEX `ExpenseEntry_orderId_idx`(`orderId`),
    INDEX `ExpenseEntry_refundOf_idx`(`refundOf`),
    INDEX `ExpenseEntry_planId_occurredOn_idx`(`planId`, `occurredOn`),
    UNIQUE INDEX `ExpenseEntry_workspaceId_source_externalKey_key`(`workspaceId`, `source`, `externalKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ExpenseChange` (
    `id` VARCHAR(191) NOT NULL,
    `workspaceId` VARCHAR(64) NOT NULL DEFAULT 'system',
    `actorId` VARCHAR(191) NOT NULL,
    `requestId` VARCHAR(100) NOT NULL,
    `digest` CHAR(64) NOT NULL,
    `expenseId` VARCHAR(191) NULL,
    `planId` VARCHAR(191) NULL,
    `operation` VARCHAR(32) NOT NULL,
    `reason` VARCHAR(255) NOT NULL DEFAULT '',
    `before` JSON NULL,
    `after` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ExpenseChange_expenseId_createdAt_idx`(`expenseId`, `createdAt`),
    INDEX `ExpenseChange_planId_createdAt_idx`(`planId`, `createdAt`),
    UNIQUE INDEX `ExpenseChange_workspaceId_actorId_requestId_key`(`workspaceId`, `actorId`, `requestId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ExpenseMatch` (
    `id` VARCHAR(191) NOT NULL,
    `expenseId` VARCHAR(191) NOT NULL,
    `activeKey` CHAR(64) NULL,
    `factKey` CHAR(64) NOT NULL,
    `adAccountId` VARCHAR(191) NOT NULL,
    `adId` VARCHAR(191) NOT NULL,
    `metricDate` DATE NOT NULL,
    `currency` VARCHAR(3) NOT NULL,
    `amount` DECIMAL(14, 2) NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `releasedAt` DATETIME(3) NULL,

    UNIQUE INDEX `ExpenseMatch_activeKey_key`(`activeKey`),
    INDEX `ExpenseMatch_expenseId_releasedAt_idx`(`expenseId`, `releasedAt`),
    INDEX `ExpenseMatch_factKey_idx`(`factKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ExpenseReceipt` (
    `id` VARCHAR(191) NOT NULL,
    `expenseId` VARCHAR(191) NOT NULL,
    `filename` VARCHAR(160) NOT NULL,
    `mime` VARCHAR(64) NOT NULL,
    `bytes` MEDIUMBLOB NOT NULL,
    `size` INTEGER NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ExpenseReceipt_expenseId_createdAt_idx`(`expenseId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ExpensePlan` (
    `id` VARCHAR(191) NOT NULL,
    `workspaceId` VARCHAR(64) NOT NULL DEFAULT 'system',
    `actorId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(20) NOT NULL,
    `title` VARCHAR(100) NOT NULL,
    `businessLine` VARCHAR(80) NOT NULL DEFAULT '',
    `category` VARCHAR(64) NOT NULL DEFAULT '',
    `amount` DECIMAL(14, 2) NOT NULL,
    `currency` VARCHAR(3) NOT NULL,
    `startsOn` DATE NOT NULL,
    `reminderDays` INTEGER NOT NULL DEFAULT 7,
    `threshold` INTEGER NOT NULL DEFAULT 80,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `version` INTEGER NOT NULL DEFAULT 1,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `ExpensePlan_workspaceId_startsOn_enabled_idx`(`workspaceId`, `startsOn`, `enabled`),
    INDEX `ExpensePlan_workspaceId_businessLine_currency_idx`(`workspaceId`, `businessLine`, `currency`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AdSyncCheckpoint` (
    `accountId` VARCHAR(191) NOT NULL,
    `leaseId` VARCHAR(191) NULL,
    `leaseUntil` DATETIME(3) NULL,
    `requestedFrom` DATE NULL,
    `requestedTo` DATE NULL,
    `nextFrom` DATE NULL,
    `lastSuccessAt` DATETIME(3) NULL,
    `lastRunId` VARCHAR(191) NULL,
    `status` VARCHAR(20) NOT NULL,
    `error` VARCHAR(500) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`accountId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AdCreativeSnapshot` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `adId` VARCHAR(191) NOT NULL,
    `creativeId` VARCHAR(191) NULL,
    `title` TEXT NULL,
    `copy` TEXT NULL,
    `previewUrl` TEXT NULL,
    `regions` JSON NULL,
    `formId` VARCHAR(191) NULL,
    `status` VARCHAR(24) NOT NULL,
    `error` VARCHAR(300) NULL,
    `syncedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AdCreativeSnapshot_creativeId_idx`(`creativeId`),
    UNIQUE INDEX `AdCreativeSnapshot_accountId_adId_key`(`accountId`, `adId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ExpenseChange` ADD CONSTRAINT `ExpenseChange_expenseId_fkey` FOREIGN KEY (`expenseId`) REFERENCES `ExpenseEntry`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ExpenseMatch` ADD CONSTRAINT `ExpenseMatch_expenseId_fkey` FOREIGN KEY (`expenseId`) REFERENCES `ExpenseEntry`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ExpenseReceipt` ADD CONSTRAINT `ExpenseReceipt_expenseId_fkey` FOREIGN KEY (`expenseId`) REFERENCES `ExpenseEntry`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

