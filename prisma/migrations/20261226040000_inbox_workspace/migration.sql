-- CreateTable
CREATE TABLE `InboxDraft` (
    `key` CHAR(64) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `threadId` VARCHAR(191) NOT NULL,
    `audience` VARCHAR(12) NOT NULL,
    `snapshot` CHAR(64) NOT NULL,
    `ciphertext` LONGTEXT NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `InboxDraft_assetId_threadId_idx`(`assetId`, `threadId`),
    INDEX `InboxDraft_userId_updatedAt_idx`(`userId`, `updatedAt`),
    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InboxAnnotation` (
    `key` CHAR(64) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `threadId` VARCHAR(191) NOT NULL,
    `messageId` VARCHAR(191) NOT NULL,
    `starred` BOOLEAN NOT NULL DEFAULT false,
    `note` TEXT NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `InboxAnnotation_userId_threadId_idx`(`userId`, `threadId`),
    INDEX `InboxAnnotation_assetId_threadId_idx`(`assetId`, `threadId`),
    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InboxTranslation` (
    `key` CHAR(64) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `threadId` VARCHAR(191) NOT NULL,
    `messageId` VARCHAR(191) NOT NULL,
    `revision` CHAR(64) NOT NULL,
    `target` VARCHAR(24) NOT NULL,
    `state` VARCHAR(16) NOT NULL,
    `requestId` VARCHAR(64) NOT NULL,
    `provider` VARCHAR(48) NOT NULL,
    `model` VARCHAR(128) NOT NULL,
    `failure` VARCHAR(64) NOT NULL,
    `ciphertext` LONGTEXT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `InboxTranslation_assetId_threadId_idx`(`assetId`, `threadId`),
    INDEX `InboxTranslation_messageId_target_idx`(`messageId`, `target`),
    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InboxPreference` (
    `key` CHAR(64) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `threadId` VARCHAR(191) NOT NULL,
    `language` VARCHAR(48) NOT NULL DEFAULT '',
    `autoTranslate` BOOLEAN NULL,
    `readAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `InboxPreference_userId_threadId_idx`(`userId`, `threadId`),
    INDEX `InboxPreference_assetId_threadId_idx`(`assetId`, `threadId`),
    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InboxBusinessPolicy` (
    `key` CHAR(64) NOT NULL,
    `provider` VARCHAR(24) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `brand` VARCHAR(80) NOT NULL,
    `alias` VARCHAR(80) NOT NULL,
    `mode` VARCHAR(20) NOT NULL,
    `updatedBy` VARCHAR(191) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,

    UNIQUE INDEX `InboxBusinessPolicy_provider_accountId_key`(`provider`, `accountId`),
    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InboxOperation` (
    `key` CHAR(64) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `threadId` VARCHAR(191) NOT NULL,
    `audience` VARCHAR(12) NOT NULL,
    `action` VARCHAR(24) NOT NULL,
    `reference` VARCHAR(191) NOT NULL,
    `snapshot` CHAR(64) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `InboxOperation_assetId_threadId_idx`(`assetId`, `threadId`),
    INDEX `InboxOperation_userId_createdAt_idx`(`userId`, `createdAt`),
    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

