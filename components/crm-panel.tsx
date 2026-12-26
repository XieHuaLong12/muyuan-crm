'use client';
import { LeadNotes } from './lead-notes';
import { choiceText, purchaseLabel } from '@/lib/lead-presentation';
import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowUpRight, CalendarClock, Check, ChevronUp, ChevronDown, Star, X } from 'lucide-react';
import type { CrmChange, readProfile, workCommand } from '@/services/crm-work-service';
import { api, dateTimeText } from '@/lib/client';
import { crmChannels } from '@/lib/crm-policy';
import { stages, sources } from '@/lib/constants';
import { initials, WorkTags, waiting } from './customer-table';
import { Dialog } from './ui/dialog';
import type { Customer } from '@/lib/types';

type Wire<T> = T extends Date ? string : T extends object ? { [K in keyof T]: Wire<T[K]> } : T;
type Profile = Wire<Awaited<ReturnType<typeof readProfile>>>;
type PanelProps = {
  id: string;
  admin: boolean;
  tz: string;
  chat?: boolean;
  full?: boolean;
  revision?: number;
  onChanged?: (message: string) => void;
  more?: ReactNode;
  onClose?: () => void;
  next?: (dir: number) => void;
  star?: boolean;
  onStar?: () => void;
  conversation?: string;
  initialTab?: '聊天' | '跟进' | '资料';
};
const labels = {
  remarkName: '备注名',
  gender: '性别',
  province: '省 / 州',
  contactTimezone: '当地时区（如 Asia/Shanghai）',
  preferredLanguage: '首选语言',
  preferredChannel: '首选渠道',
  jobTitle: '职位',
  address: '详细地址',
};
const tabs = ['聊天', '资料', '询盘', '跟进', '渠道', '企业', '日志'];
export function CrmPanel({
  id,
  admin,
  tz,
  chat,
  full,
  revision,
  onChanged,
  onClose,
  next,
  more,
  star,
  onStar,
  conversation,
  initialTab,
}: PanelProps) {
  const [ai, suggest] = useState<{ id: string; reason: string; confidence: number }[]>([]);
  const [tab, setTab] = useState<string>(initialTab ?? (chat ? '概览' : full ? '资料' : '聊天'));
  const [data, setData] = useState<Profile>(),
    [update, refresh] = useState(0);
  const [busy, pending] = useState(false),
    [error, fail] = useState(''),
    [info, tell] = useState('');
  const [form, setForm] = useState(''),
    [query, search] = useState(''),
    [now, tick] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => tick(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    let current = true;
    fail('');
    api<Profile>('crm/work?customerId=' + encodeURIComponent(id) + '&q=' + encodeURIComponent(query))
      .then((v) => {
        if (current) setData(v);
      })
      .catch((e) => {
        if (current) {
          setData(undefined);
          fail(e.message);
        }
      });
    return () => {
      current = false;
    };
  }, [id, revision, update, query]);
  useEffect(() => {
    if (!onClose) return;
    const close = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !e.isComposing &&
        !e.defaultPrevented &&
        !document.querySelector('dialog[open],[role=dialog]')
      )
        onClose();
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [onClose]);
  const c = data?.customer;
  async function change(v: CrmChange) {
    if (busy || !c) return;
    pending(true);
    fail('');
    tell('');
    try {
      const { results } = await api<Awaited<ReturnType<typeof workCommand>>>('crm/work', 'POST', {
        targets: [{ id, version: c.updatedAt }],
        change: v,
      });
      if (!results[0]?.ok) throw Error(results[0]?.error || '保存失败');
      setForm('');
      refresh((i) => i + 1);
      tell('已保存');
      onChanged?.('档案已更新');
    } catch (e) {
      fail((e as Error).message);
    } finally {
      pending(false);
    }
  }
  const warning = error && (
    <p role="alert">
      {error} <button onClick={() => refresh((v) => v + 1)}>刷新</button>
    </p>
  );
  if (!c || !data || c.id !== id)
    return (
      <section className="v-panel">
        {warning || '正在读取档案…'}
        {onClose && <button onClick={onClose}>关闭</button>}
      </section>
    );
  const { work, leads, logs, contacts, totals, candidates } = data;
  const first = leads[0],
    last = leads.at(-1);
  const fmt = (date: string | null) => dateTimeText(date, tz);
  const local = c.contactTimezone;
  const hour = local
    ? Number(new Intl.DateTimeFormat('en-GB', { timeZone: local, hour: '2-digit', hourCycle: 'h23' }).format(now))
    : null;
  const row = (label: string, value: ReactNode) => (
    <div className="v-kv">
      <span>{label}</span>
      <div>{value || '—'}</div>
    </div>
  );
  const dest = '/messages?customer=' + encodeURIComponent(c.id);
  const room = conversation || work?.conversationId;
  const unpinned = !!work?.reply && !work.conversationId;
  const chooseRoom = unpinned && c.whatsappContacts.reduce((n, item) => n + item.conversations.length, 0) > 1;
  const channelLinks = (kind: string, value: string, normalized = value, disabled = false) => {
    if (!value) return null;
    const digits = normalized.replace(/[\s()-]/g, '');
    const matching = c.whatsappContacts.filter((item) => item.phoneE164 === normalized);
    const restricted =
      disabled ||
      c.crmChannels.some(
        (item) =>
          (item.value === value || item.normalized === normalized) &&
          (!item.valid || item.blocked || item.available === false),
      );
    const phone = kind === '手机' || kind === '固定电话';
    const href =
      phone && /^\+?[0-9]{5,15}$/.test(digits)
        ? 'tel:' + digits
        : kind === '邮箱' && /^[\w+.-]+@[\w.-]+$/.test(normalized)
          ? 'mailto:' + normalized
          : /^https:\/\/(?:www\.)?(facebook\.com|instagram\.com|linkedin\.com|t\.me|tiktok\.com|line\.me)\//i.test(
                value,
              )
            ? value
            : null;
    return (
      <div className="v-line">
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              tell('已复制' + kind);
            } catch {
              tell('请选中联系方式手动复制');
            }
          }}
        >
          复制{kind}
        </button>
        {!restricted && href && (
          <a href={href} target="_blank" rel="noopener noreferrer">
            打开 ↗
          </a>
        )}
        {kind === 'WhatsApp' &&
          matching.flatMap((a) =>
            a.conversations.map((v) => (
              <Link key={v.id} href={dest + '&conversation=' + encodeURIComponent(v.id)}>
                {a.accountId} 会话 ↗
              </Link>
            )),
          )}
      </div>
    );
  };
  const actions = [
    '写记录',
    '安排跟进',
    ...(c.manualContactAt ? ['纠正联系'] : work?.fresh ? ['标记已联系'] : []),
  ].map((v) => (
    <button type="button" key={v} onClick={() => setForm(v)}>
      {v}
    </button>
  ));
  const plan = c.tasks.map((t) => (
    <article className="v-plan" key={t.id}>
      <strong>
        <CalendarClock size={14} /> {fmt(t.dueDate)} {+new Date(t.dueDate) < +now && ' · 逾期'}
      </strong>
      <p>{t.title}</p>
      <div className="v-line">
        <button onClick={() => setForm('改期' + t.id)}>调整</button>
        <button onClick={() => change({ action: 'adjust', taskId: t.id, updatedAt: t.updatedAt, done: true })}>
          <Check size={13} />
          完成
        </button>
        <button
          onClick={() => {
            if (confirm('取消这项计划？'))
              void change({ action: 'adjust', taskId: t.id, updatedAt: t.updatedAt, cancel: true });
          }}
        >
          取消
        </button>
      </div>
    </article>
  ));
  const overview = (
    <>
      {row('销售阶段', stages[c.stage as keyof typeof stages] || c.stage)}
      {row('当前任务', <WorkTags work={work} />)}
      {row('等待时间', waiting(work))}
      {row('采购类型', purchaseLabel(c))}
      {row('采购需求', [choiceText(c.productInterest), c.quantity].filter(Boolean).join(' · '))}
      {row('首次广告', first?.adName || first?.adId)}
      {row('最近来源', ({ig:'Instagram',fb:'Facebook',instagram:'Instagram',facebook:'Facebook'} as Record<string,string>)[last?.platform?.toLowerCase()||''] || sources[c.source as keyof typeof sources] || '待确认')}
      {row('负责人', c.owner.name)}
    </>
  );
  const current = c.tasks.find((t) => '改期' + t.id === form);
  const visibleMessages = c.whatsappMessages.filter((m) => !room || m.conversationId === room);
  return (
    <section className="v-panel" aria-label="客户工作档案">
      {!chat && !full && (
        <header className="v-line">
          <small>客户详情　/　{c.id.slice(-9)}</small>
          <button title="上一位" onClick={() => next?.(-1)}>
            <ChevronUp size={16} />
          </button>
          <button title="下一位" onClick={() => next?.(1)}>
            <ChevronDown size={16} />
          </button>
          <button title="关闭预览" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
      )}
      {!chat && (
        <div className="v-person">
          <span
            style={
              c.avatarUrl?.startsWith('/api/whatsapp/media/')
                ? { backgroundImage: 'url(' + c.avatarUrl + ')', backgroundSize: 'cover' }
                : {}
            }
          >
            {!c.avatarUrl && initials(c.name)}
          </span>
          <div>
            <strong>{[c.remarkName, c.name].filter(Boolean).join(' · ')}</strong>
            <small>{c.companyName || '独立联系人'}</small>
          </div>
          {onStar && (
            <button aria-label="星标" aria-pressed={!!star} onClick={onStar}>
              <Star size={16} fill={star ? '#edac3c' : 'none'} />
            </button>
          )}
          <Link href={'/customers/' + id}>完整档案 ↗</Link>
        </div>
      )}
      <small>
        {c.country}　
        {hour === null
          ? '时区待确认'
          : dateTimeText(now.toISOString(), local!) + (hour >= 9 && hour < 18 ? ' · 建议联系' : ' · 注意当地时间')}
      </small>
      <div className="v-tabs">
        {(chat ? ['概览', ...tabs.slice(1)] : tabs).map((t) => (
          <button type="button" key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
        {more && <button onClick={() => setTab('摘要')}>摘要</button>}
      </div>
      {!form && warning}
      {info && <small role="status">{info}</small>}
      {unpinned && (chat || tab === '聊天' || tab === '渠道') && (
        <p className="v-plan" role="note">历史来信缺少会话编号。请先核对客户号码和业务号，再回复。</p>
      )}
      {tab === '聊天' && (
        <>
          {chooseRoom ? (
            <button type="button" className="v-open" onClick={() => setTab('渠道')}>核对号码并选择会话</button>
          ) : (
            <Link className="v-open" href={dest + (room ? '&conversation=' + encodeURIComponent(room) : '')}>
              <ArrowUpRight size={15} />
              打开独立会话
            </Link>
          )}
          {row('最近询盘', last?.need || last?.adName || choiceText(c.productInterest))}
          <h4>WhatsApp · 最近消息</h4>
          {!visibleMessages.length && <p>该会话暂无近期消息</p>}
          {visibleMessages
            .slice()
            .reverse()
            .map((m, i) => (
              <div key={i} dir="auto" className={'v-bubble ' + m.direction.toLowerCase()}>
                {m.content || '附件'}
                <small>
                  {fmt(m.sentAt)} · {m.status}
                </small>
              </div>
            ))}
        </>
      )}
      {(chat || tab === '渠道') &&
        c.whatsappContacts.flatMap((a) =>
          a.conversations.map((r) => (
            <Link
              className="v-open"
              key={r.id}
              aria-current={room === r.id}
              href={dest + '&conversation=' + encodeURIComponent(r.id)}
            >
              {a.phoneE164} · {a.provider} / {a.accountId || '业务号待确认'}
            </Link>
          )),
        )}
      {tab === '摘要' && more}
      {['概览', '资料'].includes(tab) && overview}
      {tab === '资料' && (
        <>
          {row('档案编号', c.id)}
          {row('原始姓名', c.name)}
          {row('常用语言', choiceText(c.language))}
          {row('国家与城市', [c.country, c.city].filter(Boolean).join(' · '))}
          {row('首次获客', fmt(c.inquiryAt))}
          {row('建立 / 更新', fmt(c.createdAt) + ' / ' + fmt(c.updatedAt))}
          <section className="v-profile-notes"><h4>备注</h4><LeadNotes notes={c.notes} source={c.source} /></section>
          {Object.entries(labels).map(([k, v]) => (
            <div key={k}>{row(v, c[k as keyof typeof labels])}</div>
          ))}
          <button onClick={() => setForm('编辑资料')}>编辑资料</button>
          {row('商业属性', purchaseLabel(c))}
          {row('价值评估', c.leadGrade)}
          {row('报价 / 成交 / 订单', [c._count.quotations, c._count.deals, c._count.orders].join(' / '))}
          {row('附件', String(c._count.mediaAssets))}
          {c.mediaAssets.map((a) => (
            <p key={a.id}>
              <a href={'/api/whatsapp/media/' + a.id}>{a.fileName || a.mimeType}</a>
            </p>
          ))}
          {c.crmConflicts.map((f) => (
            <article key={f.id} className="v-plan">
              <b>
                {f.field} · {fmt(f.occurredAt)}
              </b>
              <p>{f.eventKey}</p>原值 {f.before || '已清空'}
              <br />
              新值 {f.incoming}
              <div className="v-line">
                {(['keep', 'take', 'extra'] as const).map((decision, i) => (
                  <button
                    key={decision}
                    onClick={() => change({ action: 'conflict', conflictId: f.id, decision })}
                  >
                    {['留旧', '采新', '追加渠道'][i]}
                  </button>
                ))}
              </div>
            </article>
          ))}
        </>
      )}
      {tab === '询盘' &&
        (leads.length ? (
          leads.map((l, i) => (
            <article className="v-plan" key={l.leadKey}>
              <b>
                {i + 1} · {l.platform || l.source}　{fmt(l.occurredAt)}
              </b>
              <p>
                {l.campaignName} / {l.adName || l.adId || '广告未确认'}
              </p>
              {l.need || '未填采购需求'}
            </article>
          ))
        ) : (
          <p>无可核实的触点记录</p>
        ))}
      {tab === '渠道' && (
        <>
          {row('WhatsApp', c.whatsapp)}
          {channelLinks('WhatsApp', c.whatsapp, c.whatsappNormalized ? '+' + c.whatsappNormalized : c.whatsapp)}
          {row('电话', c.phone)}
          {channelLinks('手机', c.phone, c.phoneE164 || c.phone)}
          {row('邮箱', c.email)}
          {channelLinks('邮箱', c.email)}
          {c.crmChannels.map((a) => (
            <article key={a.id} className="v-plan">
              {a.kind}　{a.value} {a.primaryContact && ' · 主要'}
              <p>
                {a.note}　
                {a.blocked
                  ? '禁止联系'
                  : !a.valid
                    ? '无效'
                    : a.available === null
                      ? '可用性未知'
                      : a.available
                        ? '可用'
                        : '不可用'}
              </p>
              <small>
                {a.source === 'MANUAL' ? '人工登记' : a.source} · {fmt(a.updatedAt)}
              </small>
              {channelLinks(a.kind, a.value, a.normalized, !a.valid || a.blocked || a.available === false)}
              <button onClick={() => setForm('渠道' + a.id)}>修改</button>
            </article>
          ))}
          <button onClick={() => setForm('渠道')}>增加渠道</button>
        </>
      )}
      {tab === '企业' && (
        <>
          {row('企业', c.company?.name || c.companyName)}
          {row('官网', c.company?.website)}
          {row('地址', c.company?.address)}
          {contacts.length > 0 && (
            <>
              {row('询盘 / 任务 / 订单', totals.join(' / '))}
              {contacts.map((a) => (
                <p key={a.id}>
                  <Link href={'/customers/' + a.id}>
                    {a.name}　{a.jobTitle} {a.companyPrimary && '· 主联系人'}
                  </Link>
                  　<Link href={'/messages?customer=' + a.id}>会话 ↗</Link>
                </p>
              ))}
            </>
          )}
          {admin && (
            <>
              <button onClick={() => setForm('新建企业')}>新建企业并关联</button>
              {c.companyId && (
                <button onClick={() => change({ action: 'company', companyId: null, primary: false })}>
                  解除关联
                </button>
              )}
              <button
                disabled={busy || !candidates.length}
                onClick={async () => {
                  pending(true);
                  try {
                    suggest(await api('crm/company', 'POST', { customerId: id, q: query }));
                    tell('AI 仅供参考，须人工确认');
                  } catch (e) {
                    fail((e as Error).message);
                  } finally {
                    pending(false);
                  }
                }}
              >
                AI 比较候选
              </button>
              <input
                placeholder="搜索企业"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) search(e.currentTarget.value);
                }}
              />
              {candidates.map((a) => (
                <article className="v-plan" key={a.id}>
                  <b>{a.name}</b>
                  {ai
                    .filter((v) => v.id === a.id)
                    .map((v) => (
                      <p key={v.id}>
                        AI 置信度 {Math.round(v.confidence * 100)}% · {v.reason}
                      </p>
                    ))}
                  <p>{a.reasons.join(' · ') || '搜索匹配'}</p>
                  <button
                    onClick={() => {
                      if (confirm('确认关联 ' + a.name + '？'))
                        void change({ action: 'company', companyId: a.id, primary: confirm('设为主联系人？') });
                    }}
                  >
                    人工关联
                  </button>
                </article>
              ))}
            </>
          )}
        </>
      )}
      {tab === '日志' &&
        (logs.length ? (
          logs.map((l, i) => (
            <p key={i}>
              {fmt(l.createdAt)} · {l.reason} · {l.actorId}
            </p>
          ))
        ) : (
          <p>暂无工作记录</p>
        ))}
      {['概览', '跟进', '聊天'].includes(tab) && (
        <>
          <h4>跟进计划</h4>
          {plan.length ? plan : <small>尚未安排</small>}
          <div className="v-line">{actions}</div>
          <h4>最近动态</h4>
          {c.followUps.slice(0, tab === '跟进' ? 12 : 3).map((f) => (
            <div key={f.id} className="v-event" dir="ltr">
              {fmt(f.followUpAt)} · {f.content}
            </div>
          ))}
          {!c.followUps.length && <small>暂无跟进记录</small>}
        </>
      )}
      {form && (
        <Dialog
          open
          title={current ? '改期' : form.startsWith('渠道') ? '联系渠道' : form}
          onClose={() => setForm('')}
        >
          <form
            className="v-form"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              const val = (k: string) => String(fd.get(k) || '');
              if (form === '编辑资料') return void change({ action: 'fields', values: Object.fromEntries(fd) });
              if (form === '新建企业')
                return void change({
                  action: 'company',
                  companyId: null,
                  primary: true,
                  create: {
                    name: val('name'),
                    address: val('address'),
                    website: val('website'),
                    country: val('country'),
                  },
                });
              if (form.startsWith('渠道'))
                return void change({
                  action: 'channel',
                  values: {
                    kind: val('kind') as (typeof crmChannels)[number],
                    value: val('value'),
                    primaryContact: fd.has('primary'),
                    valid: fd.has('valid'),
                    blocked: fd.has('blocked'),
                    available: val('available') ? val('available') === 'yes' : null,
                    note: val('note'),
                  },
                });
              if (current)
                return void change({
                  action: 'adjust',
                  taskId: current.id,
                  updatedAt: current.updatedAt,
                  due: new Date(val('due')).toISOString(),
                });
              if (form === '安排跟进')
                return void change({
                  action: 'plan',
                  title: val('content'),
                  due: new Date(val('due')).toISOString(),
                });
              if (form === '写记录') return void change({ action: 'note', content: val('content') });
              void change({ action: 'contact', contacted: form === '标记已联系', reason: val('content') });
            }}
          >
            {form === '编辑资料' ? (
              <>
                {Object.entries(labels).map(([k, v]) => (
                  <label key={k}>
                    {v}
                    <input name={k} defaultValue={c[k as keyof typeof labels] || ''} />
                  </label>
                ))}
                <label>
                  头像
                  <select name="avatarUrl" defaultValue={c.avatarUrl || ''}>
                    <option value="">首字母</option>
                    {c.mediaAssets
                      .filter((v) => v.mimeType.startsWith('image/'))
                      .map((a) => (
                        <option key={a.id} value={'/api/whatsapp/media/' + a.id}>
                          {a.fileName}
                        </option>
                      ))}
                  </select>
                </label>
              </>
            ) : form === '新建企业' ? (
              <>
                <input name="name" placeholder="公司名" required />
                <input name="website" placeholder="官网" />
                <input name="country" placeholder="国家" />
                <input name="address" placeholder="地址" />
              </>
            ) : form.startsWith('渠道') ? (
              <ChannelForm item={c.crmChannels.find((a) => '渠道' + a.id === form)} />
            ) : (
              <>
                {!current && (
                  <textarea
                    required
                    minLength={2}
                    name="content"
                    placeholder={form.includes('联系') ? '请填写依据与原因' : '请填写内容'}
                  />
                )}
                {(form === '安排跟进' || current) && (
                  <label>
                    到期时间 · 本机时区
                    <input required name="due" type="datetime-local" />
                  </label>
                )}
              </>
            )}
            {warning}
            <button disabled={busy} className="primary">
              保存
            </button>
          </form>
        </Dialog>
      )}
    </section>
  );
}
function ChannelForm({ item: a }: { item?: Profile['customer']['crmChannels'][number] }) {
  return (
    <>
      <select name="kind" defaultValue={a?.kind}>
        {(a ? [a.kind] : crmChannels).map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
      <input name="value" placeholder="渠道账号或号码" defaultValue={a?.value} readOnly={!!a} required />
      <select name="available" defaultValue={a?.available == null ? '' : a.available ? 'yes' : 'no'}>
        <option value="">可用性未知</option>
        <option value="yes">可用</option>
        <option value="no">不可用</option>
      </select>
      <label>
        <input type="checkbox" name="valid" defaultChecked={a?.valid ?? true} />
        有效
      </label>
      <label>
        <input name="primary" type="checkbox" defaultChecked={a?.primaryContact} />
        主要
      </label>
      <label>
        <input name="blocked" type="checkbox" defaultChecked={a?.blocked} />
        禁止联系
      </label>
      <input name="note" placeholder="备注" defaultValue={a?.note || ''} />
    </>
  );
}
export function BatchPlan({ rows, onChanged }: { rows: Customer[]; onChanged: (s: string) => void }) {
  const [open, set] = useState(false),
    [info, show] = useState(''),
    [busy, wait] = useState(false);
  return (
    <>
      <button
        disabled={!rows.length}
        onClick={() => {
          show('');
          set(true);
        }}
      >
        批量跟进
      </button>
      {open && (
        <Dialog open title={'安排跟进 · 已选 ' + rows.length + ' 人'} onClose={() => set(false)}>
          <form
            className="v-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              wait(true);
              try {
                for (const preview of [true, false]) {
                  const { results } = await api<Awaited<ReturnType<typeof workCommand>>>('crm/work', 'POST', {
                    targets: rows.map((c) => ({ id: c.id, version: c.updatedAt })),
                    change: {
                      action: 'plan',
                      title: f.get('title'),
                      due: new Date(String(f.get('due'))).toISOString(),
                    },
                    preview,
                  });
                  const good = results.filter((r) => r.ok).length,
                    bad = results
                      .filter((r) => !r.ok)
                      .map((r) => r.id + ' · ' + r.error)
                      .join('\n');
                  if (preview) {
                    if (
                      !good ||
                      !confirm('可执行 ' + good + ' 项，跳过 ' + (rows.length - good) + ' 项。确认安排？')
                    ) {
                      show(bad || '已取消');
                      break;
                    }
                  } else {
                    show('已安排 ' + good + ' 项\n' + bad);
                    onChanged('已安排 ' + good + ' 项');
                    break;
                  }
                }
              } catch (e) {
                show((e as Error).message);
              } finally {
                wait(false);
              }
            }}
          >
            <input name="title" placeholder="计划内容" required />
            <input type="datetime-local" name="due" required />
            <pre role="status">{info}</pre>
            <button disabled={busy || info.includes('已安排')}>预检并确认</button>
          </form>
        </Dialog>
      )}
    </>
  );
}

