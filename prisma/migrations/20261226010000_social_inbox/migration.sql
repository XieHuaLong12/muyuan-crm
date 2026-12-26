-- CreateTable
CREATE TABLE `SocialAsset` (
    `id` VARCHAR(191) NOT NULL,
    `workspaceId` VARCHAR(48) NOT NULL DEFAULT 'system',
    `platform` VARCHAR(16) NOT NULL,
    `appId` VARCHAR(64) NOT NULL,
    `externalId` VARCHAR(128) NOT NULL,
    `pageId` VARCHAR(128) NOT NULL,
    `brand` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `loginType` VARCHAR(40) NOT NULL DEFAULT 'FACEBOOK_LOGIN',
    `apiVersion` VARCHAR(16) NOT NULL,
    `principal` VARCHAR(191) NOT NULL,
    `grantedBy` VARCHAR(191) NOT NULL,
    `encryptedToken` LONGTEXT NULL,
    `tokenExpiresAt` DATETIME(3) NULL,
    `permissions` JSON NOT NULL,
    `tasks` JSON NOT NULL,
    `subscriptions` JSON NOT NULL,
    `evidence` JSON NULL,
    `accessLevel` VARCHAR(24) NOT NULL DEFAULT 'UNVERIFIED',
    `state` VARCHAR(24) NOT NULL DEFAULT 'PENDING',
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `writeEnabled` BOOLEAN NOT NULL DEFAULT false,
    `authVersion` INTEGER NOT NULL DEFAULT 1,
    `reason` VARCHAR(500) NOT NULL DEFAULT '',
    `retryAt` DATETIME(3) NULL,
    `lastSyncAt` DATETIME(3) NULL,
    `lastCallbackAt` DATETIME(3) NULL,
    `lastVerifiedAt` DATETIME(3) NULL,
    `gapSince` DATETIME(3) NULL,
    `syncCursor` JSON NULL,
    `purgePending` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `SocialAsset_workspaceId_enabled_state_idx`(`workspaceId`, `enabled`, `state`),
    INDEX `SocialAsset_appId_pageId_idx`(`appId`, `pageId`),
    UNIQUE INDEX `SocialAsset_workspaceId_appId_platform_externalId_key`(`workspaceId`, `appId`, `platform`, `externalId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SocialGrant` (
    `id` VARCHAR(191) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `canWrite` BOOLEAN NOT NULL DEFAULT false,
    `canReviewVisitors` BOOLEAN NOT NULL DEFAULT false,
    `revokedAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `SocialGrant_userId_revokedAt_idx`(`userId`, `revokedAt`),
    UNIQUE INDEX `SocialGrant_assetId_userId_key`(`assetId`, `userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SocialAuthorization` (
    `id` VARCHAR(191) NOT NULL,
    `stateHash` CHAR(64) NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `platform` VARCHAR(16) NOT NULL,
    `permissions` JSON NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `consumedAt` DATETIME(3) NULL,
    `encryptedSelection` LONGTEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `SocialAuthorization_stateHash_key`(`stateHash`),
    INDEX `SocialAuthorization_actorId_expiresAt_idx`(`actorId`, `expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SocialVisitor` (
    `id` VARCHAR(191) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `key` CHAR(64) NOT NULL,
    `externalId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'UNMATCHED',
    `customerId` VARCHAR(191) NULL,
    `blocked` BOOLEAN NOT NULL DEFAULT false,
    `version` INTEGER NOT NULL DEFAULT 1,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `SocialVisitor_key_key`(`key`),
    INDEX `SocialVisitor_assetId_status_idx`(`assetId`, `status`),
    INDEX `SocialVisitor_customerId_idx`(`customerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SocialPost` (
    `id` VARCHAR(191) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `key` CHAR(64) NOT NULL,
    `externalId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(24) NOT NULL DEFAULT 'UNKNOWN',
    `title` VARCHAR(191) NOT NULL DEFAULT '',
    `text` TEXT NOT NULL,
    `url` TEXT NULL,
    `adCandidates` JSON NULL,
    `publishedAt` DATETIME(3) NULL,
    `verifiedAt` DATETIME(3) NULL,
    `deletedAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `SocialPost_key_key`(`key`),
    INDEX `SocialPost_assetId_publishedAt_idx`(`assetId`, `publishedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SocialThread` (
    `id` VARCHAR(191) NOT NULL,
    `key` CHAR(64) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `visitorId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `externalId` VARCHAR(191) NOT NULL,
    `category` VARCHAR(24) NOT NULL DEFAULT 'UNSORTED',
    `source` VARCHAR(32) NOT NULL DEFAULT 'UNKNOWN',
    `postId` VARCHAR(191) NULL,
    `parentId` VARCHAR(191) NULL,
    `rootId` VARCHAR(191) NULL,
    `adId` VARCHAR(191) NULL,
    `adName` VARCHAR(191) NULL,
    `inquiryId` VARCHAR(191) NULL,
    `reference` TEXT NULL,
    `hidden` BOOLEAN NOT NULL DEFAULT false,
    `invitationEligible` BOOLEAN NULL,
    `inviteCheckedAt` DATETIME(3) NULL,
    `inviteReason` VARCHAR(300) NULL,
    `invitedAt` DATETIME(3) NULL,
    `ignoredAt` DATETIME(3) NULL,
    `handledAt` DATETIME(3) NULL,
    `deletedAt` DATETIME(3) NULL,
    `pendingSince` DATETIME(3) NULL,
    `lastInboundAt` DATETIME(3) NULL,
    `lastAt` DATETIME(3) NOT NULL,
    `expiresAt` DATETIME(3) NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `purgePending` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `SocialThread_key_key`(`key`),
    INDEX `SocialThread_assetId_kind_pendingSince_idx`(`assetId`, `kind`, `pendingSince`),
    INDEX `SocialThread_assetId_kind_lastAt_idx`(`assetId`, `kind`, `lastAt`),
    INDEX `SocialThread_assetId_parentId_idx`(`assetId`, `parentId`),
    INDEX `SocialThread_assetId_externalId_idx`(`assetId`, `externalId`),
    INDEX `SocialThread_visitorId_lastAt_idx`(`visitorId`, `lastAt`),
    INDEX `SocialThread_postId_lastAt_idx`(`postId`, `lastAt`),
    INDEX `SocialThread_category_pendingSince_idx`(`category`, `pendingSince`),
    INDEX `SocialThread_adId_idx`(`adId`),
    INDEX `SocialThread_inquiryId_idx`(`inquiryId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SocialReadState` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `threadId` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL,
    `readAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `SocialReadState_userId_readAt_idx`(`userId`, `readAt`),
    UNIQUE INDEX `SocialReadState_threadId_userId_key`(`threadId`, `userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SocialMessage` (
    `seq` INTEGER NOT NULL AUTO_INCREMENT,
    `id` VARCHAR(191) NOT NULL,
    `key` CHAR(64) NOT NULL,
    `threadId` VARCHAR(191) NOT NULL,
    `externalId` VARCHAR(512) NOT NULL,
    `direction` VARCHAR(16) NOT NULL,
    `origin` VARCHAR(24) NOT NULL,
    `text` TEXT NOT NULL,
    `human` BOOLEAN NULL,
    `mediaKind` VARCHAR(48) NULL,
    `sealedMedia` LONGTEXT NULL,
    `reference` TEXT NULL,
    `replyTo` VARCHAR(512) NULL,
    `status` VARCHAR(24) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `countsReply` BOOLEAN NOT NULL DEFAULT false,
    `countsContact` BOOLEAN NOT NULL DEFAULT false,
    `answeredBy` VARCHAR(191) NULL,
    `sentAt` DATETIME(3) NOT NULL,
    `changedAt` DATETIME(3) NOT NULL,
    `deletedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `SocialMessage_id_key`(`id`),
    UNIQUE INDEX `SocialMessage_key_key`(`key`),
    INDEX `SocialMessage_threadId_sentAt_seq_idx`(`threadId`, `sentAt`, `seq`),
    INDEX `SocialMessage_threadId_answeredBy_sentAt_idx`(`threadId`, `answeredBy`, `sentAt`),
    INDEX `SocialMessage_direction_sentAt_idx`(`direction`, `sentAt`),
    PRIMARY KEY (`seq`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SocialEvent` (
    `id` VARCHAR(191) NOT NULL,
    `fingerprint` CHAR(64) NOT NULL,
    `assetId` VARCHAR(191) NULL,
    `authVersion` INTEGER NULL,
    `resourceKey` CHAR(64) NULL,
    `kind` VARCHAR(32) NOT NULL,
    `occurredAt` DATETIME(3) NULL,
    `encryptedPayload` LONGTEXT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `reason` VARCHAR(500) NOT NULL DEFAULT '',
    `retryAt` DATETIME(3) NULL,
    `processedAt` DATETIME(3) NULL,
    `receivedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `SocialEvent_fingerprint_key`(`fingerprint`),
    INDEX `SocialEvent_status_retryAt_idx`(`status`, `retryAt`),
    INDEX `SocialEvent_assetId_status_receivedAt_idx`(`assetId`, `status`, `receivedAt`),
    INDEX `SocialEvent_assetId_resourceKey_idx`(`assetId`, `resourceKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SocialAction` (
    `id` VARCHAR(191) NOT NULL,
    `requestKey` CHAR(64) NOT NULL,
    `lockKey` CHAR(64) NULL,
    `inputHash` CHAR(64) NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `threadId` VARCHAR(191) NOT NULL,
    `authVersion` INTEGER NOT NULL,
    `version` INTEGER NOT NULL,
    `coversThrough` INTEGER NULL,
    `kind` VARCHAR(24) NOT NULL,
    `text` TEXT NULL,
    `status` VARCHAR(20) NOT NULL,
    `reason` VARCHAR(500) NOT NULL DEFAULT '',
    `evidence` JSON NULL,
    `externalId` VARCHAR(512) NULL,
    `receiptKey` CHAR(64) NULL,
    `sentAt` DATETIME(3) NULL,
    `returnThreadId` VARCHAR(191) NULL,
    `returnMessageId` VARCHAR(191) NULL,
    `returnAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `SocialAction_requestKey_key`(`requestKey`),
    UNIQUE INDEX `SocialAction_lockKey_key`(`lockKey`),
    UNIQUE INDEX `SocialAction_receiptKey_key`(`receiptKey`),
    UNIQUE INDEX `SocialAction_returnMessageId_key`(`returnMessageId`),
    INDEX `SocialAction_threadId_kind_status_idx`(`threadId`, `kind`, `status`),
    INDEX `SocialAction_assetId_status_createdAt_idx`(`assetId`, `status`, `createdAt`),
    INDEX `SocialAction_kind_sentAt_idx`(`kind`, `sentAt`),
    INDEX `SocialAction_returnThreadId_idx`(`returnThreadId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SocialAudit` (
    `id` VARCHAR(191) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(32) NOT NULL,
    `threadId` VARCHAR(191) NULL,
    `visitorId` VARCHAR(191) NULL,
    `previousCustomerId` VARCHAR(191) NULL,
    `customerId` VARCHAR(191) NULL,
    `reason` VARCHAR(500) NOT NULL,
    `evidence` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `SocialAudit_assetId_createdAt_idx`(`assetId`, `createdAt`),
    INDEX `SocialAudit_visitorId_createdAt_idx`(`visitorId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `SocialGrant` ADD CONSTRAINT `SocialGrant_assetId_fkey` FOREIGN KEY (`assetId`) REFERENCES `SocialAsset`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SocialVisitor` ADD CONSTRAINT `SocialVisitor_assetId_fkey` FOREIGN KEY (`assetId`) REFERENCES `SocialAsset`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SocialVisitor` ADD CONSTRAINT `SocialVisitor_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `Customer`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SocialPost` ADD CONSTRAINT `SocialPost_assetId_fkey` FOREIGN KEY (`assetId`) REFERENCES `SocialAsset`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SocialThread` ADD CONSTRAINT `SocialThread_assetId_fkey` FOREIGN KEY (`assetId`) REFERENCES `SocialAsset`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SocialThread` ADD CONSTRAINT `SocialThread_visitorId_fkey` FOREIGN KEY (`visitorId`) REFERENCES `SocialVisitor`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SocialThread` ADD CONSTRAINT `SocialThread_postId_fkey` FOREIGN KEY (`postId`) REFERENCES `SocialPost`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SocialReadState` ADD CONSTRAINT `SocialReadState_threadId_fkey` FOREIGN KEY (`threadId`) REFERENCES `SocialThread`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SocialMessage` ADD CONSTRAINT `SocialMessage_threadId_fkey` FOREIGN KEY (`threadId`) REFERENCES `SocialThread`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SocialEvent` ADD CONSTRAINT `SocialEvent_assetId_fkey` FOREIGN KEY (`assetId`) REFERENCES `SocialAsset`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SocialAction` ADD CONSTRAINT `SocialAction_assetId_fkey` FOREIGN KEY (`assetId`) REFERENCES `SocialAsset`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SocialAction` ADD CONSTRAINT `SocialAction_threadId_fkey` FOREIGN KEY (`threadId`) REFERENCES `SocialThread`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

