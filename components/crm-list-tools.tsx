'use client';
import { useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import type { Customer, CustomerPage } from '@/lib/types';
import { KANBAN_REASON_STAGES, KANBAN_STAGES, type KanbanStage } from '@/lib/bos-kanban';
import { api } from '@/lib/client';
import { StageCell, WorkTags, waiting, RevisitReason,initials } from './customer-table';
import { Download,ArrowUpRight } from 'lucide-react';
export function csvFile(name: string, rows: unknown[][]) {
  const csv = rows
    .map((row) =>
      row
        .map((v) => {
          const s = String(v ?? '');
          return '"' + (/^\s*[=+@\-\d]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
        })
        .join(','),
    )
    .join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  a.download = name + '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
export function ExportList({ selected, rows, q }: { selected: Customer[]; rows: Customer[]; q: string }) {
  const params = useSearchParams(),
    path = usePathname();
  const [mode, set] = useState('page'),
    [busy, wait] = useState(false);
  async function save() {
    if (
      !confirm(
        '导出' +
          ({ page: '本页', selected: '已选', all: '全部匹配' } as Record<string, string>)[mode] +
          '客户的联系方式？请妥善保管。',
      )
    )
      return;
    wait(true);
    try {
      const filter = Object.fromEntries(params);
      for(const k of Object.keys(filter))if(k.startsWith('column_')||['board','new','import'].includes(k))delete filter[k];
      filter.group = path.endsWith('legacy') ? 'legacy' : filter.group==='all'?'all':'current';
      filter.q = q;
      const targets = (mode === 'selected' ? selected : mode === 'page' ? rows : []).map((c) => ({
        id: c.id,
        version: c.updatedAt,
      }));
      const data = await api<Customer[]>('crm/export', 'POST', { filter, mode, targets });
      csvFile('客户名单', [
        ['编号', '客户', '公司', '国家', '电话', 'WhatsApp', '邮箱', '阶段'],
        ...data.map((c) => [c.id, c.name, c.companyName, c.country, c.phone, c.whatsapp, c.email, c.stage]),
      ]);
    } catch (e) {
      alert((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="v-line">
      <select aria-label="导出范围" value={mode} onChange={(e) => set(e.target.value)}>
        <option value="page">本页</option>
        <option value="selected">已选</option>
        <option value="all">全部匹配</option>
      </select>
      <button onClick={save} disabled={busy || (mode === 'selected' && !selected.length)}>
        <Download size={14} />
        导出
      </button>
    </div>
  );
}
export function WorkBoard({
  rows,
  open,
  changed,board,onPage,
}: {
  board:NonNullable<CustomerPage['board']>;
  onPage:(key:string,page:number)=>void;
  rows: Customer[];
  open: (c: Customer) => void;
  changed: (s: string) => void;
}) {
  const [error, fail] = useState(''),
    [busy, pending] = useState(false);
  async function move(id: string, toStage: KanbanStage) {
    const c = rows.find((c) => c.id === id);
    if (!c || c.stage === toStage || busy) return;
    if (c.stage === 'WON' || toStage === 'WON' || c.deals?.length) {
      fail('请进入客户档案办理成交或作废，不能通过拖动变更成交');
      open(c);
      return;
    }
    const reason = KANBAN_REASON_STAGES.includes(toStage) ? prompt('填写阶段变化原因') : '';
    if (reason === null) return;
    pending(true);
    fail('');
    try {
      await api('bos/crm-stage', 'PATCH', { customerId: id, fromStage: c.stage, toStage, reason });
      changed('销售阶段已更新');
    } catch (e) {
      fail((e as Error).message);
    } finally {
      pending(false);
    }
  }
  return (
    <>
      <small className="sales-board-summary">全部匹配 {board.columns.reduce((sum,col)=>sum+col.total,0)} 位客户 · 每列 {board.size} 人，拖动卡片或选择阶段</small>
      {error && <p role="alert">{error}</p>}
      <div className="v-board">
        {board.columns.map(({ key, label, page,pages,total }) => {
          const cards = rows.filter((c) => c.stage === key);
          return (
            <section
              key={key}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const target=KANBAN_STAGES.find(s=>s.key===key);
                if(target)void move(e.dataTransfer.getData('text/plain'), target.key);
              }}
            >
              <h4>{label}<span>{total}</span></h4>
              {pages>1&&<div className="sales-board-nav">
                <button type="button" disabled={page<=1} aria-label={label+'上一页'} onClick={()=>onPage(key,page-1)}>‹</button>
                <small>{page} / {pages}</small>
                <button type="button" disabled={page>=pages} aria-label={label+'下一页'} onClick={()=>onPage(key,page+1)}>›</button>
              </div>}
              {!total&&<small>此阶段暂无客户</small>}
              {cards.map((c) => (
                <article
                  key={c.id}
                  draggable={!busy}
                  onDragStart={(e) => e.dataTransfer.setData('text/plain', c.id)}
                >
                  <button className="sales-board-person" data-row-id={c.id} onClick={() => open(c)}>
                    <span aria-hidden>{initials(c.remarkName||c.name)}</span><strong>{c.remarkName||c.name}</strong>
                    <ArrowUpRight size={14} aria-hidden/>
                  </button>
                  <RevisitReason customer={c}/>
                  <small>{[c.companyName,c.country].filter(Boolean).join(' · ')||'独立联系人'}</small>
                  {(c.productInterest||c.productModel)&&<p>{[c.productInterest,c.productModel].filter(Boolean).join(' · ')}</p>}
                  {(c.work?.contact||c.work?.reply||c.work?.follow)?<div className="sales-board-work">
                    <WorkTags work={c.work} /> {c.work?.timing&&waiting(c.work)}
                  </div>:null}
                  <div className="sales-board-foot"><StageCell c={c} onChanged={changed} /><small>{c.pendingAssignment?'待分配':c.owner.name}</small></div>
                </article>
              ))}
            </section>
          );
        })}
      </div>
    </>
  );
}
