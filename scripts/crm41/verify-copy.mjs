/**
 * Compares read-only snapshots of *offline* copies on a local MySQL/MariaDB instance.
 * Never connect it to the live service. Freeze both copies and the media tree first.
 * No sample data, connection parameters, filenames, raw row hashes or customer details are exported.
 */
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, lstat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [label, prior] = process.argv.slice(2);
const url = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
const offline = process.env.CRM_ISOLATED === '1' && process.env.CRM_BLOCK_EXTERNAL === '1';
assert(
  offline &&
    url.protocol === 'mysql:' &&
    url.hostname === '127.0.0.1' &&
    /^\/crm41_[a-z0-9]+_test$/.test(url.pathname) &&
    !url.search &&
    !url.hash,
  '仅限隔离本机 crm41_*_test 数据库，不接受 URL 覆盖或代理',
);
assert(
  label && [label, ...(prior ? [prior] : [])].every((k) => /^[a-z0-9_-]{1,48}$/.test(k)),
  '缺少或无效的快照标签',
);
const out = path.resolve('.cache/crm41-snapshots');
const target = (slug) => path.join(out, slug + '.json');
const previous = prior ? JSON.parse(await readFile(target(prior), 'utf8')) : undefined;
const digest = (s) => createHash('sha256').update(s).digest('hex');
const key = (s) => {
  assert(/^[A-Za-z0-9_]+$/.test(s), '库中出现非预期的标识符');
  return '`' + s + '`';
};
const media = async (root) => {
  if (!root) return null;
  const folder = path.resolve(root);
  assert(folder.startsWith(path.resolve('.cache') + path.sep), '只读 .cache 下的独立附件副本');
  let files = 0,
    bytes = 0;
  const combined = createHash('sha256');
  async function walk(p) {
    const st = await lstat(p);
    assert(!st.isSymbolicLink(), '附件副本不允许符号链接');
    if (st.isDirectory()) {
      for (const item of (await readdir(p)).sort()) await walk(path.join(p, item));
      return;
    }
    assert(st.isFile(), '未知附件类型');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(p)) hash.update(chunk);
    files++;
    bytes += st.size;
    combined.update(digest(path.relative(folder, p))).update(hash.digest('hex'));
  }
  await walk(folder);
  return { files, bytes, sha256: combined.digest('hex') };
};

