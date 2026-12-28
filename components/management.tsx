'use client';
import { useCallback,useEffect,useState } from 'react';
import Link from 'next/link';
import { Bootstrap,Target } from '@/lib/types';
import type { TargetProgress } from '@/services/target-service';
import { api,money,dateText } from '@/lib/client';
import { Field,Options } from './forms';
import { ResponsiveContainer,BarChart,Bar,XAxis,YAxis,CartesianGrid,Tooltip,Legend } from 'recharts';

/** Monthly target next to actual revenue. */
function TargetChart({data}:{data:TargetProgress['months']}){
 return <div className="chart"><ResponsiveContainer width="100%" height="100%"><BarChart data={data}><CartesianGrid strokeDasharray="3 3" vertical={false}/><XAxis dataKey="label" axisLine={false} tickLine={false}/><YAxis width={58} tickFormatter={v=>`${Number(v)/1000}k`} axisLine={false} tickLine={false}/><Tooltip itemStyle={{color:'var(--mu-ink)'}}/><Legend/><Bar animationDuration={460} animationEasing="ease-out" dataKey="目标" fill="#6556b8" radius={[4,4,0,0]}/><Bar animationDuration={460} animationEasing="ease-out" dataKey="销售额" fill="#17816a" radius={[4,4,0,0]}/></BarChart></ResponsiveContainer></div>;
}
export function Targets({targets,boot,year,onYear,onSaved,annual}:{targets:Target[];boot:Bootstrap;year:number;onYear:(n:number)=>void;onSaved:()=>void;annual?:TargetProgress}){const [tab,setTab]=useState('MONTH'),[error,setError]=useState('');const yearly=targets.find(t=>t.periodType==='YEAR');return <><div className="card"><div className="card-title"><div><h3>年度销售目标</h3><p className="muted">平均分配到月与周，保留已手动调整的目标。</p></div><input aria-label="目标年份" type="number" min="2000" max="2200" value={year} onChange={e=>onYear(Number(e.target.value))}/></div><form key={`${year}-${yearly?.targetRevenue}`} className="inline-form" onSubmit={async e=>{e.preventDefault();const f=new FormData(e.currentTarget);try{await api('targets','POST',{year,targetRevenue:Number(f.get('targetRevenue')),currency:f.get('currency')});onSaved();setError('');}catch(e){setError((e as Error).message);}}}><Field label="年度目标金额"><input name="targetRevenue" type="number" min="0" step="0.01" defaultValue={yearly?.targetRevenue??1000000} required disabled={boot.user.role!=='ADMIN'}/></Field><Field label="目标货币"><select name="currency" defaultValue={yearly?.currency??boot.settings.currency} disabled={boot.user.role!=='ADMIN'}><Options items={{CNY:'人民币 CNY',USD:'美元 USD',EUR:'欧元 EUR'}}/></select></Field>{boot.user.role==='ADMIN'&&<button className="primary">保存并分配目标</button>}</form><p className="error">{error}</p></div>{annual&&<div className="card"><div className="card-title"><h3>{year} 年目标与实际</h3><span>{annual.currency}</span></div><TargetChart data={annual.months}/></div>}<section className="card"><div className="card-title"><h3>周期目标</h3><div className="segmented"><button className={tab==='MONTH'?'active':''} onClick={()=>setTab('MONTH')}>月目标</button><button className={tab==='WEEK'?'active':''} onClick={()=>setTab('WEEK')}>周目标</button></div></div><div className="target-grid">{targets.filter(t=>t.periodType===tab).map(t=>{const actual=tab==='MONTH'?annual?.months[(t.month??1)-1]?.销售额:undefined;return <form key={`${t.id}-${t.targetRevenue}`} className="target-item" onSubmit={async e=>{e.preventDefault();try{await api(`targets/${t.id}`,'PUT',{targetRevenue:Number(new FormData(e.currentTarget).get('amount'))});setError('');onSaved();}catch(e){setError((e as Error).message);}}}><div className="between"><strong>{tab==='MONTH'?`${t.month}月`:`第 ${t.week} 周`}</strong><small className={t.manual?'green':'muted'}>{t.manual?'已单独调整':'平均分配'}</small></div><div className="inline-edit"><input aria-label={`${t.periodKey}目标`} name="amount" type="number" min="0" step="0.01" defaultValue={t.targetRevenue} disabled={boot.user.role!=='ADMIN'}/>{boot.user.role==='ADMIN'&&<button>保存</button>}</div>{actual!==undefined&&<small>实际 {money(actual,t.currency)} · 完成 {Number(t.targetRevenue)?(actual/Number(t.targetRevenue)*100).toFixed(1):0}%</small>}</form>;})}</div>{!targets.length&&<div className="empty">该年度尚未配置目标，请管理员保存年度目标。</div>}</section></>;}
type MetaSyncStatus={ads:{listedCount:number;configuredCount:number;configured:boolean;missing:string[];account:{externalId:string;name:string;currency:string;timezone:string}|null;campaigns:number;metrics:number;lastRun:{status:string;error:string;startedAt:string;finishedAt:string|null}|null};forms:{configured:boolean;missing:string[];total:number;forms:{formId:string;name:string;leadsCount:number;events:number;syncedAt:string|null}[];lastRun:{status:string;error:string;startedAt:string;finishedAt:string|null}|null}};
export function MetaSyncSection(){
 const [status,setStatus]=useState<MetaSyncStatus|null>(null),[busy,setBusy]=useState(''),[error,setError]=useState(''),[message,setMessage]=useState('');
 const load=useCallback(async()=>{
  try{setStatus(await api<MetaSyncStatus>('meta/status'));setError('');}
  catch(e){setError((e as Error).message);}
 },[]);
 useEffect(()=>{void load();},[load]);
 const sync=async(kind:'all'|'ads'|'forms')=>{
  setBusy(kind);setError('');setMessage('');
  try{
   await api('meta/sync','POST',{kind});
   setMessage(kind==='all'?'广告与表单同步成功':kind==='ads'?'广告数据同步成功':'表单目录同步成功');
   await load();
  }catch(e){
   // A partial run can update some datasets. Refresh both status lines even on a failed response.
   await load();
   setError((e as Error).message);
  }finally{setBusy('');}
 };
 const {ads,forms}=status??{ads:null,forms:null};
 const last=(run:MetaSyncStatus['ads']['lastRun'])=>{
  if(!run)return '尚未同步';
  const label=run.status==='OK'?'成功':run.status==='PARTIAL'?'部分失败':run.status==='FAILED'?'失败':'进行中';
  return label+(run.finishedAt?' · '+dateText(run.finishedAt,'Asia/Shanghai'):'')+(run.error?' · 请到接入诊断核对':'');
 };
 return <section className="card"><h3>Meta 广告与表单</h3>{!ads&&!forms&&!error&&<p className="muted">加载中…</p>}{!status&&error&&<button onClick={()=>void load()}>重新读取状态</button>}{ads&&<>
  <div className="notice">广告账户已配置读取凭据 {ads.configuredCount}/{ads.listedCount} 个</div>
  {!ads.configured&&<p className="muted">需要核对服务器配置 {ads.missing.join('、')}</p>}
  {ads.account&&<p>默认账户 <strong>{ads.account.name}</strong> · {ads.account.externalId} · {ads.account.currency} · {ads.account.timezone}</p>}
  {ads.campaigns>0&&<p>本地共保留 {ads.campaigns} 个系列、{ads.metrics} 条日指标</p>}
  <p className="muted">最近广告同步 {last(ads.lastRun)}</p>
  <p className="muted">同步会逐个读取已配置账户最近 30 个已结束的自然日。<Link href="/analytics/ads/reconcile?tab=history">查看各户消耗、时区与缺口</Link></p>
 </>}{forms&&<><div className="notice">{forms.configured?'● 表单目录已配置':'○ 表单目录未配置'}</div>{!forms.configured&&<p className="muted">需要在服务器配置：{forms.missing.join('、')}</p>}{forms.forms.length>0&&<ul>{forms.forms.slice(0,5).map(f=><li key={f.formId}>{f.name||f.formId}：平台线索 {f.leadsCount} · CRM 事件 {f.events}</li>)}</ul>}<p className="muted">表单目录：{last(forms.lastRun)}</p></>}<div className="inline-form"><button className="primary" disabled={busy!==''} onClick={()=>sync('all')}>{busy==='all'?'同步中…':'全部同步'}</button><button disabled={busy!==''} onClick={()=>sync('ads')}>{busy==='ads'?'同步中…':'同步广告数据'}</button><button disabled={busy!==''} onClick={()=>sync('forms')}>{busy==='forms'?'同步中…':'同步表单目录'}</button></div><details className="settings-tech"><summary>同步方式（给开发或运维）</summary><p className="muted">广告数据走 System User Token（ads_read），表单目录走现有 Page Token。定时同步沿用服务器调度，调用 <code>/api/cron/meta-sync</code> 时通过请求头传入密钥。</p></details>{message&&<p className="green">{message}</p>}<p className="error">{error}</p></section>;}
