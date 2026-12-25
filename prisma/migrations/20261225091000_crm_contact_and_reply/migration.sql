-- AlterTable
ALTER TABLE `Customer` ADD COLUMN `address` TEXT NULL,
    ADD COLUMN `avatarUrl` VARCHAR(512) NULL,
    ADD COLUMN `companyId` VARCHAR(191) NULL,
    ADD COLUMN `companyPrimary` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `contactTimezone` VARCHAR(80) NULL,
    ADD COLUMN `gender` VARCHAR(32) NULL,
    ADD COLUMN `historyState` VARCHAR(24) NULL,
    ADD COLUMN `jobTitle` VARCHAR(191) NULL,
    ADD COLUMN `manualContactAt` DATETIME(3) NULL,
    ADD COLUMN `manualFields` JSON NULL,
    ADD COLUMN `preferredChannel` VARCHAR(40) NULL,
    ADD COLUMN `preferredLanguage` VARCHAR(191) NULL,
    ADD COLUMN `province` VARCHAR(191) NULL,
    ADD COLUMN `remarkName` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `Setting` ADD COLUMN `crmPolicy` JSON NULL;

-- AlterTable
ALTER TABLE `WhatsAppMessage` ADD COLUMN `confirmedAt` DATETIME(3) NULL,
    ADD COLUMN `countsContact` BOOLEAN NULL,
    ADD COLUMN `countsReply` BOOLEAN NULL,
    ADD COLUMN `coversThrough` INTEGER NULL,
    ADD COLUMN `sendKind` VARCHAR(32) NULL,
    ADD COLUMN `sendTemplateId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `CrmInbound` (
    `seq` INTEGER NOT NULL AUTO_INCREMENT,
    `messageId` VARCHAR(191) NOT NULL,
    `customerId` VARCHAR(191) NOT NULL,
    `conversationId` VARCHAR(191) NOT NULL,
    `receivedAt` DATETIME(3) NOT NULL,
    `answeredBy` VARCHAR(191) NULL,

    UNIQUE INDEX `CrmInbound_messageId_key`(`messageId`),
    INDEX `CrmInbound_customerId_answeredBy_receivedAt_idx`(`customerId`, `answeredBy`, `receivedAt`),
    INDEX `CrmInbound_conversationId_answeredBy_seq_idx`(`conversationId`, `answeredBy`, `seq`),
    PRIMARY KEY (`seq`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CrmCompany` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `website` VARCHAR(191) NULL,
    `domain` VARCHAR(191) NULL,
    `country` VARCHAR(191) NULL,
    `address` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `CrmCompany_domain_idx`(`domain`),
    INDEX `CrmCompany_name_idx`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CrmChannel` (
    `id` VARCHAR(191) NOT NULL,
    `customerId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(32) NOT NULL,
    `value` VARCHAR(191) NOT NULL,
    `normalized` VARCHAR(191) NOT NULL,
    `note` TEXT NULL,
    `source` VARCHAR(191) NOT NULL,
    `primaryContact` BOOLEAN NOT NULL DEFAULT false,
    `valid` BOOLEAN NOT NULL DEFAULT true,
    `available` BOOLEAN NULL,
    `blocked` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `CrmChannel_normalized_blocked_idx`(`normalized`, `blocked`),
    UNIQUE INDEX `CrmChannel_customerId_kind_normalized_key`(`customerId`, `kind`, `normalized`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CrmConflict` (
    `id` VARCHAR(191) NOT NULL,
    `customerId` VARCHAR(191) NOT NULL,
    `field` VARCHAR(40) NOT NULL,
    `before` TEXT NOT NULL,
    `incoming` TEXT NOT NULL,
    `eventKey` VARCHAR(191) NOT NULL,
    `occurredAt` DATETIME(3) NOT NULL,
    `resolution` VARCHAR(191) NULL,
    `decidedBy` VARCHAR(191) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `CrmConflict_customerId_resolution_idx`(`customerId`, `resolution`),
    UNIQUE INDEX `CrmConflict_customerId_eventKey_field_key`(`customerId`, `eventKey`, `field`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CrmReview` (
    `id` VARCHAR(191) NOT NULL,
    `key` VARCHAR(191) NOT NULL,
    `reason` VARCHAR(191) NOT NULL,
    `payload` JSON NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'PENDING',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `CrmReview_key_key`(`key`),
    INDEX `CrmReview_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `Customer_companyId_idx` ON `Customer`(`companyId`);

-- CreateIndex
CREATE INDEX `Customer_historyState_createdAt_idx` ON `Customer`(`historyState`, `createdAt`);

-- CreateIndex
CREATE INDEX `WhatsAppMessage_conversationId_customerId_sentAt_idx` ON `WhatsAppMessage`(`conversationId`, `customerId`, `sentAt`);

-- AddForeignKey
ALTER TABLE `Customer` ADD CONSTRAINT `Customer_companyId_fkey` FOREIGN KEY (`companyId`) REFERENCES `CrmCompany`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CrmInbound` ADD CONSTRAINT `CrmInbound_messageId_fkey` FOREIGN KEY (`messageId`) REFERENCES `WhatsAppMessage`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CrmInbound` ADD CONSTRAINT `CrmInbound_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `Customer`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CrmChannel` ADD CONSTRAINT `CrmChannel_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `Customer`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CrmConflict` ADD CONSTRAINT `CrmConflict_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `Customer`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

