import { ledgerReturn } from '@/lib/expense';
import { AdCreative } from '@/components/bos/AdCreative';
import { creativeOverview } from '@/services/ad-creative-service';
import { isQualified } from '@/lib/metrics';
import { buyerGroups } from '@/lib/analytics-buyer';
import { stages } from '@/lib/constants';
import { adDate } from '@/lib/ad-dates';
import Link from 'next/link';
import { BOSShell } from '@/components/bos/BOSShell';
import { Header, Card, EmptyState, Badge } from '@/components/ui/bos';
import { adminWorkspacePage } from '@/services/workspace-page';
import { adIdentityChain } from '@/services/identity-chain-service';
export const dynamic = 'force-dynamic';
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ adId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { user, boot } = await adminWorkspacePage();
  const { adId } = await params;
  const search = await searchParams;
  if (!/^[a-zA-Z0-9_.-]{1,191}$/.test(adId))
    return (
      <BOSShell boot={boot}>
        <EmptyState title="广告编号无法识别" description="请从广告效果页重新选择广告。" />
      </BOSShell>
    );
  const page = Number(search.page) || 1;
  const accountId = search.accountId && /^[a-zA-Z0-9_.-]{1,191}$/.test(search.accountId) ? search.accountId : undefined;
  const range =
    adDate.safeParse(search.from).success && adDate.safeParse(search.to).success
      ? { from: search.from, to: search.to }
      : undefined;
  const [r, creative] = await Promise.all([
    adIdentityChain({ adId, accountId, ...range, page: Math.max(1, Math.min(10000, Math.floor(page))) }, user),
    creativeOverview({ adId, accountId }, user),
  ]);
  const ledger = ledgerReturn(search);
  const base = new URLSearchParams({
    ...(accountId ? { accountId } : {}),
    ...(range ? { from: range.from!, to: range.to! } : {}),
  });
  const report = new URLSearchParams(base);
  report.set('adId', adId);
  if (range) report.set('preset', 'custom');
  for (const [key, value] of Object.entries(ledger.params)) base.set(key, value);
  return (
    <BOSShell boot={boot}>
      <div className="identity-analytics">
        <Header
          eyebrow="广告效果"
          title={r.leads[0]?.adName || adId}
          description={`${r.total} 条可追溯留资 · ${adId}`}
          actions={
            <>
              {ledger.href && (
                <Link className="bos-button" href={ledger.href}>
                  返回记账
                </Link>
              )}
              <Link className="bos-button" href={'/analytics/ads?' + report}>
                查看广告指标
              </Link>
            </>
          }
        />
        <AdCreative data={creative} zone={boot.settings.timezone} />
        <Card>
          <p>{r.definition}。每页 25 条留资，报价和订单各显示最近 50 条。</p>
        </Card>
        {!r.leads.length ? (
          <EmptyState title="暂无可访问的留资" description="检查广告 ID 或客户权限；不生成模拟客户。" />
        ) : (
          r.leads.map((l) => (
            <Card key={l.id}>
              <h2>
                <Link href={`/customers/${l.customer!.id}`}>{l.customer!.name}</Link>{' '}
                <Badge>{stages[l.customer!.stage as keyof typeof stages] || l.customer!.stage}</Badge>{' '}
                <Badge>{isQualified(l.customer!) ? '有效客户' : '未认定有效'}</Badge>{' '}
                <Badge>{buyerGroups[l.customer!.buyer]}</Badge>
              </h2>
              <p>
                {l.leadKey} ·{' '}
                {l.occurredAt
                  ? new Intl.DateTimeFormat('zh-CN', {
                      timeZone: boot.settings.timezone,
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }).format(l.occurredAt)
                  : '原始留资时间未知'}{' '}
                · {l.formName || l.formId || '未关联表单'}
              </p>
              <p>
                Campaign {l.campaignName || l.campaignId || '—'} → Ad Set {l.adsetName || l.adsetId || '—'} → Ad{' '}
                {l.adName || l.adId || '—'} → Creative {l.creativeName || l.creativeId || '—'}
              </p>
              <p>
                消息 {l.customer!._count.whatsappMessages} 条；
                {l
                  .customer!.whatsappContacts.map((c) => `${c.provider} / ${c.status} / ${c._count.conversations} 个会话`)
                  .join(' · ') || '暂无绑定会话'}
              </p>
              <p>
                已发送正式报价　
                {l.customer!.quotations.length
                  ? l.customer!.quotations.map((q) => (
                      <Link key={q.id} href={'/products/quotes/' + encodeURIComponent(q.id)}>
                        {q.quoteNumber} ({q.status})　
                      </Link>
                    ))
                  : '暂无'}
              </p>
              <p>
                本广告固定归因订单　
                {l.customer!.orders.length
                  ? l.customer!.orders.map((o) => (
                      <span key={o.id}>
                        <Link href={`/orders/detail/${o.id}`}>{o.orderNo}</Link>{' '}
                        {o.deal
                          ? `${o.deal.currency} 销售额 ${o.deal.dealAmount} / 毛利 ${o.deal.grossProfit}`
                          : '财务数据未登记'}
                        ；
                      </span>
                    ))
                  : '暂无'}
              </p>
              <Link className="bos-text-link" href={`/customers/${l.customer!.id}`}>
                查看完整档案
              </Link>
              　
              <Link className="bos-text-link" href={'/messages?customer=' + encodeURIComponent(l.customer!.id)}>
                打开会话
              </Link>
              　
              <Link className="bos-text-link" href={'/products/quotes/new?customerId=' + encodeURIComponent(l.customer!.id)}>
                准备报价
              </Link>
            </Card>
          ))
        )}
        <nav className="bos-actions" aria-label="广告留资分页">
          {r.query.page > 1 && <Link href={`?${base}&page=${r.query.page - 1}`}>上一页</Link>}
          <span>第 {r.query.page} 页</span>
          {r.query.page * 25 < r.total && <Link href={`?${base}&page=${r.query.page + 1}`}>下一页</Link>}
        </nav>
      </div>
    </BOSShell>
  );
}
