'use client';
import { useState } from 'react';
import { Card, Header, Button, Input, Table, EmptyState } from '@/components/ui/bos';
import { buyerGroups } from '@/lib/analytics-buyer';
import { modes, type Mode } from '@/lib/contact-turns';
import { sources } from '@/lib/constants';
import { WEEKDAYS } from '@/lib/entry-time';
import type { WindowReport } from '@/services/contact-window-service';
import {
  reportLink,
  minutes,
  rateText,
  percent,
  Heat,
  PeriodLinks,
  slotName,
  ReportLink,
  MetricPerson,
  Pagination,
  hourLabel,
} from './common';

const path = '/command-center/messages';
const platforms = { WHATSAPP: 'WhatsApp', FACEBOOK: 'Facebook', INSTAGRAM: 'Instagram', MANUAL: '手工或未确认渠道' };
const channelLabels = { BOS_FREE: '工作台私信', BOS_TEMPLATE: '工作台模板', PHONE: '手机或原生端' };
const outcomeLabel: Record<string, string> = {
  watching: '观察中',
  miss: '未收到',
  hit: '已收到',
  unknown: '待核实',
  pending: '等待中',
  done: '已完成',
  late: '已超过 2 小时',
};
const main: Mode[] = ['inbound', 'replies', 'sent', 'speed'];
const cards: Mode[] = [...main, 'queue'];
const explanations: Record<Mode, string> = {
  inbound: '按私信实际到达时间。每个会话独立合并连续来信，同一人可以有多组来信。',
  first: '按每位客户在各平台的第一组真人私信到达时间。跨平台时保留每个入口。',
  forms: '按每位客户首次有表单编号和时间证据的匹配留资，排除未匹配及无时刻记录。',
  comments: '按授权且关联客户的公开评论发布时间，排除己方、垃圾和已删除评论。全部访客可在社交互动中查看。',
  replies: '按客户实际回复时间。仅统计同一会话有效触达后的首组真人回复。一次回信只归给前一次有效触达。',
  sent: '按每位客户跨会话最早一次成功私信或人工确认时刻。分母为已满窗口且可判断的客户，包含未回客户。',
  followup: '按首次联系之后的有效触达组统计，同一回复只计入最近一个触达组。再次触达不能与首次联系合并比较。',
  speed: '按第一条未回真人来信的到达时刻。连续来信不重置，发送时未覆盖的新来信单独计时。',
  firstwait: '从有明确时刻的首次询盘到首次有效触达，未联系继续计时。缺少询盘时刻或触达早于询盘时不推算。',
  queue: '当前有权处理的评论与私信待办，与今日工作台共用规则。包含较早的未回会话，不受日期筛选限制。',
  outgoing: '我方已成功发送且满足触达规则的私信组。公开回复、单次邀请和未确认发送不进入触达。',
  review: '真人证据尚不充分的私信。先核实自动化和媒体内容，这些记录不参与回复率判断。',
  quiet: '当前没有待回任务、最后有效触达已超过 72 小时的在跟客户，不受日期筛选限制。',
  theirs: '当前由我方完成最后一次有效触达、尚未满 72 小时的在跟客户，不受日期筛选限制。',
};
const reset = { hour: '', weekday: '', unknown: '', state: '' };
type Patch = Record<string, string | number>;
function Filters({ data }: { data: WindowReport }) {
  const q = data.query;
  const field = (label: string, name: keyof typeof q, options: Record<string, string>, all = '全部') => (
    <label>
      {label}
      <select name={name} defaultValue={q[name]}>
        {all && <option value="">{all}</option>}
        {Object.entries(options).map(([k, v]) => (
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
      <input type="hidden" name="mode" value={q.mode} />
      <input type="hidden" name="window" value={q.window} />
      <input type="hidden" name="time" value={q.time} />
      <label>
        开始日期
        <Input name="from" type="date" defaultValue={q.from} required />
      </label>
      <label>
        结束日期
        <Input name="to" type="date" defaultValue={q.to} required />
      </label>
      {field('客户范围', 'segment', { all: '全部授权客户', qualified: 'A / B 且有效' }, '')}
      {field('时区', 'clock', { company: '公司时间', local: '客户当地时间', beijing: '北京时间' }, '')}
      {field('国家', 'country', Object.fromEntries(data.options.countries.map((c) => [c, c])), '全部国家')}
      <details
        open={
          !!(q.owner || q.buyer || q.grade || q.platform || q.source || q.product || q.adId || q.channel || q.hour || q.weekday)
        }
      >
        <summary>更多筛选</summary>
        <div>
          {field('负责人', 'owner', { pool: '待分配', ...Object.fromEntries(data.options.owners.map((o) => [o.id, o.name])) })}
          {field('买家身份', 'buyer', buyerGroups)}
          {field('客户等级', 'grade', { A: 'A', B: 'B', C: 'C', D: 'D' })}
          {field('平台', 'platform', platforms)}
          {field(
            '客户来源',
            'source',
            Object.fromEntries(data.options.sources.map((k) => [k, sources[k as keyof typeof sources] || k])),
          )}
          <label>
            品类
            <Input name="product" defaultValue={q.product} placeholder="按意向产品查找" maxLength={100} />
          </label>
          <label>
            广告编号
            <Input name="adId" defaultValue={q.adId} placeholder="匹配过的广告 ID" maxLength={191} />
          </label>
          {field('触达方式', 'channel', channelLabels)}
          {field('明细星期', 'weekday', Object.fromEntries(WEEKDAYS.map((w, i) => [String(i), w])), '整周')}
          {field(
            '明细小时',
            'hour',
            Object.fromEntries(Array.from({ length: 24 }, (_, k) => [String(k), hourLabel(k)])),
            '整天',
          )}
        </div>
      </details>
      <Button type="submit">筛选</Button>
      <ReportLink href={path}>清除筛选</ReportLink>
    </form>
  );
}
function Histogram({ values, title }: { values: number[]; title: string }) {
  const max = Math.max(1, ...values);
  return (
    <div>
      <h3>{title}</h3>
      <div className="mr-bars">
        {['5 分钟内', '5 – 30 分钟', '30 – 60 分钟', '1 – 4 小时', '4 – 24 小时', '超过 24 小时'].map((label, i) => (
          <div className="mr-bar" key={label}>
            {label}
            <span>
              <i style={{ width: (values[i] / max) * 100 + '%' }} />
            </span>
            <strong>{values[i]}</strong>
          </div>
        ))}
      </div>
    </div>
  );
}
function Observation({ data }: { data: WindowReport }) {
  const q = data.query,
    s = data.selected,
    r = q.time === 'work' ? s.work : s.times;
  const sent = q.mode === 'sent' || q.mode === 'followup';
  const speed = q.mode === 'speed' || q.mode === 'firstwait';
  const selected = q.window === '24' ? s.h24 : s.h72;
  const stat = (v: typeof s.h24, h: string) => (
    <div>
      <small>{h} 小时内回复</small>
      <strong>{rateText(v)}</strong>
      <small>
        观察中 {v.watching} · 待核实 {v.unknown}
      </small>
      {v.interval && (
        <small>
          95% 区间 {v.interval[0]}% – {v.interval[1]}%
        </small>
      )}
    </div>
  );
  const trial = data.comparison?.trial;
  const timings = (v: typeof r, label: string) => (
    <div key={label}>
      <small>{label}中位数 / P90</small>
      <strong>
        {minutes(v.median)} / {minutes(v.p90)}
      </strong>
      <small>5 分钟内　{rateText(v.within5)}</small>
      <small>1 小时内　{rateText(v.within60)}</small>
    </div>
  );
  return (
    <>
      <div className="mr-breakdown">
        <div>
          <small>{modes[q.mode]}</small>
          <strong>
            {s.count} {q.mode === 'sent' ? '人' : '次'}
          </strong>
          <small>独立客户 {s.customers} 人</small>
        </div>
        {sent && (
          <>
            {stat(s.h24, '24')}
            {stat(s.h72, '72')}
            <div>
              <small>当前观察窗</small>
              <strong>{q.window} 小时</strong>
              <small>
                成熟 {selected.denominator} · 未回 {selected.denominator - selected.numerator}
              </small>
            </div>
          </>
        )}
        {speed && (
          <>
            {timings(s.times, '自然时间')}
            {timings(s.work, '工作时间')}
            <div>
              <small>已完成 / 尚未完成</small>
              <strong>
                {r.completed} / {r.pending}
              </strong>
              <small>最长等待 {minutes(r.longest)}</small>
            </div>
          </>
        )}
        {q.mode === 'replies' && (
          <>
            <div>
              <small>触达到回复中位数</small>
              <strong>{minutes(s.times.median)}</strong>
            </div>
            <div>
              <small>回复等待 P90</small>
              <strong>{minutes(s.times.p90)}</strong>
            </div>
          </>
        )}
        {q.mode === 'queue' && (
          <>
            <div>
              <small>最长等待</small>
              <strong>{minutes(s.times.longest)}</strong>
            </div>
            <div>
              <small>全部超过 2 小时</small>
              <strong>{data.expired}</strong>
            </div>
          </>
        )}
      </div>
      {data.comparison && (
        <div className="mr-info">
          {trial && (
            <strong>
              可试时段　{slotName(trial.key)} · {rateText(trial)}
              {trial.interval && ' · 95% 区间 ' + trial.interval[0] + '% – ' + trial.interval[1] + '%'}　下次北京时间{' '}
              {trial.slot.beijing} – {trial.slot.end}
            </strong>
          )}
          <p>
            {data.comparison.reason} 至少两组各满 {data.minSample} 位成熟客户，按全图比较。
          </p>
        </div>
      )}
      {speed && (
        <p>
          5 分钟及 1 小时达标率仅计算已满对应时限的来信，未回计未达标。工作日历按 {data.calendar.zone}，
          {data.calendar.days.map((d) => WEEKDAYS[(d + 6) % 7]).join('、')}，
          {data.calendar.periods.map((w) => w.join(' – ')).join('、')}。
        </p>
      )}
      {(speed || q.mode === 'replies' || q.mode === 'queue') && s.count > 0 && (
        <div className="mr-columns">
          {q.mode !== 'queue' && (
            <Histogram
              title={speed ? '已完成耗时' : '客户实际回复耗时'}
              values={q.mode === 'replies' ? s.times.distribution : r.distribution}
            />
          )}
          {q.mode !== 'replies' && (
            <Histogram title="尚未完成的等待时长" values={q.mode === 'queue' ? s.times.waiting : r.waiting} />
          )}
        </div>
      )}
    </>
  );
}

export function ContactWindows({ data }: { data: WindowReport }) {
  const [customerId, open] = useState('');
  const q = data.query;
  const sent = q.mode === 'sent' || q.mode === 'followup',
    speed = q.mode === 'speed' || q.mode === 'firstwait';
  const partial = !!(q.hour || q.weekday || q.unknown);
  const heading = q.unknown
    ? '当地时区未确认'
    : [q.weekday !== '' ? WEEKDAYS[Number(q.weekday)] : '', q.hour !== '' ? hourLabel(Number(q.hour)) : '']
        .filter(Boolean)
        .join(' · ');
  const href = (patch: Patch = {}, anchor = '') => reportLink(path, q, patch, anchor);
  const clock = q.clock === 'company' ? data.timezone : q.clock === 'local' ? '客户当地时间' : '北京时间';
  const period = q.range === 'custom' || q.from === q.to ? 'custom' : q.range;
  const by = (m: Mode) => data.byMode[m];
  const selectModes = (rows: Mode[], name: string) => (
    <nav className="mr-tabs" aria-label={name}>
      {rows.map((m) => (
        <ReportLink key={m} href={href({ ...reset, mode: m })} active={q.mode === m}>
          {modes[m]} {by(m)?.count || 0}
        </ReportLink>
      ))}
    </nav>
  );
  const heat = data.cells
    .filter((c) => c.key >= 0)
    .map((c) => {
      const weekday = String(Math.floor(c.key / 24)),
        hour = String(c.key % 24);
      const label = sent ? (c.denominator ? Math.round(c.rate!) + '%' : '…') : String(c.count);
      const h = slotName(c.key) + ' · ' + c.customers + ' 人 · ' + c.count + ' 次';
      return {
        key: c.key,
        label,
        detail: sent ? c.numerator + '/' + c.denominator : undefined,
        unready: sent && (c.watching || c.unknown) ? c.watching + ' / ' + c.unknown : undefined,
        value: sent ? c.rate || 0 : c.count,
        colored: (sent ? c.denominator : c.count) >= data.colorMin,
        hint:
          h +
          (sent ? ' · ' + rateText(c) + ' · 观察中 ' + c.watching + ' · 待核实 ' + c.unknown : '') +
          (speed || q.mode === 'replies' ? ' · 中位数 ' + minutes(c.median) : '') +
          (speed ? ' · 未回 ' + c.pending : ''),
        href: href({ ...reset, weekday, hour }, 'mr-selection'),
        active: q.weekday === weekday && q.hour === hour,
      };
    });
  const itemLabel = (s: string) => outcomeLabel[s] || '';
  const statusList = sent
    ? ['hit', 'miss', 'watching', 'unknown']
    : speed
      ? ['done', 'pending']
      : q.mode === 'queue'
        ? ['late']
        : [];
  const cardsHint: Partial<Record<Mode, string>> = {
    sent:
      q.mode === 'sent' && !partial
        ? q.window + ' h · ' + percent(q.window === '24' ? data.selected.h24.rate : data.selected.h72.rate)
        : '按成功首联时间',
    speed: '按来信轮次',
    queue: '超过 2 小时 ' + data.expired,
  };
  const topDay = data.trend.reduce((max, [, n]) => Math.max(max, n), 1);
  return (
    <div className="mr-page">
      <Header
        title="消息与时段"
        actions={<PeriodLinks range={period} link={(range) => href({ ...reset, range, from: '', to: '' })} />}
      />
      <Filters data={data} />
      <div className="mr-kpis">
        {cards.map((m) => (
          <ReportLink key={m} href={href({ ...reset, mode: m })} active={m === q.mode}>
            {modes[m]}
            <strong>{by(m)?.count || 0}</strong>
            <small>{cardsHint[m] || '独立客户 ' + (by(m)?.customers || 0) + ' 人'}</small>
          </ReportLink>
        ))}
      </div>
      <Card>
        <div className="mr-heading">
          <h2>
            {modes[q.mode]}时段 · {clock}
          </h2>
          {sent && (
            <nav className="mr-tabs" aria-label="回复观察期">
              {['24', '72'].map((window) => (
                <ReportLink key={window} active={q.window === window} href={href({ window, state: '' })}>
                  {window} 小时
                </ReportLink>
              ))}
            </nav>
          )}
          {speed && (
            <nav className="mr-tabs" aria-label="响应时间">
              <ReportLink active={q.time === 'natural'} href={href({ time: 'natural' })}>
                自然时间
              </ReportLink>
              <ReportLink active={q.time === 'work'} href={href({ time: 'work' })}>
                工作时间
              </ReportLink>
            </nav>
          )}
        </div>
        {selectModes([...main, 'first', 'forms', 'comments', 'followup', 'firstwait'], '时段图类型')}
        <p className="mr-footnote">{explanations[q.mode]}</p>
        {heat.length ? (
          <Heat cells={heat} label={modes[q.mode] + '星期小时分布'} />
        ) : (
          <EmptyState
            title="暂无时段数据"
            description={data.unknown ? '部分客户没有可信的当地时区，可切换公司时间查看。' : '请调整日期、分群或平台。'}
          />
        )}
        <div className="mr-toolbar">
          <small>
            {sent ? '每格显示回复率和回复数 / 成熟数。末行有值时为观察中 / 待核实，… 表示暂无成熟样本。' : '每格显示次数。'}至少{' '}
            {data.colorMin} 个样本才着色，点击查看构成。
          </small>
          {data.unknown > 0 && (
            <ReportLink anchor href={href({ ...reset, unknown: '1' }, 'mr-selection')}>
              未确认当地时区 {data.unknown} 次
            </ReportLink>
          )}
          {data.weekend !== null && !sent && (
            <small>
              周末日均相较工作日 {data.weekend > 0 ? '+' : ''}
              {data.weekend}%
            </small>
          )}
        </div>
      </Card>
      <Card id="mr-selection">
        <div className="mr-heading">
          <h2>
            {heading || '全部时段'} · {modes[q.mode]}
          </h2>
          {partial && (
            <ReportLink href={href(reset, 'mr-selection')} anchor>
              查看全部时段
            </ReportLink>
          )}
        </div>
        <Observation data={data} />
      </Card>
      <Card id="mr-rows">
        <div className="mr-heading">
          <h2>构成明细 · {data.total}</h2>
          {!!statusList.length && (
            <nav className="mr-tabs" aria-label="结果分类">
              <ReportLink href={href({ state: '' }, 'mr-rows')} active={!q.state} anchor>
                全部
              </ReportLink>
              {statusList.map((state) => (
                <ReportLink key={state} href={href({ state }, 'mr-rows')} active={q.state === state} anchor>
                  {itemLabel(state)}
                </ReportLink>
              ))}
            </nav>
          )}
        </div>
        {data.list.length ? (
          <Table
            caption="消息时段构成"
            headings={['客户', '会话', '北京时间', '客户当地时间', sent ? '24 / 72 小时' : '结果与依据', '操作']}
          >
            {data.list.map((r, index) => (
              <tr key={index}>
                <td>
                  <button className="mr-button" type="button" onClick={() => open(r.person.id)}>
                    {r.person.name || '未命名客户'}
                  </button>
                  <small>
                    {r.person.country || '国家待补'} · {buyerGroups[r.person.buyer]}
                  </small>
                  <small>
                    {r.person.ownerName} · {r.person.grade || '未评级'}
                  </small>
                </td>
                <td>
                  {r.label}
                  <small>
                    {r.platform !== 'WHATSAPP' ? platforms[r.platform] : ''}{' '}
                    {r.channel && channelLabels[r.channel as keyof typeof channelLabels]}
                  </small>
                </td>
                <td>
                  {r.beijing}
                  {data.timezone !== 'Asia/Shanghai' && <small>公司 {r.time}</small>}
                </td>
                <td>
                  {r.local || '时区未确认'}
                  {r.local && (
                    <small>
                      {r.person.basis === 'CITY' ? '按城市估算' : '已确认'} ·{' '}
                      {r.difference ? (r.difference > 0 ? '次日' : '前一日') : '同日'}
                    </small>
                  )}
                </td>
                <td>
                  {r.conversion ? r.conversion.map(itemLabel).join(' / ') : itemLabel(r.status)}
                  {r.minutes !== undefined && (
                    <small>
                      {minutes(r.minutes)}
                      {r.working !== undefined ? ' · 工作 ' + minutes(r.working) : ''}
                    </small>
                  )}
                  {r.age !== undefined && r.minutes === undefined && <small>等待 {minutes(r.age)}</small>}
                  {r.reply && <small>公司时间 {r.reply}</small>}
                  {r.evidence && <small>{r.evidence}</small>}
                </td>
                <td>
                  {r.href && !r.href.startsWith('/customers/') ? (
                    <ReportLink href={r.href} anchor>
                      打开会话
                    </ReportLink>
                  ) : (
                    <button type="button" className="mr-button" onClick={() => open(r.person.id)}>
                      查看客户
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <EmptyState title="暂无数据" description="该时段及结果下没有符合条件的记录。" />
        )}
        <Pagination page={data.page} pages={data.pages} link={(page) => href({ page }, 'mr-rows')} />
      </Card>
      <Card>
        <div className="mr-heading">
          <h2>会话与复核</h2>
          {selectModes(['queue', 'theirs', 'quiet', 'outgoing', 'review'], '会话状态')}
        </div>
        <p>
          发送方式仅筛选发出及其回复。
          {Object.entries(channelLabels)
            .map(([k, v]) => v + ' ' + (data.split[k] || 0) + ' 组')
            .join(' · ')}
        </p>
        <p>
          查询期及前一等长期间内，已排除系统或未成功事件 {data.exclusions.system} 条、自动回复 {data.exclusions.automation}{' '}
          条、重复 {data.exclusions.duplicate} 条、未达触达规则 {data.exclusions.unconfirmed} 组。
        </p>
        <details className="mr-footnote">
          <summary>统计口径与比较范围</summary>
          <p>
            日期使用 {data.timezone} 的自然日。前一期为 {data.previous} 至本期开始前。筛选后有权客户 {data.customers}{' '}
            位，图表按事件发生时刻换算。时区缺失进入单独分组。
          </p>
          <p>
            同会话同方向 {data.groupMinutes}{' '}
            分钟内合组。优先采用人工复核与渠道证据，再用明确响应信号，无法确认的自动化或媒体单列。缺少关联会话的手工记录和有覆盖缺口的观察窗单独核实。
          </p>
          <p>
            授权客户按平台分开，社交访客请到{' '}
            <ReportLink href="/analytics/social" anchor>
              社交互动
            </ReportLink>
            。工作台待回按实际任务，已忽略或已覆盖的来信不再积压。
          </p>
        </details>
        <details className="mr-footnote">
          <summary>各日次数与上一期对比</summary>
          <p>当前视图前一期 {by(q.mode)?.previous || 0} 次。以下按公司日期列出有记录的日期。</p>
          <div className="mr-bars">
            {data.trend.map(([date, n]) => (
              <div key={date} className="mr-bar">
                {date}
                <span>
                  <i style={{ width: (n / topDay) * 100 + '%' }} />
                </span>
                <strong>{n}</strong>
              </div>
            ))}
          </div>
        </details>
        {!!data.owners.length && (
          <details className="mr-footnote">
            <summary>按负责人查看接待量与响应</summary>
            <Table caption="负责人接待量" headings={['负责人', '客户', '来信', '发出', '中位数', '5 分钟内', '现在待回']}>
              {data.owners.map((o) => (
                <tr key={o.id}>
                  <td>
                    <ReportLink href={href({ ...reset, owner: o.id })}>{o.name}</ReportLink>
                  </td>
                  <td>{o.customers}</td>
                  <td>{o.received}</td>
                  <td>{o.sent}</td>
                  <td>{minutes(o.median)}</td>
                  <td>{rateText(o.within5)}</td>
                  <td>{o.waiting}</td>
                </tr>
              ))}
            </Table>
          </details>
        )}
      </Card>
      {customerId && <MetricPerson id={customerId} close={() => open('')} tz={data.timezone} />}
    </div>
  );
}
