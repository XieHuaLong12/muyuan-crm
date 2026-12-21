# Meta 广告购买指标与同步覆盖记录

迁移 `20261221090000_meta_purchase_and_coverage` 只追加结构，不改写历史数据。

- `AdDailyMetric` 新增 `metaPurchases`、`metaPurchaseValue`、`metaPurchaseRoas` 和 `metaAttribution`。四列均可为空，保留 Meta 报告的精度。旧记录的空值表示未知，不能当作零或替代 CRM 成交额。
- `MetaAdCoverage` 按广告账户、日期和统计粒度唯一记录同步结果。迁移不补造覆盖记录。旧日期的覆盖情况需在重新同步后确认。

## 升级

1. 备份数据库，先在副本上运行 `pnpm exec prisma migrate deploy`、`pnpm exec prisma generate` 和 `pnpm exec prisma migrate status`。确认没有待执行或失败的迁移。
2. 核对旧广告记录的花费和行数不变，新增字段均为 `NULL`。同一账户、日期和粒度重复同步后，覆盖表应只有一条对应记录。
3. 生产沿用 `pnpm build` 和 `pnpm start` 的自动迁移流程。部署后按需重新同步待核对的日期范围。

## 回滚

迁移成功后如需回退应用，暂停广告同步，恢复上一版应用及其 Prisma Client，保留新增列、表和迁移记录。恢复新版后重新同步回退期间的数据。

若迁移中断，先停止部署并对照备份核查实际表结构和 `_prisma_migrations`。MySQL 可能已提交部分 DDL。确认修复方案前不要重跑、重置数据库或改写历史迁移。
