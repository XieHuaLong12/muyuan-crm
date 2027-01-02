'use client';
import { LeadNotes } from './lead-notes';
import { choiceText, purchaseLabel } from '@/lib/lead-presentation';
import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowUpRight, CalendarClock, Check, ChevronUp, ChevronDown, Star, X } from 'lucide-react';
import type { CrmChange, readProfile, workCommand } from '@/services/crm-work-service';
import { api, dateTimeText } from '@/lib/client';
import { crmChannels } from '@/lib/crm-policy';
import { sources } from '@/lib/constants';
import './crm-sales.css';
import { salesWindow } from '@/lib/sales-window';
import { formatInTimeZone,fromZonedTime } from 'date-fns-tz';
import { CrmActivity } from './crm-activity';
import { ManualSource } from './crm-source';
import { CrmDemand } from './crm-demand';
import { QuotationPanel } from './workspace/QuotationPanel';
import { StageControl } from './messages/StageControl';
import { TagEditor } from './messages/Tags';
import { initials, WorkTags, waiting, GradeChip } from './customer-table';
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
  hideBusinessAccount?: boolean;
  initialTab?: '聊天' | '跟进' | '资料' | '概览' | '需求' | '记录';
  social?:boolean;
  onAsk?:(text:string)=>void;
  headerActions?:ReactNode;
  evaluation?:ReactNode;
  followHistory?:ReactNode;
  records?:ReactNode;
  dangerous?:ReactNode;
  onFollow?:()=>void;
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
const workEvents:Record<string,string>={note:'写跟进记录',promise:'登记承诺',adjust:'调整计划',plan:'安排跟进',history:'整理历史档案',
  recycle:'移入回收站',restore:'恢复档案',fields:'编辑辅助资料',contact:'核对联系事实',company:'核对企业关联',
  conflict:'处理资料冲突',channel:'更新联系方式'};
