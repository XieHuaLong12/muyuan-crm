-- Widen only. The application validates 3000 characters, well within TEXT with utf8mb4.
ALTER TABLE `FollowUp` MODIFY COLUMN `content` TEXT NOT NULL;
