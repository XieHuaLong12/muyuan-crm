'use client';
import { useState } from 'react';
import { Button, Card, EmptyState, Header, Input, Table } from '@/components/ui/bos';
import { dateTimeText } from '@/lib/client';
import { socialGroups, socialMetricNames as names, type SocialMetric, type SocialFilters } from '@/lib/social-conversion';
import type { SocialReport } from '@/services/social-analytics-service';
import {
  Heat,
  MetricPerson,
  Pagination,
  PeriodLinks,
  ReportLink,
  minutes,
  percent,
  rateText,
  reportLink,
  slotName,
} from './common';

const path = '/analytics/social';
const channels: Record<string, string> = { FACEBOOK: 'Facebook', INSTAGRAM: 'Instagram' };
const heatTypes = ['comments', 'incoming', 'proactive', 'replies', 'speed', 'public'] as const;
const overview: SocialMetric[] = ['comments', 'dm', 'customers', 'invites', 'returned', 'qualified', 'orders'];
const content: SocialMetric[] = [
  'comments',
  'visitors',
  'dm',
  'invites',
  'returned',
  'inquiries',
  'customers',
  'wholesale',
  'quoted',
  'orders',
];
const clear = { slot: '', dimension: '' };
const traffic = { paid: '有广告证据', natural: '自然内容', unknown: '待归因' };
function Filters({ data }: { data: SocialReport }) {
  const q = data.query,
    o = data.options;
  const filter = (key: keyof SocialFilters, label: string, values: Record<string, string>) => (
    <label>
      {label}
      <select name={key} defaultValue={q[key]}>
        <option value="">全部</option>
        {Object.entries(values).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <form className="mr-form" key={JSON.stringify(q)} method="get" action={path}>
      <input type="hidden" name="range" value="custom" />
      {(['group', 'heat', 'clock', 'metric'] as const).map((k) => (
        <input type="hidden" name={k} value={q[k]} key={k} />
      ))}
      <label>
        开始日期
        <Input name="from" type="date" defaultValue={q.from} required />
      </label>
      <label>
        结束日期
        <Input name="to" type="date" defaultValue={q.to} required />
      </label>
      {filter('platform', '平台', channels)}
      {filter('asset', '账号', Object.fromEntries(o.assets.map((a) => [a.id, channels[a.platform] + ' · ' + a.name])))}
      {filter('traffic', '流量', traffic)}
      <details open={!!(q.brand || q.country || q.adId || q.post || q.product)}>
        <summary>更多筛选</summary>
        <div>
          {filter('brand', '业务线', Object.fromEntries(o.assets.map((a) => [a.brand, a.brand])))}
          {filter('country', '客户国家', Object.fromEntries(o.countries.map((c) => [c, c])))}
          <label>
            客户品类
            <Input name="product" defaultValue={q.product} list="mr-social-products" placeholder="输入或选择品类" />
          </label>
          <datalist id="mr-social-products">
            {['压缩沙发', '卷包床垫', '智能床垫'].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </datalist>
          {filter('adId', '已核实广告', Object.fromEntries(o.ads))}
          {filter('post', '帖子', Object.fromEntries(o.posts))}
        </div>
      </details>
      <Button type="submit">筛选</Button>
      <ReportLink href={path}>清除筛选</ReportLink>
    </form>
  );
}

export function SocialAnalytics({ data }: { data: SocialReport }) {
  const q = data.query,
    s = data.summary,
    t = s.totals;
  const [customer, open] = useState('');
  const link = (patch: Record<string, unknown>, anchor = '') => reportLink(path, q, patch, anchor);
  const details = (metric: SocialMetric, dimension = '', slot = '') => link({ metric, dimension, slot }, 'mr-social-list');
  const count = (metric: SocialMetric, value: number, dimension = '') =>
    value ? (
      <ReportLink href={details(metric, dimension)} title={'查看' + names[metric]} anchor>
        {value}
      </ReportLink>
    ) : (
      <span className="mr-dim">{data.complete ? '0' : '—'}</span>
    );
  const cells = data.cells
    .filter((c) => c.key >= 0)
    .map((c) => ({
      key: c.key,
      label: String(c.count),
      value: c.count,
      colored: c.count >= 3,
      hint:
        slotName(c.key) +
        ' · ' +
        c.count +
        ' 次 · ' +
        c.customers +
        ' 位客户' +
        (c.median !== null ? ' · 中位 ' + minutes(c.median) : ''),
      href: details(q.heat, q.dimension, String(c.key)),
      active: q.slot === String(c.key),
    }));
  const unknown = data.cells.find((c) => c.key === -1);
  const times = (metric: SocialMetric, v: typeof s.publicTime) => (
    <div>
      <small>
        {names[metric]} · {count(metric, v.count)}
      </small>
      <strong>
        {minutes(v.median)} / {minutes(v.p90)}
      </strong>
      <small>中位数 / P90</small>
    </div>
  );
  const interval = s.interval;
  const badges: SocialMetric[] = [
    'mature',
    'watching',
    'ambiguous',
    'gap',
    'public',
    'skipped',
    'pendingComment',
    'pendingDm',
    'unlinked',
  ];
  return (
    <div className="mr-page">
      <Header
        title="社交互动"
        actions={<PeriodLinks range={q.range} link={(range) => link({ ...clear, range, from: '', to: '' })} />}
      />
      <Filters data={data} />
      {!data.status.length ? (
        <EmptyState
          title="暂无可分析的账号"
          description="请核对账号授权或调整平台、业务线与账号组合。"
          action={
            <ReportLink href="/settings/channels" anchor>
              管理渠道账号
            </ReportLink>
          }
        />
      ) : (
        !data.complete && (
          <div className="mr-warning">
            部分账号缺少授权、订阅或完整观察证据。仅显示已记录的互动，缺失用「—」表示。
            <ReportLink href="#mr-account-coverage" anchor>
              {' '}
              核对覆盖范围
            </ReportLink>
          </div>
        )
      )}
      <div className="mr-kpis">
        {overview.map((m) => (
          <ReportLink key={m} href={details(m)} active={m === q.metric && !q.dimension} anchor>
            {names[m]}
            <strong>{t[m] || (data.complete ? '0' : '—')}</strong>
            {m === 'returned' && <small>7 天 · {percent(s.ratio.rate)}</small>}
          </ReportLink>
        ))}
      </div>
      <Card>
        <div className="mr-heading">
          <h2>私邀回流与处理速度</h2>
          <ReportLink href="/command-center/messages?mode=sent" anchor>
            首联时段与回复率
          </ReportLink>
        </div>
        <div className="mr-breakdown">
          <div>
            <small>观察满 7 天的回流率</small>
            <strong>{rateText(s.ratio)}</strong>
            <small>{interval ? '95% 区间 ' + interval[0] + '% – ' + interval[1] + '%' : '暂无成熟样本'}</small>
          </div>
          {times('public', s.publicTime)}
          {times('invites', s.inviteTime)}
          {times('speed', s.dmTime)}
          <div>
            <small>最长未处理</small>
            <strong>{minutes(s.longest)}</strong>
            <small>按当前待办计时</small>
          </div>
        </div>
        <div className="mr-flex">
          {badges.map((m) => (
            <span key={m}>
              {names[m]} {count(m, t[m])}　
            </span>
          ))}
        </div>
        <p className="mr-footnote">
          私邀按成功时间分组，满 7
          天且有完整私信覆盖才计入分母。只认同一账号、能唯一核对的真人回信。待办统计当前全部未处理记录。观察期不代表发送许可。
        </p>
        {(!data.complete || t.mature < 20) && <small>覆盖或成熟样本不足，暂不比较优劣。</small>}
      </Card>
      <Card id="mr-social-group">
        <div className="mr-heading">
          <h2>从互动到成交</h2>
          <nav className="mr-tabs" aria-label="互动维度">
            {Object.entries(socialGroups).map(([group, label]) => (
              <ReportLink href={link({ ...clear, group })} active={q.group === group} key={group}>
                {label}
              </ReportLink>
            ))}
          </nav>
        </div>
        {data.breakdown.length ? (
          <Table
            caption="互动构成与销售证据"
            headings={[
              socialGroups[q.group],
              ...content.map((m) => names[m]),
              '当前待办',
              ...(q.group === 'ad' ? ['核实投流小计'] : []),
            ]}
          >
            {data.breakdown.map((r) => (
              <tr key={r.id}>
                <td>
                  <ReportLink href={details(r.totals.comments ? 'comments' : 'dm', r.id)} anchor>
                    {r.name}
                  </ReportLink>
                  <small>
                    {q.group === 'ad' && r.id !== '~none' ? (
                      <ReportLink
                        href={'/analytics/ads/' + encodeURIComponent(r.id) + '?from=' + q.from + '&to=' + q.to}
                        anchor
                      >
                        素材与广告详情
                      </ReportLink>
                    ) : (
                      r.assets.join(' · ')
                    )}
                  </small>
                </td>
                {content.map((m) => (
                  <td key={m}>
                    {count(m, r.totals[m], r.id)}
                    {m === 'returned' && <small>{rateText(r.ratio)}</small>}
                  </td>
                ))}
                <td>
                  评论 {count('pendingComment', r.totals.pendingComment, r.id)}
                  <small>私信 {count('pendingDm', r.totals.pendingDm, r.id)}</small>
                </td>
                {q.group === 'ad' && (
                  <td>
                    {r.spend.length
                      ? r.spend.map((x) => (
                          <small key={x.currency}>
                            {x.currency} {x.amount}
                          </small>
                        ))
                      : '不可分摊'}
                  </td>
                )}
              </tr>
            ))}
          </Table>
        ) : (
          <p>暂无符合条件的互动记录。</p>
        )}
        <p className="mr-footnote">
          同一客户跨帖子或账号时分别可查，总计按客户去重。仅统计人工关联的询盘。报价为询盘后已正式发出的报价，订单以非取消订单的冻结来源为准。
        </p>
        {q.group === 'ad' && (
          <p>
            只认互动本身的广告证据。媒体消耗按账户日和广告去重，每条广告显示已核实小计，不向具体账号、访客、品类或帖子分摊。
          </p>
        )}
      </Card>
      <Card>
        <div className="mr-heading">
          <h2>值守时段{data.current ? ' · ' + data.current : ''}</h2>
          <nav className="mr-tabs" aria-label="时区">
            {Object.entries({ company: '公司时间', local: '客户当地', beijing: '北京时间' }).map(([clock, label]) => (
              <ReportLink href={link({ clock, slot: '' })} active={clock === q.clock} key={clock}>
                {label}
              </ReportLink>
            ))}
          </nav>
        </div>
        <nav className="mr-tabs" aria-label="时段指标">
          {heatTypes.map((heat) => (
            <ReportLink href={link({ heat, metric: heat, slot: '' })} active={heat === q.heat} key={heat}>
              {names[heat]}
            </ReportLink>
          ))}
        </nav>
        {cells.length ? (
          <Heat cells={cells} label={names[q.heat] + '时段'} />
        ) : (
          <p className="mr-footnote">该时区与维度下暂无可用时段。</p>
        )}
        <p>
          按 {data.timezone} 查询自然日，时段按所选时区转换。我方响应按收到来信的时刻分组，点格查看耗时。至少 3 次才着色。
          {unknown && (
            <ReportLink href={details(q.heat, q.dimension, '-1')} anchor>
              {' '}
              时区未确认 {unknown.count} 次
            </ReportLink>
          )}
        </p>
      </Card>
      <Card id="mr-social-list">
        <div className="mr-heading">
          <h2>
            {[data.current, q.slot !== '' ? slotName(Number(q.slot)) : '', names[q.metric], data.total + ' 条']
              .filter(Boolean)
              .join(' · ')}
          </h2>
          {(q.dimension || q.slot) && (
            <ReportLink href={details(q.metric)} anchor>
              查看全部分组
            </ReportLink>
          )}
        </div>
        <details className="mr-footnote">
          <summary>切换明细指标</summary>
          <nav className="mr-tabs" aria-label="切换互动明细">
            {(Object.keys(names) as SocialMetric[]).map((m) => (
              <ReportLink key={m} href={details(m, q.dimension)} active={m === q.metric} anchor>
                {names[m]}
              </ReportLink>
            ))}
          </nav>
        </details>
        {data.list.length ? (
          <Table caption="原始互动及关联证据" headings={['账号与访客', '时间', '内容与渠道', '核实依据', '操作']}>
            {data.list.map((r) => (
              <tr key={r.key}>
                <td>
                  {channels[r.platform]} · {r.assetName}
                  <small>{r.visitorName || '未命名访客'}</small>
                  {r.customerId ? (
                    <button className="mr-button" type="button" onClick={() => open(r.customerId)}>
                      {r.customerName || '查看客户'}
                    </button>
                  ) : (
                    <small>尚未关联</small>
                  )}
                </td>
                <td>
                  {r.time}
                  <small>{r.local ? (r.basis === 'CITY' ? '城市估算 ' : '当地 ') + r.local : '当地时区待确认'}</small>
                </td>
                <td>
                  {r.post || '私信或未知内容'}
                  <small>
                    {traffic[r.traffic]} · {r.ad || (r.candidateCount ? '候选广告 ' + r.candidateCount + ' 条' : '未指定广告')}
                  </small>
                  <small>
                    {r.kind === 'COMMENT' ? (r.parentId ? '楼中楼' : '公开评论') : '私信会话'} · {r.externalId}
                  </small>
                </td>
                <td>
                  {r.label}
                  <small>{r.minutes !== undefined ? minutes(r.minutes) : ''}</small>
                </td>
                <td>
                  <ReportLink href={r.href} anchor>
                    原始互动
                  </ReportLink>
                  {r.target && (
                    <small>
                      <ReportLink href={r.target} anchor>
                        关联记录
                      </ReportLink>
                    </small>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <p>该指标暂无可追溯记录。</p>
        )}
        <Pagination page={data.page} pages={data.pages} link={(page) => link({ page }, 'mr-social-list')} />
      </Card>
      <Card id="mr-account-coverage">
        <div className="mr-heading">
          <h2>账号覆盖</h2>
          <ReportLink href="/settings/channels" anchor>
            查看授权与断档
          </ReportLink>
        </div>
        {data.status.length > 0 && (
          <Table
            caption="授权账号的可观察时段"
            headings={['账号', '平台', '私信覆盖', '评论覆盖', '上次同步 / 回调', '断档起点']}
          >
            {data.status.map((a) => (
              <tr key={a.id}>
                <td>
                  {a.name}
                  <small>{a.brand}</small>
                </td>
                <td>{channels[a.platform]}</td>
                <td>{percent(a.dm.percent)}</td>
                <td>{percent(a.comments.percent)}</td>
                <td>
                  {a.lastSync ? dateTimeText(a.lastSync, data.timezone) : '—'}
                  <small>{a.lastCallback ? dateTimeText(a.lastCallback, data.timezone) : '—'}</small>
                </td>
                <td>{a.gap ? dateTimeText(a.gap, data.timezone) : '—'}</td>
              </tr>
            ))}
          </Table>
        )}
        <p>
          覆盖为查询期内具备可读权限、订阅、探测与回调证据且未标断档的已过时长比例，不代表平台全部历史可回补。无明确信号时不估算。
        </p>
        <p>
          账号范围内排除垃圾互动 {data.excluded.spam} 条、仅己方或系统记录 {data.excluded.own} 条、真人属性待核实私信{' '}
          {data.excluded.unknown} 条。消息按平台唯一键去重，同向私信按 {data.groupMinutes} 分钟合组。
        </p>
      </Card>
      {customer && <MetricPerson id={customer} close={() => open('')} tz={data.timezone} />}
    </div>
  );
}