const db = new PrismaClient();
try {
  const data = await db.$transaction(
    async (tx) => {
      // Identifiers come only from information_schema on the selected local database and are validated above.
      const select = (sql) => {
        assert(/^SELECT\s/.test(sql) && !sql.includes(';'));
        return tx.$queryRawUnsafe(sql);
      };
      const [{ name }] = await select('SELECT DATABASE() AS name');
      assert.equal(name, url.pathname.slice(1));
      const migrations = await select(
        'SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS applied, rolled_back_at IS NOT NULL AS reverted FROM _prisma_migrations ORDER BY migration_name',
      );
      assert(migrations.length, '缺少迁移凭据');
      for (const row of migrations) {
        assert(
          /^[a-z0-9_]+$/i.test(row.name) && Number(row.applied) === 1 && Number(row.reverted) === 0,
          '发现未完成或已回滚的迁移，需单独审阅',
        );
        assert.equal(
          row.checksum,
          digest(await readFile(path.join('prisma/migrations', row.name, 'migration.sql'))),
          '迁移文件不一致 ' + row.name,
        );
      }
      const columns = await select(
        "SELECT c.TABLE_NAME AS tbl, c.COLUMN_NAME AS col FROM information_schema.COLUMNS AS c JOIN information_schema.TABLES AS t ON t.TABLE_SCHEMA=c.TABLE_SCHEMA AND t.TABLE_NAME=c.TABLE_NAME WHERE c.TABLE_SCHEMA=DATABASE() AND t.TABLE_TYPE='BASE TABLE' AND c.TABLE_NAME <> '_prisma_migrations' ORDER BY c.TABLE_NAME,c.ORDINAL_POSITION",
      );
      const grouped = new Map();
      for (const { tbl, col } of columns) {
        if (!grouped.has(tbl)) grouped.set(tbl, []);
        grouped.get(tbl).push(col);
      }
      const tables = {};
      const hashTable = async (tbl, cols) => {
        const sha = createHash('sha256');
        let count = 0;
        // One fixed length digest per row. NULL is distinct from any value, including an empty string.
        const cells = cols.map((c) => 'COALESCE(SHA2(CAST(' + key(c) + " AS BINARY),256),REPEAT('-',64))");
        const base =
          'SELECT SHA2(CONCAT(' +
          cells.join(',') +
          '),256) AS fingerprint FROM ' +
          key(tbl) +
          ' ORDER BY fingerprint';
        for (;;) {
          const page = await select(base + ' LIMIT 4096 OFFSET ' + count);
          for (const { fingerprint } of page) {
            assert(/^[a-f0-9]{64}$/.test(fingerprint));
            sha.update(fingerprint);
          }
          count += page.length;
          if (page.length < 4096) break;
        }
        return { rows: count, sha256: sha.digest('hex') };
      };
      for (const [tbl, cols] of grouped) {
        const old = previous?.tables[tbl];
        const sameColumns = !old || JSON.stringify(old.cols) === JSON.stringify(cols);
        const now = await hashTable(tbl, cols);
        if (old) {
          // A new nullable column is allowed. Compare the full original projection and record all current fields too.
          assert(
            old.cols.every((c) => cols.includes(c)),
            tbl + ' 原列缺失',
          );
          const original = sameColumns ? now : await hashTable(tbl, old.cols);
          assert.deepEqual(original, { rows: old.rows, sha256: old.sha256 }, tbl + ' 表内容发生变化');
        }
        tables[tbl] = { cols, ...now };
      }
      const links = await select(
        'SELECT TABLE_NAME AS childTable, CONSTRAINT_NAME AS constraintName, COLUMN_NAME AS childCol, REFERENCED_TABLE_NAME AS parentTable, REFERENCED_COLUMN_NAME AS parentCol FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL AND REFERENCED_TABLE_SCHEMA=DATABASE() ORDER BY TABLE_NAME,CONSTRAINT_NAME,ORDINAL_POSITION',
      );
      const groups = new Map();
      for (const row of links) {
        const k = row.childTable + ':' + row.constraintName;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(row);
      }
      for (const [constraint, parts] of groups) {
        const first = parts[0];
        const join = parts.map((v) => 'a.' + key(v.childCol) + '=b.' + key(v.parentCol)).join(' AND ');
        const nonnull = parts.map((v) => 'a.' + key(v.childCol) + ' IS NOT NULL').join(' AND ');
        const [count] = await select(
          'SELECT COUNT(*) AS n FROM ' +
            key(first.childTable) +
            ' a LEFT JOIN ' +
            key(first.parentTable) +
            ' b ON ' +
            join +
            ' WHERE ' +
            nonnull +
            ' AND b.' +
            key(first.parentCol) +
            ' IS NULL',
        );
        assert.equal(Number(count.n), 0, '孤立记录 ' + constraint);
      }
      const totals = await select(
        'SELECT currency, CAST(COUNT(*) AS CHAR) AS n, CAST(SUM(amountRMB) AS CHAR) AS cny, CAST(SUM(sourceAmount) AS CHAR) AS original FROM `Order` GROUP BY currency ORDER BY currency',
      );
      return { tables, migrations: migrations.map((x) => x.name), foreignKeys: groups.size, totals };
    },
    { isolationLevel: 'RepeatableRead', timeout: 1200000 },
  );
  const files = await media(process.env.MEDIA_STORAGE_DIR);
  if (previous) {
    assert(
      Object.keys(previous.tables).every((name) => Object.hasOwn(data.tables, name)),
      '原表缺失',
    );
    assert(
      previous.migrations.every((name) => data.migrations.includes(name)),
      '迁移记录缺失',
    );
    assert.deepEqual(previous.totals, data.totals, '订单原币或折算金额不一致');
    assert.deepEqual(previous.files, files, '附件树与旧副本不一致');
  }
  const report = JSON.stringify({ version: 1, ...data, files }, null, 2) + '\n';
  await mkdir(out, { recursive: true, mode: 0o700 });
  await writeFile(target(label), report, { mode: 0o600, flag: 'wx' });
  console.log({
    label,
    compared: previous ? Object.keys(previous.tables).length : 0,
    tables: Object.keys(data.tables).length,
    rows: Object.values(data.tables).reduce((a, x) => a + x.rows, 0),
    migrations: data.migrations.length,
    foreignKeys: data.foreignKeys,
    attachments: files?.files ?? '未提供副本',
    reportSha256: digest(report),
  });
} finally {
  await db.$disconnect();
}
