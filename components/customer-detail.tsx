'use client';
import { useAssistantContext } from './assistant/context';
import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {SalesReturn} from './sales-history';
import { CrmPanel } from './crm-panel';
import Link from 'next/link';
import { IdentityTimeline } from '@/components/bos/IdentityTimeline';
import { isLegacyCustomer } from '@/lib/customer-group';
import { LeadHistory } from './lead-history';
import { Journey } from './insights/Journey';
import { Customer, Bootstrap, Deal } from '@/lib/types';
import { api, money, dateText } from '@/lib/client';
import { stages, followTypes } from '@/lib/constants';
import { Dialog } from './ui/dialog';
import { Field, Options, ReasonDialog } from './forms';

type FollowUp = NonNullable<Customer['followUps']>[number];
const ORDER_STATUS: Record<string, string> = { CANCELLED: '已取消' };

export function CustomerDetail({ customer: c, boot, backHref, revision, onEdit, onFollow, onDeal, onEditDeal, onVoidDeal, onDelete, onAssign, onChanged, onAnalyze, analyzingAi }: {
  customer: Customer; boot: Bootstrap; backHref: string;revision:number;
  onEdit: () => void; onFollow: () => void; onDeal: () => void; onEditDeal: (deal: Deal) => void; onVoidDeal: (deal: Deal) => void;
  onDelete: () => void; onAssign: () => void; onChanged: (message: string) => void;
  onAnalyze: () => void; analyzingAi: boolean;
}) {
  useAssistantContext({customerId:c.id,name:c.name});
  const tz = boot.settings.timezone;
  const admin = boot.user.role === 'ADMIN';
  const [editingFollow, setEditingFollow] = useState<FollowUp>();
  const [deletingFollow, setDeletingFollow] = useState<FollowUp>();
  const params=useSearchParams();
  const initialTab=params.get('tab')==='records'?'记录':params.get('tab')==='follow'?'跟进':params.get('tab')==='demand'?'需求':'概览';
  const won=c.deals.length>0||c.stage==='WON';
  const canAnalyze=boot.aiScenes?.customer_intelligence??boot.deepseekConfigured;
  return (<>
    <SalesReturn actor={boot.user.id} admin={admin} customerId={c.id}/>
    <Link className="back sales-return" href={backHref}>← 返回客户列表</Link>
    <CrmPanel key={c.id+initialTab+(params.get('submission')||'')} id={c.id}
      full admin={admin} tz={tz} revision={revision} initialTab={initialTab} onChanged={onChanged} onFollow={onFollow}
      headerActions={<div className="v-line sales-person-actions">
        {isLegacyCustomer(c)&&<span className="badge">旧客户</span>}
        {admin&&<button onClick={onAssign}>{c.pendingAssignment?'分配客户':'转交'}</button>}
        <button onClick={onEdit}>编辑基本资料</button>
        <Link href={'/products/quotes/new?customerId='+encodeURIComponent(c.id)}>新建报价</Link>
        <button className="primary" onClick={onDeal}>登记成交</button>
      </div>}
      evaluation={<>
        <div className="v-line">
          <span>预计订单 {money(c.estimatedOrderValue,c.currency)}</span>
          <span>已报 {money(c.quotedAmount,c.currency)}</span>
        </div>
        <div className="v-line">
          <strong>AI 客户分析</strong>
          <small>{c.aiLastAnalyzedAt?dateText(c.aiLastAnalyzedAt,tz):'尚未分析'}</small>
          <button onClick={onAnalyze} disabled={!canAnalyze||analyzingAi}>{analyzingAi?'正在分析…':canAnalyze?'更新分析':'暂未配置'}</button>
        </div>
            <dl>
              {[
                ['AI评分', c.aiLastAnalyzedAt ? `${c.aiScore ?? 0} / 100` : '—'],
                ['跟进优先级', c.aiPriority || '—'],
                ['采购意向', c.aiIntent || '—'],
                ['AI建议阶段', c.intelligence?.suggestedStage ? (stages[c.intelligence.suggestedStage as keyof typeof stages] ?? c.intelligence.suggestedStage) : '—'],
              ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
            <h3>客户摘要</h3>
            <p className="pre-wrap">{c.aiSummary || '尚无分析。请先核对客户资料与跟进记录。'}</p>
            <h3>下一步建议</h3>
            <p className="pre-wrap">{c.aiNextAction || '—'}</p>
            {c.aiReason && <><h3>判断依据</h3><p className="pre-wrap">{c.aiReason}</p></>}
            {c.aiRisk && <><h3>风险</h3><p className="pre-wrap">{c.aiRisk}</p></>}
      </>}
      followHistory={<>
                {c.followUps?.map(f => (
                  <div className="timeline" key={f.id}>
                    <div className="timeline-dot" />
                    <div>
                      <strong>{followTypes[f.type as keyof typeof followTypes]} <span className="muted">· {dateText(f.followUpAt, tz)}</span></strong>
                      <p className="pre-wrap">{f.content}</p>
                      <small className="muted">下次跟进：{dateText(f.nextFollowUpAt, tz)}</small>
                      {(admin || f.createdBy === boot.user.id) && (
                        <div className="actions">
                          <button className="text-button" onClick={() => setEditingFollow(f)}>更正内容</button>
                          {admin && <button className="text-button" onClick={() => setDeletingFollow(f)}>删除</button>}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
                {!c.followUps?.length && <div className="empty">暂无跟进记录</div>}
      </>}
      records={<>
        <details open={!!params.get('submission')}>
          <summary>原始表单与中文答案 · {c.submissions?.length||0}</summary>
          {c.submissions?.length?<LeadHistory submissions={c.submissions} tz={tz}/>:<p>暂无表单留资</p>}
        </details>
        <details open id="sales-orders">
          <summary>成交订单 · {c.deals.length} 笔</summary>
          <div className="v-line">
            {Array.from(new Set(c.deals.map(d=>d.currency))).map(unit=>
              <strong key={unit}>{money(c.deals.filter(d=>d.currency===unit).reduce((sum,d)=>sum+Number(d.dealAmount),0),unit)}</strong>)}
          </div>
                <div className="table-scroll">
                  <table>
                    <thead><tr><th>订单 / 日期</th><th>销售额</th><th>成本</th><th>毛利润</th><th>毛利率</th>{admin && <th>操作</th>}</tr></thead>
                    <tbody>
                      {c.deals.map(d => (
                        <tr key={d.id}>
                          <td>{d.orderNumber || '未填写订单号'}<small>{dateText(d.dealDate, tz)}{d.order ? <Link href={'/orders/detail/'+d.order.id}> · {d.order.orderNo}{ORDER_STATUS[d.order.status]||''}</Link> : null}</small></td>
                          <td>{money(d.dealAmount, d.currency)}</td>
                          <td>{money(d.productCost, d.currency)}</td>
                          <td>{money(d.grossProfit, d.currency)}</td>
                          <td>{(Number(d.grossMargin) * 100).toFixed(1)}%</td>
                          {admin && <td><button className="text-button" onClick={() => onEditDeal(d)}>修改</button> <button className="text-button" onClick={() => onVoidDeal(d)}>作废</button></td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!c.deals.length && <div className="empty">暂无成交订单</div>}
                </div>
        </details>
        <details><summary>进线与阶段用时</summary><Journey customerId={c.id} revision={revision}/></details>
        {admin&&<details><summary>归属核对与变更</summary>
          <IdentityTimeline key={c.id} customerId={c.id} timezone={tz}/>
          <Link href={'/communication?customer='+encodeURIComponent(c.id)}>已保存的沟通记录 ↗</Link>
        </details>}
      </>}
      dangerous={admin&&<details><summary>回收站</summary>
        {won?<p>有成交记录的客户不能删除。若录入有误，请在记录中更正。</p>:<button className="danger" onClick={onDelete}>移入回收站</button>}
      </details>}
    />
      {editingFollow && <FollowCorrection customerId={c.id} follow={editingFollow} onClose={() => setEditingFollow(undefined)} onSaved={() => { setEditingFollow(undefined); onChanged('跟进内容已更正'); }} />}
      {deletingFollow && (
        <ReasonDialog title="删除跟进记录" danger confirmText="确认删除" label="删除原因"
          description={<p>{dateText(deletingFollow.followUpAt, tz)} 的跟进将被删除，删除前的内容会保留在修改记录中。</p>}
          onClose={() => setDeletingFollow(undefined)}
          onConfirm={async reason => {
            await api(`customers/${c.id}/followups/${deletingFollow.id}`, 'DELETE', { reason });
            setDeletingFollow(undefined); onChanged('跟进记录已删除');
          }} />
      )}
    </>
  );
}

function FollowCorrection({ customerId, follow, onClose, onSaved }: { customerId: string; follow: FollowUp; onClose: () => void; onSaved: () => void }) {
  const [type, setType] = useState(follow.type), [content, setContent] = useState(follow.content);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  return (
    <Dialog open onClose={() => { if (!busy) onClose(); }} title="更正跟进内容">
      <form onSubmit={async e => {
        e.preventDefault(); setBusy(true); setError('');
        try { await api(`customers/${customerId}/followups/${follow.id}`, 'PATCH', { type, content }); onSaved(); }
        catch (err) { setError((err as Error).message); } finally { setBusy(false); }
      }}>
        <p className="muted">跟进时间是事实记录，不能修改；只更正方式和内容，原内容会保留在修改记录中。</p>
        <Field label="跟进方式"><select value={type} onChange={e => setType(e.target.value)}><Options items={followTypes} /></select></Field>
        <Field label="跟进内容 *"><textarea rows={5} value={content} onChange={e => setContent(e.target.value)} /></Field>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="form-actions">
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button className="primary" disabled={busy || !content.trim()}>{busy ? '保存中…' : '保存更正'}</button>
        </div>
      </form>
    </Dialog>
  );
}
