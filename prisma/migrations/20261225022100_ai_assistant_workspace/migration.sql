-- CreateTable
CREATE TABLE `AssistantThread` (
    `id` VARCHAR(191) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `title` VARCHAR(120) NOT NULL,
    `archivedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastActiveAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AssistantThread_ownerId_archivedAt_lastActiveAt_idx`(`ownerId`, `archivedAt`, `lastActiveAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AssistantTurn` (
    `id` VARCHAR(191) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `threadId` VARCHAR(191) NOT NULL,
    `clientTurnId` VARCHAR(80) NOT NULL,
    `fingerprint` CHAR(64) NOT NULL,
    `operationId` VARCHAR(80) NOT NULL,
    `question` TEXT NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `progress` VARCHAR(100) NOT NULL,
    `cards` JSON NOT NULL,
    `refs` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AssistantTurn_operationId_key`(`operationId`),
    INDEX `AssistantTurn_threadId_createdAt_id_idx`(`threadId`, `createdAt`, `id`),
    INDEX `AssistantTurn_ownerId_status_updatedAt_idx`(`ownerId`, `status`, `updatedAt`),
    UNIQUE INDEX `AssistantTurn_ownerId_threadId_clientTurnId_key`(`ownerId`, `threadId`, `clientTurnId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AssistantSnapshot` (
    `id` VARCHAR(191) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `threadId` VARCHAR(191) NOT NULL,
    `query` JSON NOT NULL,
    `ids` JSON NOT NULL,
    `rows` JSON NOT NULL,
    `timezone` VARCHAR(80) NOT NULL,
    `asOf` DATETIME(3) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,

    INDEX `AssistantSnapshot_ownerId_threadId_asOf_idx`(`ownerId`, `threadId`, `asOf`),
    INDEX `AssistantSnapshot_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AssistantAction` (
    `id` VARCHAR(191) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `role` VARCHAR(20) NOT NULL,
    `threadId` VARCHAR(191) NOT NULL,
    `turnId` VARCHAR(191) NULL,
    `sourceId` VARCHAR(191) NULL,
    `inverseOf` VARCHAR(191) NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `status` VARCHAR(20) NOT NULL DEFAULT 'PREVIEW',
    `expiresAt` DATETIME(3) NOT NULL,
    `input` JSON NOT NULL,
    `idempotencyKey` VARCHAR(80) NULL,
    `confirmation` VARCHAR(64) NULL,
    `writeEpoch` VARCHAR(64) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `AssistantAction_ownerId_createdAt_idx`(`ownerId`, `createdAt`),
    INDEX `AssistantAction_ownerId_threadId_status_idx`(`ownerId`, `threadId`, `status`),
    INDEX `AssistantAction_status_expiresAt_idx`(`status`, `expiresAt`),
    INDEX `AssistantAction_inverseOf_idx`(`inverseOf`),
    UNIQUE INDEX `AssistantAction_ownerId_idempotencyKey_key`(`ownerId`, `idempotencyKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AssistantActionItem` (
    `id` VARCHAR(191) NOT NULL,
    `actionId` VARCHAR(191) NOT NULL,
    `position` INTEGER NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `tool` VARCHAR(40) NOT NULL,
    `customerId` VARCHAR(191) NULL,
    `taskId` VARCHAR(191) NULL,
    `artifactId` VARCHAR(191) NULL,
    `nodeId` VARCHAR(191) NULL,
    `nodeKey` VARCHAR(64) NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'READY',
    `plan` JSON NOT NULL,
    `resultId` VARCHAR(191) NULL,
    `resultVersion` DATETIME(3) NULL,
    `reversedBy` VARCHAR(191) NULL,
    `syncPending` BOOLEAN NOT NULL DEFAULT false,
    `failure` VARCHAR(190) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AssistantActionItem_nodeKey_key`(`nodeKey`),
    INDEX `AssistantActionItem_ownerId_artifactId_nodeId_idx`(`ownerId`, `artifactId`, `nodeId`),
    INDEX `AssistantActionItem_ownerId_syncPending_idx`(`ownerId`, `syncPending`),
    INDEX `AssistantActionItem_customerId_idx`(`customerId`),
    INDEX `AssistantActionItem_taskId_idx`(`taskId`),
    UNIQUE INDEX `AssistantActionItem_actionId_position_key`(`actionId`, `position`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AssistantTagProof` (
    `itemId` VARCHAR(191) NOT NULL,
    `customerId` VARCHAR(191) NOT NULL,
    `tagId` VARCHAR(191) NOT NULL,

    UNIQUE INDEX `AssistantTagProof_customerId_tagId_key`(`customerId`, `tagId`),
    PRIMARY KEY (`itemId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PersonalWorkLog` (
    `id` VARCHAR(191) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `customerId` VARCHAR(191) NULL,
    `threadId` VARCHAR(191) NOT NULL,
    `sourceActionItemId` VARCHAR(191) NOT NULL,
    `category` VARCHAR(40) NOT NULL,
    `content` TEXT NOT NULL,
    `occurredAt` DATETIME(3) NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `archivedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `PersonalWorkLog_sourceActionItemId_key`(`sourceActionItemId`),
    INDEX `PersonalWorkLog_ownerId_archivedAt_occurredAt_idx`(`ownerId`, `archivedAt`, `occurredAt`),
    INDEX `PersonalWorkLog_customerId_idx`(`customerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AssistantArtifact` (
    `id` VARCHAR(191) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `threadId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `title` VARCHAR(191) NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `pinned` BOOLEAN NOT NULL DEFAULT false,
    `archivedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `AssistantArtifact_ownerId_archivedAt_updatedAt_idx`(`ownerId`, `archivedAt`, `updatedAt`),
    INDEX `AssistantArtifact_ownerId_threadId_updatedAt_idx`(`ownerId`, `threadId`, `updatedAt`),
    INDEX `AssistantArtifact_ownerId_pinned_updatedAt_idx`(`ownerId`, `pinned`, `updatedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AssistantRevision` (
    `artifactId` VARCHAR(191) NOT NULL,
    `revision` INTEGER NOT NULL,
    `createdBy` VARCHAR(191) NOT NULL,
    `title` VARCHAR(191) NOT NULL,
    `schemaVersion` INTEGER NOT NULL DEFAULT 1,
    `sourceId` VARCHAR(191) NULL,
    `content` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AssistantRevision_sourceId_idx`(`sourceId`),
    PRIMARY KEY (`artifactId`, `revision`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AssistantExport` (
    `id` VARCHAR(191) NOT NULL,
    `artifactId` VARCHAR(191) NOT NULL,
    `revision` INTEGER NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `format` VARCHAR(8) NOT NULL,
    `nodeId` VARCHAR(191) NULL,
    `status` VARCHAR(16) NOT NULL,
    `file` LONGBLOB NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expiresAt` DATETIME(3) NOT NULL,

    INDEX `AssistantExport_ownerId_createdAt_idx`(`ownerId`, `createdAt`),
    INDEX `AssistantExport_expiresAt_status_idx`(`expiresAt`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `AssistantTurn` ADD CONSTRAINT `AssistantTurn_threadId_fkey` FOREIGN KEY (`threadId`) REFERENCES `AssistantThread`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AssistantSnapshot` ADD CONSTRAINT `AssistantSnapshot_threadId_fkey` FOREIGN KEY (`threadId`) REFERENCES `AssistantThread`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AssistantActionItem` ADD CONSTRAINT `AssistantActionItem_actionId_fkey` FOREIGN KEY (`actionId`) REFERENCES `AssistantAction`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AssistantTagProof` ADD CONSTRAINT `AssistantTagProof_customerId_tagId_fkey` FOREIGN KEY (`customerId`, `tagId`) REFERENCES `CustomerTagLink`(`customerId`, `tagId`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AssistantRevision` ADD CONSTRAINT `AssistantRevision_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `AssistantArtifact`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AssistantExport` ADD CONSTRAINT `AssistantExport_artifactId_revision_fkey` FOREIGN KEY (`artifactId`, `revision`) REFERENCES `AssistantRevision`(`artifactId`, `revision`) ON DELETE RESTRICT ON UPDATE CASCADE;
