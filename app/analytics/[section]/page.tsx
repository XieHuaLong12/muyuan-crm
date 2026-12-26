import {AdReport} from '@/components/crm-analytics';
import {adOptions} from '@/services/crm-report-service';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { IdentityRepairPanel } from '@/components/bos/IdentityRepairPanel';
import { BOSShell } from '@/components/bos/BOSShell';
import { Header, Card, Table, Badge, Button, Input, EmptyState } from '@/components/ui/bos';
import { PeriodPicker } from '@/components/period-picker';
import { adminWorkspacePage } from '@/services/workspace-page';
import { adsAnalytics, conversationAnalytics, lossReasonAnalytics, identityDataQuality, analyticsQuery,analyticsWindow } from '@/services/identity-analytics-service';
import { cockpitSelection } from '@/lib/business-cockpit';
import { purchases } from '@/lib/constants';
import { METRIC_NOTES } from '@/lib/metric-notes';
export const dynamic = 'force-dynamic';
const pages = {
  ads:{title:'广告效果',description:'广告花费、留资、有效客户、报价与成交，按广告追溯到真实客户与订单。'},
  conversations:{title:'会话质量',description:'已绑定 WhatsApp 会话的联系、回复与待回复情况。'},
  'loss-reasons':{title:'丢单原因',description:'客户的异议与丢失原因，AI 建议与人工确认分开统计。'},
  'data-quality':{title:'数据质量',description:'留资、消息与订单的身份链缺口，以及待认领的留资和消息。'},
};
const value = (v:unknown) => v===null||v===undefined?'—':String(v);
const SPEND_STATUS: Record<string,string> = { AVAILABLE:'有广告花费记录', NO_SYNCED_DATA:'当前范围没有广告花费记录，花费、成本与 ROAS 显示为“—”', UNAVAILABLE_FOR_CREATIVE_HISTORY:'按素材查看时无法拆分历史花费', UNAVAILABLE_FOR_FILTER:'当前筛选条件下无法拆分花费', RESTRICTED:'没有查看广告花费的权限' };
const typeLabel = (key:string) => purchases[key as keyof typeof purchases] ?? ({UNKNOWN:'未判断',PROJECT:'工程客户',PERSONAL:'个人',DROPSHIPPING:'代发'} as Record<string,string>)[key] ?? key;
const PERIOD_KEYS = ['range','startDate','endDate'];