const tabs = ['概览','需求','跟进','记录'];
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
  hideBusinessAccount,
  initialTab,social,onAsk,headerActions,evaluation,followHistory,records,dangerous,onFollow,
}: PanelProps) {
  const [ai, suggest] = useState<{ id: string; reason: string; confidence: number }[]>([]);
  const [tab, setTab] = useState<string>(initialTab&&tabs.includes(initialTab)?initialTab:'概览');
  const [data, setData] = useState<Profile>(),
    [update, refresh] = useState(0);
  const [sampleKey,rememberSample]=useState('');
  const [busy, pending] = useState(false),
    [error, fail] = useState(''),
    [info, tell] = useState('');
  const [form, setForm] = useState(''),
    [query, search] = useState(''),
    [now, tick] = useState(() => new Date());
  useEffect(()=>{
    const reload=(e:Event)=>{if((e as CustomEvent).detail?.customerId===id)refresh(v=>v+1);};
    window.addEventListener('crm:work-changed',reload);
    return ()=>window.removeEventListener('crm:work-changed',reload);
  },[id]);
  useEffect(() => {
    const timer = setInterval(() => tick(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    let current = true;
    fail('');
    api<Profile>('crm/profile','POST',{customerId:id,q:query})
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
      changed();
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
  const windowInfo=salesWindow(c,now);
  const row = (label: string, value: ReactNode) => (
    <div className="v-kv">
      <span>{label}</span>
      <div>{value || '—'}</div>
    </div>
  );
  const dest = '/messages?customer=' + encodeURIComponent(c.id);
  const channels=c.whatsappContacts.flatMap(a=>a.conversations.map(r=>({id:r.id,phone:a.phoneE164,account:a.accountId||'待核实'})));
  const room=conversation || work?.conversationId || (channels.length===1?channels[0].id:undefined);
  const unpinned=work?.rooms.some(r=>r.needsReview);
  const chooseRoom=!work?.replyHref&&!room&&channels.length>1;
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
    <button type="button" key={v} onClick={() => v==='写记录'&&onFollow?onFollow():setForm(v)}>
      {v}
    </button>
  ));
  const plan = c.tasks.map((t) => (
    <article className="v-plan" key={t.id}>
      <strong>
        <CalendarClock size={14} /> {t.automationKey?.startsWith('promise:')?'承诺 · ':''}{fmt(t.dueDate)} {+new Date(t.dueDate) < +now && ' · 逾期'}
      </strong>
      <p>{t.title}</p>
      <div className="v-line">
        <button onClick={() => setForm('改期' + t.id)}>延期或改期</button>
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
  const current = c.tasks.find((t) => '改期' + t.id === form);
  const changed=(message='档案已更新')=>{
    tell(message);
    onChanged?.(message);
    window.dispatchEvent(new CustomEvent('crm:work-changed',{detail:{customerId:id}}));
  };
  async function registerSample(description:string,due:string){
    if(!sampleKey||busy)return;
    pending(true);fail('');
    try{
      await api('workflow-events','POST',{customerId:id,kind:'SAMPLE_SENT',requestId:sampleKey,description,
        expectedAt:fromZonedTime(due,tz).toISOString()});
      setForm('');rememberSample('');changed('已登记寄样并建立签收跟进');
    }catch(e){fail((e as Error).message);}
    finally{pending(false);}
  }
  const recent=c.followUps.slice(0,3);
  const stage=c.stageHistory[0];
  const nextAction=c.tasks[0];
  const callTarget=work?.replyHref||dest+(room?'&conversation='+encodeURIComponent(room):'');
  const ad=(lead:(typeof leads)[number]|undefined)=>{
    if(!lead)return '暂无来源证据';
    const label=lead.adName||lead.adId||lead.formName||lead.platform||lead.source;
    return admin&&lead.adId&&lead.status==='MATCHED'?<Link href={'/analytics/ads/'+encodeURIComponent(lead.adId)+(lead.accountId?'?accountId='+encodeURIComponent(lead.accountId):'')}>{label} ↗</Link>:label;
  };
  const latestNotes=recent.length?recent.map(f=><article key={f.id} className="v-event" dir="ltr">
    <small>{fmt(f.followUpAt)}</small><p dir="auto">{f.content}</p>
  </article>):<small>暂无跟进记录</small>;
  const actualRoom=channels.find(r=>r.id===room);
  const PersonName = full ? 'h1' : 'strong';
  return (
    <section className={'v-panel sales-profile'+(full?' sales-profile-full':'')} aria-label="客户工作档案">
      {!chat && !full && (
        <header className="v-line">
          <small>客户详情　/　{c.id.slice(-9)}</small>
          {next&&<><button type="button" title="上一位" onClick={() => next?.(-1)}>
            <ChevronUp size={16} />
          </button>
          <button title="下一位" onClick={() => next?.(1)}>
            <ChevronDown size={16} />
          </button>
          </>}
          <button type="button" title="关闭预览" onClick={onClose}>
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
            <PersonName>{[c.remarkName, c.name].filter(Boolean).join(' · ')} <GradeChip grade={c.leadGrade} reason={c.leadGradeReason} source={c.leadGradeSource}/></PersonName>
            <small>{c.companyName || '独立联系人'}</small>
          </div>
          {onStar && (
            <button aria-label="星标" aria-pressed={!!star} onClick={onStar}>
              <Star size={16} fill={star ? '#edac3c' : 'none'} />
            </button>
          )}
          {!full&&<Link href={'/customers/' + id}>完整档案 ↗</Link>}
        </div>
      )}
      <div className="v-line">
        <small>{[c.country,c.city].filter(Boolean).join(' · ')}　{windowInfo?
          windowInfo.now+' · '+(windowInfo.basis==='CITY'?'按城市推算':'已核实时区')+' · '+
          (windowInfo.open?'当地工作时段':'下个工作时段 '+windowInfo.nextLocal):'时区待确认'}</small>
        {chat&&<Link href={'/customers/'+id}>完整档案 ↗</Link>}
      </div>
      {chat&&!social&&<small>{actualRoom?actualRoom.phone+(hideBusinessAccount&&actualRoom.id===conversation?'':' · 我方 '+actualRoom.account):'尚未确定接收业务号'}</small>}
      {headerActions}
      <div className="v-tabs sales-profile-tabs" role="group" aria-label="档案页签">
        {tabs.map(t=><button type="button" key={t} aria-pressed={t===tab} onClick={()=>setTab(t)}>{t}</button>)}
      </div>
      {!form&&warning}
      {info&&<small role="status">{info}</small>}
      {tab==='概览'&&<div className="sales-profile-grid">
        <section className="sales-profile-group">
          <StageControl customerId={id} stage={c.stage} hasDeal={!!c._count.deals}
            invalidReason={c.invalidReason} currency={c.currency} timezone={tz}
            last={stage?{by:data.changedBy,changedAt:stage.changedAt,toStage:stage.toStage}:null}
            onChanged={()=>changed('销售阶段已更新')}/>
          <TagEditor customerId={id} tags={c.tagLinks.map(l=>l.tag)} admin={admin} onChanged={()=>changed('客户标签已更新')}/>
          {row('当前任务', <WorkTags work={work} />)}
          {work?.timing&&row('等待时间', waiting(work))}
          {row('采购类型',purchaseLabel(c))}
          {row('采购需求',[choiceText(c.productInterest),c.productModel,c.quantity].filter(Boolean).join(' · '))}
          {row('最近来源',ad(last))}
          {first&&first!==last&&row('首次来源',ad(first))}
          {row('负责人',c.pendingAssignment?'待分配':c.owner.name)}
          {row('下次跟进',nextAction?<button onClick={()=>setTab('跟进')}>{fmt(nextAction.dueDate)} · {nextAction.title}</button>:<button onClick={()=>setTab('跟进')}>安排跟进</button>)}
          {!chat&&!chooseRoom&&<Link className="v-open" href={callTarget}><ArrowUpRight size={15}/>{work?.reply?'处理最早来信':'打开会话'}</Link>}
          {chooseRoom&&<small>存在多个业务号，请先在联系方式中核对会话。</small>}
          {!!work?.rooms.length&&<details>
            <summary>待处理会话和评论 · {work.rooms.length}</summary>
            {work.rooms.map(r=><Link key={r.href} className="v-open" href={r.href}>{r.asset} · {r.kind==='COMMENT'?'评论':'私信'} · {fmt(r.since)}</Link>)}
          </details>}
          {c.crmConflicts.length>0&&<details open><summary>资料冲突 · {c.crmConflicts.length}</summary>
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
          </details>}
          <h4>最近动态</h4>{latestNotes}
          {more}
        </section>
        <section className="sales-profile-group">
          <details open={full||undefined}><summary>基本信息与备注</summary>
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
          <button onClick={() => setForm('编辑资料')}>编辑辅助资料</button>
          </details>
          <details open={chooseRoom||undefined}>
            <summary>联系方式与业务号 · {channels.length} 个会话</summary>
            {unpinned&&<p role="note">有历史来信缺少会话编号，请先核对客户号码和业务号。</p>}
            {!c.whatsapp&&!c.phone&&!c.email&&!c.crmChannels.length&&<p>尚无有效联系方式</p>}
            {        c.whatsappContacts.flatMap((a) =>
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
                {a.source === 'MANUAL' ? '人工登记' : a.source==='SOCIAL_REVIEW'?'收件箱已确认':a.source} · {fmt(a.updatedAt)}
              </small>
              {channelLinks(a.kind, a.value, a.normalized, !a.valid || a.blocked || a.available === false)}
              <button onClick={() => setForm('渠道' + a.id)}>修改</button>
            </article>
          ))}
          <button onClick={() => setForm('渠道')}>增加渠道</button>
          </details>
          <details><summary>企业与采购关系</summary>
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
          </details>
          <details><summary>商业属性与价值评估</summary>
            {row('采购类型',purchaseLabel(c))}
            {row('表单评级',[c.leadGrade,c.leadGradeReason].filter(Boolean).join(' · '))}
            {row('有效性',c.isQualified===null?'待判断':c.isQualified?'有效':'无效 · '+c.invalidReason)}
            {row('报价 / 成交 / 订单',[c._count.quotations,c._count.deals,c._count.orders].join(' / '))}
            {row('首次联系',fmt(c.firstContactAt||c.contactedAt||c.manualContactAt))}
            {row('首次回复',fmt(c.firstReplyAt))}
            {row('首次报价',fmt(c.quotedAt))}
            {evaluation||<><p>{c.aiSummary||'暂无已保存的客户摘要'}</p><small>{c.aiNextAction}</small></>}
          </details>
          <details><summary>广告来源与询盘 · {leads.length}</summary>
            {row('建档来源',sources[c.source as keyof typeof sources]||'待核实')}
            {row('来源详情',c.sourceDetail)}
            <ManualSource id={id} tz={tz} onChange={()=>changed('来源已登记')}/>
            {leads.map((l,i)=><article className="v-plan" key={l.leadKey}>
              <strong>{i+1} · {l.platform||l.source}　{fmt(l.occurredAt)}</strong>
              <p>{[l.formName,l.campaignName,l.adsetName].filter(Boolean).join(' / ')}</p>
              {admin&&l.adId&&<small>{l.accountId?'账户 '+l.accountId:'账户待核实'}{l.ownerStatus==='CORRECTED'?' · 已按同步证据纠正':l.ownerStatus==='CONFLICT'?' · 归属冲突':''}</small>}
              {l.manual?<><p>人工标记 · {l.manual.description}</p>
                <small>{[l.manual.utmSource,l.manual.utmMedium,l.manual.utmCampaign,l.manual.utmContent,l.manual.utmTerm].filter(Boolean).join(' / ')}</small>
                <ManualSource id={id} tz={tz} original={l.manual} onChange={()=>changed('来源已更正')}/></>:
                <>{ad(l)}<p>{l.need||'未填采购需求'}</p></>}
            </article>)}
            {admin&&<Link href="/growth/intake">进线核对 ↗</Link>}
          </details>
          <details><summary>文件附件 · {c._count.mediaAssets}</summary>
          {row('附件', String(c._count.mediaAssets))}
          {c.mediaAssets.map((a) => (
            <p key={a.id}>
              <a href={'/api/whatsapp/media/' + a.id}>{a.fileName || a.mimeType}</a>
            </p>
          ))}
          </details>
          {dangerous}
        </section>
      </div>}
      {tab==='需求'&&<div className="sales-profile-grid">
        <CrmDemand key={id+(conversation||'')+String(social)} id={id} conversation={conversation} social={social}
           requiresRoom={channels.length>1} onAsk={onAsk} onChange={()=>changed('采购需求已更新')}/>
        <section className="sales-profile-group">
          <h4>原始采购资料</h4>
          {row('意向产品',[choiceText(c.productInterest),c.productModel].filter(Boolean).join(' · '))}
          {row('采购身份',purchaseLabel(c))}
          {row('数量',c.quantity)}
          {row('预算',c.currency+' '+String(c.budget))}
          {row('采购计划',choiceText(c.purchaseTimeline))}
          {row('收货地址',[c.shippingCountry,c.shippingCity,c.shippingPostalCode].filter(Boolean).join(' '))}
          {leads.filter(l=>l.need).map(l=><article key={l.leadKey} className="v-plan">{fmt(l.occurredAt)} · {l.need}</article>)}
          <QuotationPanel customer={{id}} onChanged={()=>changed('报价已更新')}/>
        </section>
      </div>}
      {tab==='跟进'&&<div className="sales-profile-grid">
        <section className="sales-profile-group">
          <h4>跟进与承诺 · {plan.length} 项</h4>
          <div className="v-line">{actions}<button type="button" onClick={()=>{rememberSample(crypto.randomUUID());setForm('登记寄样');}}>登记寄样</button></div>
          {plan.length?plan:<small>尚未安排跟进</small>}
        </section>
        <section className="sales-profile-group"><h4>跟进记录</h4>
          {followHistory||c.followUps.map(f=><article key={f.id} className="v-event" dir="ltr">
            <small>{fmt(f.followUpAt)}</small><p dir="auto">{f.content}</p>
          </article>)}
          {!followHistory&&!c.followUps.length&&<small>暂无跟进记录</small>}
        </section>
      </div>}
      {tab==='记录'&&<div className="sales-profile-grid">
        <CrmActivity key={id} id={id} tz={tz} refresh={update+(revision||0)}/>
        <section className="sales-profile-group">
          {records}
          <details><summary>操作日志 · 最近 {logs.length} 项</summary>
            {(logs.length ? (
          logs.map((l, i) => (
            <p key={i}>
              {fmt(l.createdAt)} · {workEvents[l.reason]||'更新档案'} · {l.actorName}
            </p>
          ))
        ) : (
          <p>暂无工作记录</p>
        ))}
          </details>
        </section>
      </div>}
      {form && (
        <Dialog
          open
          className="sales-form-dialog"
          title={current ? '改期' : form.startsWith('渠道') ? '联系渠道' : form}
          onClose={() => {if(!busy)setForm('');}}
        >
          <form
            className="v-form"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              const val = (k: string) => String(fd.get(k) || '');
              if(form==='登记寄样')return void registerSample(val('content'),val('due'));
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
                  channelId:val('channelId')||undefined,channelVersion:val('channelVersion')||undefined,reason:val('reason')||undefined,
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
                  due: fromZonedTime(val('due'),tz).toISOString(),
                });
              if (form === '安排跟进')
                return void change({
                  action: 'plan',
                  title: val('content'),
                  due: fromZonedTime(val('due'),tz).toISOString(),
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
                {form==='登记寄样'&&<p>仅登记已寄出的样品。请填写型号、数量和凭据，系统会建立一项签收跟进。</p>}
                {!current && (
                  <textarea
                    required
                    minLength={2}
                    name="content"
                    placeholder={form.includes('联系') ? '请填写依据与原因' : '请填写内容'}
                  />
                )}
                {(form === '安排跟进' || form==='登记寄样'||current) && (
                  <label>
                    {form==='登记寄样'?'预计签收':'到期时间'} · {tz}
                    <input required name="due" type="datetime-local" defaultValue={current?formatInTimeZone(current.dueDate,tz,"yyyy-MM-dd'T'HH:mm"):undefined}/>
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
      {a&&<><input type="hidden" name="channelId" value={a.id}/><input type="hidden" name="channelVersion" value={a.updatedAt}/></>}
      <select name="kind" defaultValue={a?.kind}>
        {(a ? [a.kind] : crmChannels).map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
      <input name="value" placeholder="渠道账号或号码" defaultValue={a?.value} readOnly={!!a&&(a.source==='SOCIAL_REVIEW'||a.blocked)} required />
      {a&&<label>更正账号、恢复可用或解除禁联时填写依据<input name="reason" maxLength={400} placeholder="原号码和历史消息将保留"/></label>}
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
export function BatchPlan({ rows,tz,onChanged }: { rows: Customer[];tz:string; onChanged: (s: string) => void }) {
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
        <Dialog open className="sales-form-dialog" title={'安排跟进 · 已选 ' + rows.length + ' 人'} onClose={() => set(false)}>
          <form
            className="v-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              if(rows.length>100){show('单次最多 100 位客户，请缩小选择范围');return;}
              wait(true);
              try {
                for (const preview of [true, false]) {
                  const { results } = await api<Awaited<ReturnType<typeof workCommand>>>('crm/work', 'POST', {
                    targets: rows.map((c) => ({ id: c.id, version: c.updatedAt })),
                    change: {
                      action: 'plan',
                      title: f.get('title'),
                      due: fromZonedTime(String(f.get('due')),tz).toISOString(),
                    },
                    preview,
                  });
                  const good = results.filter((r) => r.ok).length,
                    bad = results
                      .filter((r) => !r.ok)
                      .map((r) => (rows.find(c=>c.id===r.id)?.name||r.id)+' · '+r.error)
                      .join('\n');
                  if (preview) {
                    if (
                      !good ||
                      !confirm('可执行 ' + good + ' 项，跳过 ' + (rows.length - good) + ' 项。确认安排？\n'+bad)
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
            <ul className="batch-names">{rows.map(c=><li key={c.id}>{c.name} · {c.companyName||c.country||'独立联系人'}</li>)}</ul>
            <input name="title" placeholder="计划内容" maxLength={180} required />
            <label>到期时间 · {tz}<input type="datetime-local" name="due" required /></label>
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
        <Dialog open className="sales-form-dialog" onClose={() => set(false)} title="整理已选历史客户">
          <form
            className="v-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if(rows.length>100){tell('单次最多 100 位客户，请缩小选择范围');return;}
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
                    .map((r) => (rows.find(c=>c.id===r.id)?.name||r.id)+' · '+r.error)
                    .join('\n');
                  const n = results.filter((r) => r.ok).length;
                  if (preview) {
                    tell(errors);
                    if (!n || !confirm('可修改 ' + n + ' 人，冲突 ' + (rows.length - n) + ' 人，是否继续？\n'+errors))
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
            <ul className="batch-names">{rows.map(c=><li key={c.id}>{c.name} · {c.companyName||c.country||'独立联系人'}</li>)}</ul>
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
