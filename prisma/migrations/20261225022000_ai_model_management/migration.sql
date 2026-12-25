-- CreateTable
CREATE TABLE `AiConfig` (
    `scope` VARCHAR(32) NOT NULL DEFAULT 'system',
    `version` INTEGER NOT NULL DEFAULT 0,
    `managed` BOOLEAN NOT NULL DEFAULT false,
    `paused` BOOLEAN NOT NULL DEFAULT false,
    `routing` JSON NOT NULL,
    `updatedBy` VARCHAR(191) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`scope`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AiConfigAudit` (
    `id` VARCHAR(191) NOT NULL,
    `scope` VARCHAR(32) NOT NULL DEFAULT 'system',
    `actorId` VARCHAR(191) NOT NULL,
    `action` VARCHAR(32) NOT NULL,
    `version` INTEGER NOT NULL,
    `detail` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AiConfigAudit_scope_createdAt_id_idx`(`scope`, `createdAt`, `id`),
    INDEX `AiConfigAudit_actorId_createdAt_idx`(`actorId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AiBudgetPeriod` (
    `id` VARCHAR(191) NOT NULL,
    `scope` VARCHAR(32) NOT NULL DEFAULT 'system',
    `provider` VARCHAR(16) NOT NULL,
    `currency` VARCHAR(3) NOT NULL,
    `startAt` DATETIME(3) NOT NULL,
    `endAt` DATETIME(3) NOT NULL,
    `timezone` VARCHAR(64) NOT NULL,
    `monthlyDay` INTEGER NULL,
    `limitUnits` DECIMAL(14, 2) NOT NULL,
    `spentUnits` DECIMAL(14, 2) NOT NULL DEFAULT 0,
    `heldUnits` DECIMAL(14, 2) NOT NULL DEFAULT 0,
    `paused` BOOLEAN NOT NULL DEFAULT false,
    `threshold` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `AiBudgetPeriod_scope_provider_endAt_idx`(`scope`, `provider`, `endAt`),
    UNIQUE INDEX `AiBudgetPeriod_scope_provider_currency_startAt_key`(`scope`, `provider`, `currency`, `startAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AiUsageLog` (
    `id` VARCHAR(191) NOT NULL,
    `scope` VARCHAR(32) NOT NULL DEFAULT 'system',
    `operationId` VARCHAR(64) NOT NULL,
    `step` VARCHAR(80) NOT NULL,
    `inputDigest` VARCHAR(64) NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `scene` VARCHAR(40) NOT NULL,
    `configVersion` INTEGER NOT NULL,
    `provider` VARCHAR(16) NOT NULL,
    `model` VARCHAR(64) NOT NULL,
    `actualModel` VARCHAR(96) NULL,
    `effort` VARCHAR(16) NOT NULL,
    `routing` JSON NOT NULL,
    `rate` JSON NOT NULL,
    `usage` JSON NULL,
    `currency` VARCHAR(3) NOT NULL,
    `periodId` VARCHAR(191) NOT NULL,
    `reservedUnits` DECIMAL(14, 2) NOT NULL,
    `costUnits` DECIMAL(14, 2) NULL,
    `status` VARCHAR(20) NOT NULL,
    `settlement` VARCHAR(20) NOT NULL,
    `errorCode` VARCHAR(48) NULL,
    `durationMs` INTEGER NULL,
    `requestRef` VARCHAR(64) NULL,
    `testSignature` VARCHAR(64) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `endedAt` DATETIME(3) NULL,

    INDEX `AiUsageLog_scope_createdAt_id_idx`(`scope`, `createdAt`, `id`),
    INDEX `AiUsageLog_provider_periodId_idx`(`provider`, `periodId`),
    INDEX `AiUsageLog_scene_createdAt_idx`(`scene`, `createdAt`),
    INDEX `AiUsageLog_settlement_createdAt_idx`(`settlement`, `createdAt`),
    INDEX `AiUsageLog_actorId_provider_scene_createdAt_idx`(`actorId`, `provider`, `scene`, `createdAt`),
    UNIQUE INDEX `AiUsageLog_scope_operationId_step_key`(`scope`, `operationId`, `step`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
