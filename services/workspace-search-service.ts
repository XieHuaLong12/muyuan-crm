import { z } from 'zod';
import { db } from '@/lib/db';
import { scope, type Actor } from '@/lib/auth';

export type WorkspaceHit = { kind: '客户' | '公司' | '广告' | '常用回复'; label: string; hint: string; href: string };
const mask = (v: string | null) => (v ? '•••• ' + v.replace(/\D/g, '').slice(-4) : '');
const safe = (label: string) => label.replace(/\+?\d[\d ()-]{5,}\d/g, mask);

export async function searchWorkspace(user: Actor, input: unknown): Promise<WorkspaceHit[]> {
  const { q } = z
    .object({ q: z.string().trim().min(1).max(80) })
    .strict()
    .parse(input);
  const text = { contains: q },
    digits = q.replace(/\D/g, '');
  const phone = digits.length >= 3 ? { contains: digits } : undefined;
  const [customers, replies, ads] = await Promise.all([
    db.customer.findMany({
      where: {
        ...scope(user),
        OR: [
          { name: text },
          { remarkName: text },
          { companyName: text },
          { company: { name: text } },
          ...(phone
            ? [
                { phone },
                { whatsapp: phone },
                { phoneE164: phone },
                { whatsappNormalized: phone },
                { crmChannels: { some: { valid: true, kind: { in: ['WhatsApp', '手机', '固定电话'] }, normalized: phone } } },
              ]
            : []),
        ],
      },
      select: {
        id: true,
        name: true,
        remarkName: true,
        companyName: true,
        country: true,
        company: { select: { name: true } },
        phone: true,
        whatsapp: true,
        phoneE164: true,
      },
      take: 10,
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    }),
    db.quickReply.findMany({
      where: {
        deletedAt: null,
        AND: [{ OR: [{ ownerId: null }, { ownerId: user.id }] }, { OR: [{ title: text }, { zh: text }] }],
      },
      select: { id: true, title: true, ownerId: true },
      take: 6,
      orderBy: { updatedAt: 'desc' },
    }),
    user.role === 'ADMIN'
      ? db.adDimension.findMany({
          where: { OR: [{ adId: text }, { adName: text }, { adsetName: text }, { campaignName: text }] },
          take: 6,
          select: { adId: true, adName: true, campaignName: true, accountId: true },
          orderBy: { syncedAt: 'desc' },
        })
      : [],
  ]);
  const hits: WorkspaceHit[] = [];
  for (const c of customers) {
    const company = c.company?.name || c.companyName;
    const match = company.toLowerCase().includes(q.toLowerCase());
    const name = c.remarkName || c.name;
    hits.push({
      kind: match ? '公司' : '客户',
      label: safe(match ? company : name),
      hint: [safe(match ? name : company), c.country, mask(c.whatsapp || c.phoneE164 || c.phone)].filter(Boolean).join(' · '),
      href: '/customers/' + encodeURIComponent(c.id),
    });
  }
  for (const a of ads)
    hits.push({
      kind: '广告',
      label: a.adName || a.adId,
      hint: a.campaignName,
      href: '/analytics/ads/' + encodeURIComponent(a.adId) + '?accountId=' + encodeURIComponent(a.accountId),
    });
  for (const r of replies)
    hits.push({
      kind: '常用回复',
      label: r.title,
      hint: r.ownerId ? '我的回复' : '公司共享',
      href: '/messages/replies?reply=' + encodeURIComponent(r.id),
    });
  return hits;
}
