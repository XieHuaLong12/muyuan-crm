import { z } from 'zod';
import { HttpError } from '@/lib/auth';
import { templatesConfigured } from './whatsapp-template-service';

const row = z.object({
  id: z.string().trim().min(1).max(100),
  elementName: z.string().trim().max(200).catch(''),
  languageCode: z.string().trim().max(20).catch(''),
  templateType: z.string().max(40).catch(''),
  status: z.string().max(40).catch(''),
});
type Entry = { id: string; name: string; language: string; type: 'TEXT' | 'IMAGE' | 'UNKNOWN'; status: string };

// Read-only directory, including pending templates. Never populate the approved-for-sending cache.
export async function analysisCatalog(): Promise<Entry[]> {
  if (!templatesConfigured()) throw new HttpError(409, '请先配置 Gupshup 业务号');
  const endpoint = 'https://api.gupshup.io/wa/app/' + encodeURIComponent(process.env.GUPSHUP_APP_ID!.trim()) + '/template';
  const headers = { apikey: process.env.GUPSHUP_API_KEY!.trim() };
  const signal = AbortSignal.timeout(15000);
  const items = new Map<string, Entry>();
  const seen = new Set<string>();
  try {
    for (let page = 0; ; page++) {
      const url = page ? endpoint + '?pageNo=' + page + '&pageSize=100' : endpoint;
      const res = await fetch(url, { headers, cache: 'no-store', redirect: 'error', signal });
      const body = await res.json() as { status?: string; templates?: unknown[] };
      if (!res.ok || body.status !== 'success' || !Array.isArray(body.templates)) throw new Error('INVALID_CATALOG');
      const before = seen.size;
      for (const value of body.templates) {
        const result = row.safeParse(value);
        if (!result.success) throw new Error('INVALID_TEMPLATE_ID');
        const entry = result.data;
        const key = JSON.stringify([entry.id, entry.languageCode.toLowerCase().replace(/-/g, '_')]);
        seen.add(key);
        const type = entry.templateType.toUpperCase() || 'UNKNOWN';
        if (type !== 'IMAGE' && type !== 'TEXT' && type !== 'UNKNOWN') continue;
        if (!entry.languageCode) throw new Error('MISSING_TEMPLATE_LANGUAGE');
        items.set(key, { id: entry.id, name: entry.elementName || entry.id, language: entry.languageCode,
          type, status: entry.status.toUpperCase() || 'UNKNOWN' });
      }
      if (body.templates.length < 100) break;
      if (before === seen.size) throw new Error('REPEATED_CATALOG_PAGE');
    }
  } catch {
    throw new HttpError(502, '本次未能读取 Gupshup 模板，已保留上次同步结果。');
  }
  return [...items.values()];
}