/** Company preferences only; connections to outside systems live on the integrations page. */
export function Settings({boot,onSaved}:{boot:Bootstrap;onSaved:()=>void}){
 const [error,setError]=useState('');
 return <div className="settings-grid"><section className="card"><h3>公司与显示设置</h3><form onSubmit={async e=>{e.preventDefault();try{await api('settings','PUT',Object.fromEntries(new FormData(e.currentTarget)));onSaved();setError('');}catch(e){setError((e as Error).message);}}}>
  <Field label="公司名称"><input name="companyName" defaultValue={boot.settings.companyName} required/></Field>
  <Field label="默认货币"><select name="currency" defaultValue={boot.settings.currency}><Options items={{CNY:'人民币 CNY',USD:'美元 USD',EUR:'欧元 EUR'}}/></select></Field>
  <Field label="默认时区"><input name="timezone" defaultValue={boot.settings.timezone}/></Field>
  <p className="muted">默认时区用于日期显示、跟进提醒和统计周期。不同币种分别统计。</p><button className="primary">保存设置</button></form><p className="error">{error}</p></section>
  <section className="card"><h3>渠道与权限</h3><ul className="settings-links">
   {boot.aiManagement&&<li><Link href="/settings/ai">AI 模型管理</Link><span className="muted">服务商、场景、用量与预算</span></li>}
   <li><Link href="/team?tab=accounts">销售与管理员账号</Link><span className="muted">维护成员登录和访问权限</span></li>
   <li><Link href="/team">首联期限与新线索分配方式</Link><span className="muted">核对负责人和分配规则</span></li>
   <li><Link href="/settings/channels">渠道与账号</Link><span className="muted">管理主页、专业账号与成员权限</span></li>
   <li><Link href="/settings/integrations/whatsapp">WhatsApp 业务号</Link><span className="muted">管理号码、品牌与授权状态</span></li>
   <li><Link href="/settings/integrations">表单、Meta 广告与 WhatsApp 接入</Link><span className="muted">设置 → 集成与接入</span></li>
  </ul></section></div>;
}

