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
function sourceLabel(source: string, platform: string | null, formName: string | null, formId: string | null) {
  if (source === 'CTWA') return '广告直达 WhatsApp';
  const channel = /^(facebook|fb)$/i.test(platform || '')
    ? 'Facebook'
    : /^(instagram|ig)$/i.test(platform || '')
      ? 'Instagram'
      : '';
  if (source === 'SOCIAL') return (channel || '社交') + ' 互动';
  if (source === 'MANUAL') return '手工登记';
  if (formName || formId) return [channel, formName || '表单 ' + formId].filter(Boolean).join(' · ');
  return channel || '入口待核实';
}
function waLabel(provider: string) {
  return (
    (
      {
        meta: 'Meta',
        cloud_api: 'Meta Cloud API',
        whatsapp: 'WhatsApp',
        gupshup: 'Gupshup',
        web: '网页版',
        whatsapp_web: '网页版',
        legacy: '历史导入',
      } as Record<string, string>
    )[provider.toLowerCase()] || '其他渠道'
  );
}
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ adId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { user, boot } = await adminWorkspacePage();
  const { adId } = await params;
  const raw = await searchParams;
  const search = {
    ...raw,
    from: raw.from ?? raw.startDate,
    to: raw.to ?? raw.endDate,
  };
  const validId = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,191}$/.test(value);
  const hasBadAccount = raw.accountId !== undefined && raw.accountId !== '' && !validId(raw.accountId);
  const hasBadDate =
    !!(search.from || search.to) &&
    (!adDate.safeParse(search.from).success || !adDate.safeParse(search.to).success || search.from! > search.to!);
  if (!validId(adId) || hasBadAccount || hasBadDate)
    return (
      <BOSShell boot={boot}>
        <EmptyState title="广告或日期范围无法识别" description="请从广告效果页重新选择账户、广告和日期。" />
      </BOSShell>
    );
  const page = Number(raw.page) || 1;
  const accountId = raw.accountId || undefined;
  const calendar = raw.calendar === 'account' && accountId ? 'account' : 'company';
  const range =
    adDate.safeParse(search.from).success && adDate.safeParse(search.to).success
      ? { from: search.from, to: search.to }
      : undefined;
  const [r, creative] = await Promise.all([
    adIdentityChain({ adId, accountId, calendar, ...range, page: Math.max(1, Math.min(10000, Math.floor(page))) }, user),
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
  if (calendar === 'account') base.set('calendar', calendar);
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
          <p>{r.timezone && `留资时间按 ${r.timezone} 展示。`}{r.definition}。每页 25 条留资，报价和订单各显示最近 50 条。</p>
        </Card>
        {!r.leads.length ? (
          <EmptyState title="暂无可访问的留资" description="请核对广告编号、留资时间和可查看的账户范围。" />
        ) : (
          r.leads.map((l) => (
            <Card key={l.id} className="mu-ad-touch">
              <h2>
                <Link href={`/customers/${l.customer!.id}`}>{l.customer!.name}</Link>{' '}
                <Badge>{stages[l.customer!.stage as keyof typeof stages] || l.customer!.stage}</Badge>{' '}
                <Badge tone={isQualified(l.customer!) ? 'green' : 'neutral'}>
                  {isQualified(l.customer!) ? '有效客户' : '未认定有效'}
                </Badge>{' '}
                <Badge>{buyerGroups[l.customer!.buyer]}</Badge>
              </h2>
              <p>
                {sourceLabel(l.source, l.platform, l.formName, l.formId)} ·{' '}
                {l.occurredAt
                  ? new Intl.DateTimeFormat('zh-CN', {
                      timeZone: r.timezone || boot.settings.timezone,
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }).format(l.occurredAt)
                  : '原始留资时间未知'}{' '}
                · {l.accountId ? '账户 ' + l.accountId : '账户待核实'}{' '}
                {l.ownerStatus === 'CORRECTED' && <Badge>已按同步证据纠正</Badge>}
                {l.ownerStatus === 'INFERRED' && <Badge>唯一广告归属</Badge>}
                {l.ownerStatus === 'CONFLICT' && <Badge tone="warning">归属冲突</Badge>}
                {' '}· 留资尾号 {l.id.slice(-6)}
              </p>
              <p>
                系列 {l.campaignName || l.campaignId || '未记录'} → 广告组 {l.adsetName || l.adsetId || '未记录'} →
                广告 {l.adName || l.adId || '—'} → 素材 {l.creativeName || l.creativeId || '未记录'}
              </p>
              <p>
                WhatsApp 消息 {l.customer!._count.whatsappMessages} 条 ·
                {l
                  .customer!.whatsappContacts.map(
                    (c) =>
                      `${waLabel(c.provider)} · ${c.status === 'MATCHED' ? '已关联' : '待核实'} · ${c._count.conversations} 个会话`,
                  )
                  .join(' · ') || '暂无绑定会话'}
              </p>
              <p>
                已发送正式报价　
                {l.customer!.quotations.length
                  ? l.customer!.quotations.map((q) => (
                      <Link key={q.id} href={'/products/quotes/' + encodeURIComponent(q.id)}>
                        {q.quoteNumber}　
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
                          : '财务数据未登记'}{' '}
                      </span>
                    ))
                  : '暂无'}
              </p>
              <div className="mu-ad-actions">
                <Link className="bos-button" href={`/customers/${l.customer!.id}`}>
                  查看完整档案
                </Link>
                {(l.source === 'SOCIAL' && !l.socialThreadId) || (l.source === 'CTWA' && !l.conversationId) ? (
                  <span className="mu-ad-missing">原会话待核实</span>
                ) : (
                  <Link
                    className="bos-button bos-button-primary"
                    href={
                      l.socialThreadId
                        ? '/messages?social=' + encodeURIComponent(l.socialThreadId)
                        : '/messages?' +
                          new URLSearchParams({
                            customer: l.customer!.id,
                            ...(l.conversationId ? { conversation: l.conversationId } : {}),
                          })
                    }
                  >
                    打开会话
                  </Link>
                )}
                <Link
                  className="bos-button"
                  href={'/products/quotes/new?customerId=' + encodeURIComponent(l.customer!.id)}
                >
                  准备报价
                </Link>
              </div>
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
