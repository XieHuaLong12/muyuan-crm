import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { db } from '../lib/db';
import { lockCustomer } from '../services/contact-identity-service';

type Result = 'existing' | 'unmapped' | 'unconfirmed' | 'pending' | 'answered';
type Entry = { id: string; result: Result; answer?: string };

// Publish a fully written page once. A crash before publication replays at most
// one page, and the database's unique messageId prevents double counting.
function publish(file: string, data: unknown) {
  const temp = file + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  try {
    linkSync(temp, file);
  } finally {
    unlinkSync(temp);
  }
}

function positive(raw: string, max: number) {
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0 || n > max) throw Error('Invalid batch limit');
  return n;
}

async function execute() {
  const { values } = parseArgs({
    options: {
      until: { type: 'string' },
      apply: { type: 'boolean', default: false },
      'report-dir': { type: 'string' },
      'batch-size': { type: 'string', default: '200' },
      'max-batches': { type: 'string' },
    },
  });
  const until = new Date(values.until || '');
  if (!Number.isFinite(+until) || +until > Date.now() || !/(Z|[+-]\d\d:\d\d)$/.test(values.until || ''))
    throw Error('Specify a past --until=ISO timestamp including timezone');
  const apply = values.apply;
  const target = new URL(process.env.DATABASE_URL!);
  if (
    apply &&
    !(
      target.protocol === 'mysql:' &&
      ['127.0.0.1', 'localhost'].includes(target.hostname) &&
      /^\/[\w-]+_test$/.test(target.pathname)
    )
  )
    throw Error('Only isolated local *_test schemas may be written by the rehearsal script');
  const size = positive(values['batch-size'], 200);
  const limit = positive(values['max-batches'] ?? String(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  const report = values['report-dir'] && resolve(values['report-dir']);
  if ((apply || values['max-batches']) && !report) throw Error('Provide --report-dir for writes or limited runs');
  let after = '',
    page = 0;
  if (report) {
    if (!existsSync(report)) mkdirSync(report, { mode: 0o700 });
    const stat = lstatSync(report);
    if (!stat.isDirectory() || stat.mode & 0o077) throw Error('Use a private directory with mode 0700');
    const manifest = join(report, 'run.json');
    const run = { version: 1, database: target.host + target.pathname, until: until.toISOString(), apply, size };
    if (!existsSync(manifest)) {
      if (readdirSync(report).length) throw Error('New report directory must be empty');
      publish(manifest, run);
    }
    if (JSON.stringify(JSON.parse(readFileSync(manifest, 'utf8'))) !== JSON.stringify(run))
      throw Error(
        'Checkpoint mismatch. Use the same database, mode, cutoff and batch size or a fresh report directory',
      );
    const pages = readdirSync(report)
      .filter((s) => /^batch-\d+\.json$/.test(s))
      .sort();
    for (const file of pages) {
      const checkpoint = JSON.parse(readFileSync(join(report, file), 'utf8'));
      if (
        checkpoint.page !== ++page ||
        checkpoint.from !== after ||
        typeof checkpoint.after !== 'string' ||
        !checkpoint.after ||
        checkpoint.after !== checkpoint.entries?.at(-1)?.id
      )
        throw Error('Broken checkpoint chain');
      after = checkpoint.after;
    }
  }
  const resumedAt = page;
  let checked = 0,
    unknown = 0,
    linked = 0,
    created = 0,
    complete = false;
  while (page - resumedAt < limit) {
    const rows = await db.whatsAppMessage.findMany({
      where: { id: { gt: after }, direction: 'INBOUND', createdAt: { lt: until } },
      select: { id: true, customerId: true, conversationId: true, sentAt: true },
      orderBy: { id: 'asc' },
      take: size,
    });
    if (!rows.length) {
      complete = true;
      break;
    }
    const from = after;
    const entries: Entry[] = [];
    for (const m of rows) {
      const { customerId, conversationId, id } = m;
      const entry: Entry = !conversationId
        ? { id, result: 'unmapped' }
        : await db.$transaction(async (tx): Promise<Entry> => {
            if (apply) await lockCustomer(tx, customerId);
            if (await tx.crmInbound.findUnique({ where: { messageId: id }, select: { messageId: true } }))
              return { id, result: 'existing' };
            const thread = await tx.whatsAppConversation.findFirst({
              where: { id: conversationId, contact: { customerId, status: { in: ['MATCHED', 'MANUAL'] } } },
              select: { id: true },
            });
            if (!thread) return { id, result: 'unconfirmed' };
            const sent = await tx.whatsAppMessage.findFirst({
              where: {
                customerId,
                conversationId,
                direction: 'OUTBOUND',
                sentAt: { gt: m.sentAt },
                status: { in: ['SENT', 'DELIVERED', 'READ'] },
                OR: [{ countsReply: true }, { countsReply: null, sentById: { not: null }, requestId: { not: null } }],
              },
              orderBy: [{ sentAt: 'asc' }, { id: 'asc' }],
              select: { id: true },
            });
            if (apply)
              await tx.crmInbound.create({
                data: { customerId, conversationId, messageId: id, receivedAt: m.sentAt, answeredBy: sent?.id },
              });
            return sent ? { id, result: 'answered', answer: sent.id } : { id, result: 'pending' };
          });
      after = id;
      entries.push(entry);
      checked++;
      if (entry.result === 'answered') linked++;
      if (entry.result === 'answered' || entry.result === 'pending') created++;
      if (entry.result === 'unmapped' || entry.result === 'unconfirmed') unknown++;
    }
    page++;
    if (report)
      publish(join(report, 'batch-' + String(page).padStart(10, '0') + '.json'), {
        page,
        from,
        after,
        finishedAt: new Date().toISOString(),
        entries,
        conflicts: entries.filter(({ result }) => result === 'unmapped' || result === 'unconfirmed'),
      });
  }
  console.log({
    apply,
    resumedAt,
    page,
    complete,
    checked,
    unresolvedMapping: unknown,
    alreadyAnswered: linked,
    delta: created,
  });
}
execute().finally(() => db.$disconnect());