/** Status of every connection to an outside system, with the technical details folded away. */
export function Integrations({boot}:{boot:Bootstrap}){
 return <div className="settings-grid">
  <section className="card"><h3>外部表单询盘</h3><div className="notice">{boot.webhookConfigured?'● 已开启：官网、TikTok 等表单可以自动录入新客户':'○ 未开启：服务器还没有配置 WEBHOOK_SECRET'}</div>
   <p className="muted">新询盘进入待分配池，由管理员分配给销售。</p>
   <details className="settings-tech"><summary>接入参数（给开发或运维）</summary><code>POST /api/leads/webhook</code><p className="muted">请求头 x-webhook-secret；密钥在服务器环境变量中维护，页面不显示密钥。</p></details></section>
  <MetaSyncSection/>
  <section className="card"><h3>渠道与业务身份</h3>
    <p className="muted">表单、广告、私信与评论分别核验授权。切换账号或查看接入状态不会发消息。</p>
    <ul className="settings-links">
      <li><Link href="/settings/channels">Facebook 与 Instagram</Link><span className="muted">主页、专业账号、读写权限和同步缺口</span></li>
      <li><Link href="/settings/integrations/whatsapp">WhatsApp 业务号</Link><span className="muted">官方授权、Gupshup 接入、品牌和号码管理</span></li>
    </ul>
  </section>
  <section className="card"><h3>检查与排查</h3><ul className="settings-links">
   {boot.aiManagement&&<li><Link href="/settings/ai">AI 模型管理</Link><span className="muted">服务商、场景、用量与预算</span></li>}
   <li><Link href="/growth/intake">Meta 广告线索接入体检</Link><span className="muted">线索是否实时入库、读取失败的原因</span></li>
   <li><Link href="/analytics/data-quality">身份链数据质量</Link><span className="muted">认领没有匹配到客户的留资与消息</span></li>
   <li><Link href="/communication/whatsapp-sync">WhatsApp 网页同步</Link><span className="muted">浏览器扩展授权与同步记录</span></li>
   <li><Link href="/admin/integration-debug">接入链路检查</Link><span className="muted">按手机号或客户查看一条消息的完整链路</span></li>
  </ul></section>
 </div>;
}