export default async function Page({params,searchParams}:{params:Promise<{section:string}>;searchParams:Promise<Record<string,string|undefined>>}) {
  const {section}=await params;if(!Object.hasOwn(pages,section))notFound();
  const {user,boot}=await adminWorkspacePage();const raw=await searchParams;const tz=boot.settings.timezone;
  // The analysis period is shared with the cockpit (range / startDate / endDate). Old links with ?preset= still work.
  const legacy=!raw.range&&!!raw.preset;
  const selection=cockpitSelection(raw,tz);
  const parsed=analyticsQuery.safeParse(legacy?raw:{...raw,preset:'custom',from:selection.startKey,to:selection.endKey});
  let q=parsed.success?parsed.data:analyticsQuery.parse({preset:'custom',from:selection.startKey,to:selection.endKey});let rangeError='';
  try{analyticsWindow(q,tz);}catch(e){rangeError=e instanceof Error?e.message:'日期范围不合法';q={...q,preset:'custom',from:selection.startKey,to:selection.endKey};}
  const window=analyticsWindow(q,tz);
  const selected=legacy?{range:'custom',startKey:window.from,endKey:window.to}:{range:selection.range,startKey:selection.startKey,endKey:selection.endKey};
  const period=Object.fromEntries(PERIOD_KEYS.flatMap(key=>raw[key]?[[key,raw[key]!]]:[]));
  const filters=Object.fromEntries(Object.entries(q).filter(([key,v])=>!['preset','from','to','page'].includes(key)&&v!==undefined&&v!==''&&!(key==='platform'&&v==='ALL')&&!(key==='group'&&v==='ad')&&!(key==='model'&&v==='last')).map(([key,v])=>[key,String(v)]));
  const advanced=['country','product','customerType','ownerId','campaignId','adsetId','adId','creativeId'].some(key=>filters[key]);
  const owners=boot.users.filter(u=>u.role==='SALES');
  const page=pages[section as keyof typeof pages];
  const report=section==='ads'?await Promise.all([adsAnalytics(q,user),adOptions(user)]).catch((e:Error)=>e):null;
  if(report instanceof Error)return <BOSShell boot={boot}><p className="v-advanced" role="alert">{report.message.includes('范围')?report.message:'广告查询失败，请调整筛选后重试'} <Link href="/analytics/ads?preset=7d">近 7 天重试</Link></p></BOSShell>;
  const legacyReport=<div className="identity-analytics"><Header title={page.title} description={page.description} actions={<PeriodPicker basePath={`/analytics/${section}`} selected={selected} keep={filters}/>}/>
    {!parsed.success&&<p role="alert">筛选条件不合法，已按所选时间段显示。</p>}{rangeError&&<p role="alert">{rangeError}，已按本月显示。</p>}
    {section!=='data-quality'&&<Card><form className="identity-filters">
      {Object.entries(period).map(([key,v])=><input key={key} type="hidden" name={key} value={v}/>)}
      <input type="hidden" name="accountId" value={q.accountId}/>{legacy&&<><input type="hidden" name="preset" value={q.preset}/><input type="hidden" name="from" value={window.from}/><input type="hidden" name="to" value={window.to}/></>}<label>按什么汇总<select name="group" defaultValue={q.group}><option value="campaign">广告系列</option><option value="adset">广告组</option><option value="ad">广告</option><option value="creative">素材</option></select></label>
      <label>留资算在<select name="model" defaultValue={q.model}><option value="last">时间段内最后一次留资</option><option value="first">时间段内第一次留资</option></select></label>
      <label>平台<select name="platform" defaultValue={q.platform}><option value="ALL">全部</option><option value="facebook">Facebook</option><option value="instagram">Instagram</option></select></label>
      <details className="identity-more" open={advanced}><summary>更多筛选</summary><div className="identity-filters">
        <label>销售负责人<select name="ownerId" defaultValue={q.ownerId}><option value="">全部</option>{owners.map(u=><option key={u.id} value={u.id}>{u.name}{u.isActive===false?'（已停用）':''}</option>)}</select></label>
        <label>采购身份<select name="customerType" defaultValue={q.customerType}><option value="">全部</option>{['WHOLESALE','IMPORTER','DISTRIBUTOR','RETAILER','ECOMMERCE','PROJECT','PERSONAL','DROPSHIPPING','OTHER'].map(type=><option value={type} key={type}>{typeLabel(type)}</option>)}</select></label>
        <label>国家代码<Input name="country" defaultValue={q.country} placeholder="如 AE / SA"/></label><label>产品<Input name="product" defaultValue={q.product}/></label>
        <label>广告系列 ID<Input name="campaignId" defaultValue={q.campaignId}/></label><label>广告组 ID<Input name="adsetId" defaultValue={q.adsetId}/></label><label>广告 ID<Input name="adId" defaultValue={q.adId}/></label><label>素材 ID<Input name="creativeId" defaultValue={q.creativeId}/></label>
      </div></details>
      <Button type="submit" variant="primary">筛选</Button>{Object.keys(filters).length>0&&<Link className="bos-button" href={`/analytics/${section}?${new URLSearchParams(period)}`}>清除筛选</Link>}
    </form></Card>}
    {report?<Ads r={report[0]} input={q} user={user} period={period}/>:section==='conversations'?<Conversations input={q} user={user} period={period}/>:section==='loss-reasons'?<Loss input={q} user={user}/>:<Quality input={q} user={user}/>}
  </div>;
  return <BOSShell boot={boot}>{report?<>{(!parsed.success||rangeError)&&<p role="alert">日期或筛选条件无效，已恢复默认查询。{rangeError}</p>}<AdReport data={report[0]} options={report[1]}/><details className="v-advanced" open={raw.view==='metrics'}><summary>高级筛选 · 平台、国家、产品、负责人、素材历史与完整指标</summary>{legacyReport}</details></>:legacyReport}</BOSShell>;
}
type Props={input:unknown;user:Awaited<ReturnType<typeof adminWorkspacePage>>['user'];period?:Record<string,string>};
function Ads({r,period={}}:Props&{r:Awaited<ReturnType<typeof adsAnalytics>>}){
  const sync = r.lastAdsSync?.status;
  // Legacy metrics may lack the daily coverage ledger. Apply the same display
  // guard as the primary report without changing the historical API contract.
  const verifiedOnly = r.current.incomplete || sync === 'FAILED' || sync === 'PARTIAL';
  const comparable = (v: unknown) => value(verifiedOnly ? null : v);
  const spendValue = (row: {spend: string | null; verifiedSpend: string | null}) =>
    value(verifiedOnly ? row.verifiedSpend : row.spend);
  const warning = sync === 'PARTIAL' ? '上次广告同步部分失败' : sync === 'FAILED' ? '上次广告同步失败' : sync === 'RUNNING' ? '广告同步中' : '';
  return <>
  <Card>
    <div className="bos-section-title">
      <h2>广告归因</h2>
      <Link className="bos-button" href="/analytics/ads/reconcile">逐日对账与回传诊断 ↗</Link>
    </div>
    <Badge tone={!warning && !verifiedOnly && r.current.spendStatus === 'AVAILABLE' ? 'green' : 'warning'}>
      {SPEND_STATUS[r.current.spendStatus] ?? r.current.spendStatus}
    </Badge>
    {verifiedOnly && <p>仅列已核实花费小计，暂不计算完整周期成本及回报。</p>}
    {warning && <p role="status"><Badge tone="warning">{warning}</Badge> 当前报表可能包含上次保存的数据，请核对同步记录后再调整预算。</p>}
    <p>{r.window.from} 至 {r.window.to} 共 {r.current.cohortCustomers} 位留资客户，上一个等长时间段（{r.window.previousFrom} 至 {r.window.previousTo}）{r.previous.cohortCustomers} 位。</p>
    <p>客户按留资日期统计，订单按成交日期统计，花费按 Meta 广告账户的自然日。不同币种分开显示。{METRIC_NOTES.qualified}</p>
  </Card>
  {r.current.summaries.map(row => <Card key={row.currency || 'UNKNOWN'}>
    <h2>{row.currency || '币种待确认'} · 留资与成交合计</h2>
    <p>
      已归因销售额 <strong>{value(row.attributedRevenue)}</strong>（{row.attributedOrders} 单，毛利 {value(row.attributedProfit)}）
      · 未归因销售额 <strong>{value(row.unattributedRevenue)}</strong>（{row.unattributedOrders} 单，毛利 {value(row.unattributedProfit)}）
    </p>
    {row.currencyMismatch && <p><Badge tone="warning">跨币种</Badge> 同一广告的花费与成交币种不同。金额按原币列示，未换汇，本组不计算每单成本、ROAS 和毛利 ROAS。</p>}
    {row.missingSpend && !verifiedOnly && <p><Badge tone="warning">花费不全</Badge> 部分已归因订单缺少对应广告的花费记录，无法计算本组总花费、成本与回报。</p>}
    {row.attributedRevenue === null && <p><Badge tone="warning">金额待补</Badge> 部分已归因订单未登记成交金额，暂不计算广告回报。</p>}
    <Table caption="实际广告与销售汇总" headings={[verifiedOnly ? '花费小计' : '花费','ROAS / 毛利 ROAS','每单成本','订单合计','总销售额','总毛利','留资','有效客户','报价客户','有效客户成本','报价成本']}>
      <tr>
        <td>{spendValue(row)}</td><td>{comparable(row.roas?.toFixed(2))} / {comparable(row.profitRoas?.toFixed(2))}</td><td>{comparable(row.costPerOrder?.toFixed(2))}</td>
        <td>{row.orders}</td><td>{value(row.revenue)}</td><td>{value(row.profit)}</td>
        <td>{row.leads}</td><td>{row.qualified}</td><td>{row.quoted}</td><td>{comparable(row.cpql?.toFixed(2))}</td><td>{comparable(row.costPerQuote?.toFixed(2))}</td>
      </tr>
    </Table>
    <p>客户 {row.customers} → 已联系 {row.contacted} → 已回复 {row.replied} → 已确认有效 {row.qualified} → 批发身份 {row.wholesale} → 高意向 {row.highIntent} → 正式报价 {row.quoted} → 订单 {row.orders}</p>
    <p>订单合计、总销售额和总毛利包含未归因订单。每单成本和广告回报只计算已归因订单。</p>
  </Card>)}
  <Card><h2>客户质量与采购身份</h2><p>质量评级：{Object.entries(r.current.qualityCounts).map(([key,n])=>`${key==='UNKNOWN'?'未评级':`${key} 级`} ${n} 位`).join(' · ')}</p><p>采购身份：{Object.entries(r.current.customerTypes).map(([key,n])=>`${typeLabel(key)} ${n} 位`).join(' · ')||'暂无采购身份分析'}</p></Card>
  <Card><h2>广告表现与实际成交</h2>{r.current.rows.length ? <div className="ad-result-grid">
    {r.current.rows.map(row => <article className="ad-result-card" key={`${row.id}:${row.currency}`}>
      <header><div><h3>{row.id === 'UNATTRIBUTED' ? '未归因' : r.query.group === 'ad' ? <Link href={`/analytics/ads/${encodeURIComponent(row.id)}`}>{row.name}</Link> : row.name}</h3>
        <small>{row.id === 'UNATTRIBUTED' ? '没有可追溯的广告来源' : row.id}</small></div><span className="ad-currency">{value(row.currency)}</span></header>
      <div className="ad-result-metrics">
        <div><small>{verifiedOnly ? '已核实花费小计' : '广告花费'}</small><strong>{spendValue(row)}</strong>{row.missingSpend && <small>花费不全</small>}</div>
        <div><small>ROAS / 毛利 ROAS</small><strong>{comparable(row.roas?.toFixed(2))} / {comparable(row.profitAdRatio?.toFixed(2))}</strong>{row.currencyMismatch && <small>跨币种，未换汇</small>}</div>
        <div><small>销售额 / 毛利</small><strong>{value(row.revenue)} / {value(row.profit)}</strong></div>
      </div>
      <div className="ad-result-flow" aria-label="客户转化流程">
        {([['客户',row.customers],['已联系',row.contacted],['已回复',row.replied],['有效',row.qualified],['批发',row.wholesale],['高意向',row.highIntent],['报价',row.quoted],['订单',row.orders]] as const).map(([label,count])=><div key={label}><strong>{count}</strong><small>{label}</small></div>)}
      </div>
      <p className="ad-result-detail">平台线索 {value(row.platformLeads)} · CRM 留资 {row.leads}</p>
      <p className="ad-result-detail">CPL {comparable(row.cpl?.toFixed(2))} · CPQL {comparable(row.cpql?.toFixed(2))} · 每单成本 {comparable(row.costPerOrder?.toFixed(2))}</p>
      <footer>{row.customerIds.slice(0,3).map((id,i)=><Link key={id} href={`/customers/${id}`}>客户记录 {i+1} ↗</Link>)}
        {row.orderIds.slice(0,3).map((id,i)=><Link key={id} href={`/orders/detail/${encodeURIComponent(id)}`}>订单 {i+1} ↗</Link>)}</footer>
    </article>)}
  </div> : <EmptyState title="暂无可追溯数据" description="同步 Meta 广告并补齐历史留资身份后，将显示真实广告与客户关联。未接入数据不按零花费计算。"/>}</Card>
  <Card><p>{r.definitions.cohort}。{r.definitions.costPerOrder}。{r.definitions.creative}。</p><p>共 {r.current.total} 个广告/币种组合，第 {r.query.page} 页。</p><Paging q={r.query} total={r.current.total} period={period}/></Card>
</>;}
async function Conversations({input,user,period={}}:Props){const r=await conversationAnalytics(input,user);return <Card><p>本期会话客户 {r.summary.customers} · 已联系 {r.summary.contacted} · 已回复 {r.summary.replied} · 尚无回复 {r.summary.noReply} · 待销售回复 {r.summary.waiting} · AI 跟进建议已逾期 {r.summary.overdue}</p><p>历史首次联系至首次回复平均 {value(r.summary.averageFirstReplyMinutes?.toFixed(1))} 分钟（{r.summary.responseSamples} 位有完整时间的客户；不将未知时间计作零）。</p>{r.rows.length?<><p>本期有消息的已绑定会话 {r.total} 个。未绑定消息在数据质量与待认领中处理。</p><Table caption="WhatsApp 会话及分析" headings={['客户','同步来源 / 匹配','最后消息 / 同步','待回复','质量 / 意向','下一步建议']}>{r.rows.map(row=><tr key={row.id}><td><Link href={`/customers/${row.contact.customerId}`}>{row.contact.customer?.name}</Link></td><td>{row.contact.provider} / {row.contact.status}</td><td>{row.lastMessageAt?.toISOString()}<br/>{row.lastSyncedAt?.toISOString()}</td><td>{row.waitingForReply?'待回复':'—'}</td><td>{row.analysis?.quality||'—'} / {row.analysis?.intent||'—'}</td><td>{row.analysis?.nextAction||'等待分析'}</td></tr>)}</Table><Paging q={r.query} total={r.total} period={period}/></>:<EmptyState title="暂无已绑定会话" description="可使用现有本地同步助手或 Cloud API/BSP；陌生号码不会自动创建客户。"/>}</Card>;}
async function Loss({input,user}:Props){const r=await lossReasonAnalytics(input,user);return <Card><p>{r.definition}。本期分析客户 {r.analyzedCustomers} 位。</p>{r.analyzedCustomers?<Table caption="AI 与人工原因分别统计" headings={['原因','AI 建议','人工确认','最终值']}>{r.rows.map(row=><tr key={row.reason}><td>{row.reason}</td><td>{row.ai}</td><td>{row.human}</td><td>{row.final}</td></tr>)}</Table>:<EmptyState title="暂无原因分析" description="接入 AI 并处理增量消息后显示，销售可人工修正，原始对话始终保留。"/>}</Card>;}
async function Quality({input,user}:Props){const r=await identityDataQuality(input,user);return <>
  <IdentityRepairPanel admin={user.role==='ADMIN'}/>
  <Card><p>Meta Lead <Badge>{r.leadState}</Badge> · Meta Ads <Badge tone="warning">{r.metaState}</Badge> · AI <Badge>{r.aiStatus}</Badge> · 广告反馈 <Badge>{r.feedbackStatus}</Badge></p>
  <Table caption="身份链缺口" headings={['检查项','实际数量']}>{[['客户',r.customers],['尚未建立标准手机号',r.missingPhones],['留资历史 / 统一账本',`${r.leadCoverage.submissions} / ${r.leadCoverage.ledger}`],['消息缺少会话关联',r.missingConversations],['订单未建立归因快照',r.ordersMissingAttribution],['订单来源未知',r.ordersUnattributed],['留资待认领',value(r.unmatchedLeads)],['Meta 失败留资',value(r.failedMetaEvents)],['消息待认领',r.pendingMessages],['号码冲突消息',r.ambiguousMessages],['重复号码组（最多显示 100）',r.duplicatePhoneGroups],['未知历史素材',r.missingCreative],['AI 待分析 / 失败',`${r.analysisPending} / ${r.analysisFailures}`]].map(([name,n])=><tr key={name}><td>{name}</td><td>{n}</td></tr>)}</Table><p>缺口会持续显示，不能用姓名或尾号补猜。管理员可通过幂等补齐接口 dry-run → 分页提交，已有订单快照不会被覆盖。</p></Card>
  <Card>{r.leadErrors.length>0&&<Table caption="失败的 Meta 留资" headings={['Lead ID','错误','接收时间']}>{r.leadErrors.map(e=><tr key={e.leadgenId}><td>{e.leadgenId}</td><td>{e.error}</td><td>{e.createdAt.toISOString()}</td></tr>)}</Table>}{r.runs.length?<Table caption="同步执行记录" headings={['供应商 / 任务','状态','成功 / 失败','时间','错误']}>{r.runs.map(run=><tr key={run.id}><td>{run.provider} / {run.jobType}</td><td>{run.status}</td><td>{run.succeeded} / {run.failed}</td><td>{run.startedAt.toISOString()}</td><td>{run.error||'—'}</td></tr>)}</Table>:<EmptyState title="暂无新增同步记录" description="历史 Meta/WhatsApp 同步日志仍保留在原设置页。"/>}</Card>
</>;}
function Paging({q,total,period={}}:{q:ReturnType<typeof analyticsQuery.parse>;total:number;period?:Record<string,string>}){
  // Keeps the shared period parameters instead of the resolved dates, so the period picker stays on the same choice.
  const link=(page:number)=>`?${new URLSearchParams([...Object.entries(period),...Object.entries({...q,page}).filter(([key,v])=>v!==undefined&&!(Object.keys(period).length&&['preset','from','to'].includes(key))).map(([key,v])=>[key,String(v)])])}`;return <nav aria-label="分析分页" className="bos-actions">{q.page>1&&<Link href={link(q.page-1)}>上一页</Link>}{q.page*50<total&&<Link href={link(q.page+1)}>下一页</Link>}</nav>;}