export function HistoryBatch({ rows, onChanged }: { rows: Customer[]; onChanged: (s: string) => void }) {
  const [open, set] = useState(false),
    [busy, wait] = useState(false),
    [feedback, tell] = useState('');
  return (
    <>
      <button
        disabled={!rows.length}
        onClick={() => {
          set(true);
          tell('');
        }}
      >
        历史整理
      </button>
      {open && (
        <Dialog open onClose={() => set(false)} title="整理已选历史客户">
          <form
            className="v-form"
            onSubmit={async (e) => {
              e.preventDefault();
              wait(true);
              const f = new FormData(e.currentTarget);
              try {
                for (const preview of [true, false]) {
                  const { results } = await api<Awaited<ReturnType<typeof workCommand>>>('crm/work', 'POST', {
                    preview,
                    targets: rows.map((c) => ({ id: c.id, version: c.updatedAt })),
                    change: { action: 'history', state: f.get('state'), tag: f.get('tag') },
                  });
                  const errors = results
                    .filter((r) => !r.ok)
                    .map((r) => r.id + ' ' + r.error)
                    .join('\n');
                  const n = results.filter((r) => r.ok).length;
                  if (preview) {
                    tell(errors);
                    if (!n || !confirm('可修改 ' + n + ' 人，冲突 ' + (rows.length - n) + ' 人，是否继续？'))
                      break;
                  } else {
                    tell('已整理 ' + n + ' 人\n' + errors);
                    onChanged('已整理 ' + n + ' 人');
                  }
                }
              } catch (e) {
                tell((e as Error).message);
              } finally {
                wait(false);
              }
            }}
          >
            <p>仅更新历史分类和可选标签。保持原归属、阶段、成交与首次获客时间。</p>
            <select name="state">
              <option value="REVIEW">待整理</option>
              <option value="CONTACTED">历史已联系</option>
              <option value="UNCONTACTED">历史未联系</option>
              <option value="ACTIVE">重新激活</option>
            </select>
            <input name="tag" placeholder="添加标签（可选）" maxLength={32} />
            <pre>{feedback}</pre>
            <button disabled={busy}>预检并确认</button>
          </form>
        </Dialog>
      )}
    </>
  );
}
