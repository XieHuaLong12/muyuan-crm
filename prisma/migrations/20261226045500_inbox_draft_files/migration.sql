-- CreateTable
CREATE TABLE `InboxDraftFile` (
    `mediaId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `businessKey` CHAR(64) NOT NULL,
    `conversationId` VARCHAR(191) NOT NULL,
    `messageId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `InboxDraftFile_messageId_key`(`messageId`),
    INDEX `InboxDraftFile_userId_businessKey_conversationId_idx`(`userId`, `businessKey`, `conversationId`),
    PRIMARY KEY (`mediaId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `InboxDraftFile` ADD CONSTRAINT `InboxDraftFile_mediaId_fkey` FOREIGN KEY (`mediaId`) REFERENCES `MediaAsset`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `InboxDraftFile` ADD CONSTRAINT `InboxDraftFile_messageId_fkey` FOREIGN KEY (`messageId`) REFERENCES `WhatsAppMessage`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
