/**
 * 本地一次性同步 Meta 广告数据与表单目录（等价于 cron 入口）。
 *
 * 用法：
 *   pnpm meta:sync            # 广告 + 表单
 *   pnpm meta:sync ads        # 只同步广告
 *   pnpm meta:sync forms      # 只同步表单目录
 */
import { syncMeta } from '../services/meta-sync-service';

async function main() {
  const kind = process.argv[2] ?? 'all';
  if (kind !== 'all' && kind !== 'ads' && kind !== 'forms') {
    console.error('用法：pnpm meta:sync [all|ads|forms]');
    process.exit(1);
  }
  const result = await syncMeta(kind);
  console.log(JSON.stringify(result, null, 2));
  if (!result.success) process.exitCode = 1;
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
