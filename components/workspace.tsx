'use client';
import { useCallback, useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Plus } from 'lucide-react';
import { api } from '@/lib/client';
import { Bootstrap, Customer, Deal, Target as TargetType } from '@/lib/types';
import type { CustomerColumnKey } from '@/lib/customer-columns';
import type { CustomerGroup } from '@/lib/customer-group';
import type { TargetProgress } from '@/services/target-service';
import { CustomerForm, FollowForm, DealForm, AssignDialog, ReasonDialog } from './forms';
import { CustomerList, rememberedListUrl } from './customer-list';
import { CustomerDetail } from './customer-detail';
import { Targets, Settings, Integrations } from './management';
import { GrowthWorkspace } from './crm-growth';
import { Dialog } from './ui/dialog';
import { Header } from './ui/bos';
import {WorkSettings} from './crm-settings';
import { SmartImport } from './smart-import';

type Page = 'customers' | 'targets' | 'settings' | 'integrations' | 'lead-intake';

/** Shared customer and settings workflows. The application shell owns navigation and the only main landmark. */
export function Workspace({ initialBoot, pageOverride: page, customerColumns, customerGroup = 'current' }: {
  initialBoot: Bootstrap; pageOverride: Page; customerColumns?: CustomerColumnKey[]; customerGroup?: CustomerGroup;
}) {
  const pathname = usePathname(), router = useRouter();
  // /customers/legacy is the 旧客户 list, not a customer profile.
  const customerId = page === 'customers' && customerGroup === 'current' ? pathname.split('/')[2] : undefined;
  const [boot, setBoot] = useState<Bootstrap>(initialBoot);
  const [detail, setDetail] = useState<Customer>();
  const [targets, setTargets] = useState<TargetType[]>([]), [annual, setAnnual] = useState<TargetProgress>();
  const [year, setYear] = useState(new Date().getFullYear());
  const [revision, setRevision] = useState(0), [error, setError] = useState(''), [loading, setLoading] = useState(true), [toast, setToast] = useState('');
  const [edit, setEdit] = useState<Customer | null | undefined>(), [follow, setFollow] = useState<Customer>();
  const [deal, setDeal] = useState<{ customer: Customer; deal?: Deal }>();
  const [dialog, setDialog] = useState<'remove' | 'assign' | 'import' | null>(null);
  const [voiding, setVoiding] = useState<Deal>();
  const [analyzingAi, setAnalyzingAi] = useState(false);
  const [backHref, setBackHref] = useState('/customers');

  const params = useSearchParams();
  useEffect(() => {
    if (page!=='customers' || customerId) return;
    const url = new URL(window.location.href);
    if (params.get('new')==='1') setEdit(null);
    else if (params.get('import')==='1' && boot.user.role==='ADMIN') setDialog('import');
    else return;
    url.searchParams.delete('new');
    url.searchParams.delete('import');
    window.history.replaceState(window.history.state,'',url.pathname+url.search+url.hash);
  }, [page, customerId, params, boot.user.role]);
  useEffect(() => { setBackHref(rememberedListUrl(boot.user.id)); }, [customerId,boot.user.id]);
  useEffect(() => {
    if ((page === 'customers' && !customerId) || page === 'settings' || page === 'integrations' || page === 'lead-intake') { setLoading(false); return; }
    let cancelled = false;
    setLoading(true); setError('');
    (async () => {
      try {
        if (page === 'customers' && customerId) {
          const d = await api<Customer>(`customers/${customerId}`);
          if (!cancelled) setDetail(d);
        } else if (page === 'targets') {
          const [t, a] = await Promise.all([
            api<TargetType[]>(`targets?year=${year}`),
            api<TargetProgress>(`target-progress?year=${year}&currency=${boot.settings.currency}`),
          ]);
          if (!cancelled) { setTargets(t); setAnnual(a); }
        }
      } catch (e) {
        if (!cancelled) { setDetail(undefined); setError((e as Error).message); }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [boot, page, customerId, year, revision]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  const saved = useCallback((message = '已保存，数据已更新') => {
    setEdit(undefined); setFollow(undefined); setDeal(undefined); setDialog(null); setVoiding(undefined);
    setRevision(v => v + 1);
    setToast(message);
  }, []);

  const admin = boot.user.role === 'ADMIN';
  const tz = boot.settings.timezone;
  const heading = page === 'customers' && customerGroup === 'legacy'
    ? { title: '旧客户', description: '2026 年 10 月 1 日前的询盘。保留消息、报价和跟进，默认不催首联。' }
    : page === 'customers'
    ? { title: '客户管理', description: admin ? '核对客户、采购需求和下一步安排。' : '管理你负责的客户、采购需求和下一步安排。' }
    : page === 'targets' ? { title: '目标', description: '设置年度、月度和每周的销售目标，查看完成进度。' }
      : page === 'lead-intake' ? { title:'获客',description:'核对多渠道进线、客户归属和广告回传。' }
      : page === 'integrations' ? { title: '集成与接入', description: '表单询盘、Meta 广告与 WhatsApp 的接入状态和同步。' }
        : { title: '公司设置', description: '公司名称、默认货币与时区。' };

  return (
    <div className="v3-shell bos-embed"><div className="v3-content">
      <div className="v3-legacy">
        {!customerId && (
          <Header title={heading.title} description={heading.description} actions={page==='lead-intake'&&admin?<button className="primary" onClick={()=>setDialog('import')}>智能导入</button>:page === 'customers' && (
            <>
              <button className="primary" onClick={() => setEdit(null)}><Plus size={17} />新建客户</button>
              {admin&&<WorkSettings/>}
              {admin && <button onClick={() => setDialog('import')}>智能导入</button>}
            </>
          )} />
        )}
        {error && <div role="alert" className="error-banner">{error}<button onClick={() => setRevision(v => v + 1)}>重试</button></div>}
        {page === 'customers' && !customerId && <CustomerList boot={boot} revision={revision} group={customerGroup} initialColumns={customerColumns} onFollow={setFollow} onChanged={saved} />}
        {loading && ((customerId && detail?.id!==customerId) || page === 'targets') ? <div className="loading">正在加载数据…</div> : (
          <>
            {customerId && detail?.id===customerId && (
              <CustomerDetail key={detail.id} customer={detail} boot={boot} revision={revision} backHref={backHref}
                onEdit={() => setEdit(detail)} onFollow={() => setFollow(detail)} onDeal={() => setDeal({ customer: detail })}
                onEditDeal={d => setDeal({ customer: detail, deal: d })} onVoidDeal={setVoiding}
                onDelete={() => setDialog('remove')} onAssign={() => setDialog('assign')} onChanged={saved}
                analyzingAi={analyzingAi}
                onAnalyze={async () => {
                  try {
                    setAnalyzingAi(true); setError('');
                    await api(`customers/${detail.id}/analyze`, 'POST');
                    saved('AI 客户分析已更新');
                  } catch (e) { setError((e as Error).message); } finally { setAnalyzingAi(false); }
                }} />
            )}
            {page === 'targets' && <Targets targets={targets} boot={boot} year={year} onYear={setYear} onSaved={() => saved()} annual={annual} />}
            {page === 'integrations' && <Integrations boot={boot} />}
            {page==='lead-intake'&&admin&&<GrowthWorkspace timezone={tz} revision={revision} onImport={()=>setDialog('import')}/>}
            {page === 'settings' && <Settings boot={boot} onSaved={async () => { setBoot(await api<Bootstrap>('bootstrap')); saved(); }} />}
          </>
        )}
      </div>
      {dialog === 'import' && <SmartImport boot={boot} onClose={() => setDialog(null)} onSaved={()=>{setRevision(i=>i+1);setToast('导入完成，已刷新客户和进线记录');}} />}
      {edit !== undefined && (
        <CustomerForm customer={edit ?? undefined} boot={boot} onClose={() => setEdit(undefined)}
          onSaved={id => { saved(); if (!edit) router.push(`/customers/${id}`); }} />
      )}
      {follow && <FollowForm customer={follow} timezone={tz} onClose={() => setFollow(undefined)} onSaved={() => saved('跟进已记录')} />}
      {deal && <DealForm customer={deal.customer} deal={deal.deal} timezone={tz} onClose={() => setDeal(undefined)} onSaved={() => saved(deal.deal ? '成交已更正' : '成交已登记')} />}
      {dialog === 'assign' && detail && (
        <AssignDialog boot={boot} customers={[detail]} onClose={() => setDialog(null)} onAssigned={message => saved(message)} />
      )}
      {voiding && detail && (
        <ReasonDialog title={`作废成交 · ${voiding.orderNumber || '未填写订单号'}`} danger confirmText="确认作废" label="作废原因"
          description={<p>成交将从业绩统计中移除，关联订单变为「已取消」，广告平台不会再回传这笔购买。{detail.deals.length === 1 ? '客户会回到成交前的阶段。' : ''}操作会留下记录。</p>}
          onClose={() => setVoiding(undefined)}
          onConfirm={async reason => { await api(`customers/${detail.id}/deals/${voiding.id}/void`, 'POST', { reason }); saved('成交已作废'); }} />
      )}
      {dialog === 'remove' && detail && (
        <Dialog open onClose={() => setDialog(null)} title="删除客户">
          <p>确定删除 {detail.name}？客户将移入回收站并退出日常列表、任务与统计，可以在回收站恢复。</p>
          <div className="form-actions">
            <button onClick={() => setDialog(null)}>取消</button>
            <button className="danger" onClick={async () => {
              try { await api(`customers/${detail.id}`, 'DELETE'); setDialog(null); router.push(backHref); saved('已移入回收站'); }
              catch (e) { setError((e as Error).message); setDialog(null); }
            }}>确认删除</button>
          </div>
        </Dialog>
      )}
      {toast && <div className="toast" role="status">✓ {toast}</div>}
    </div></div>
  );
}
