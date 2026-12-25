'use client';
import { useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import type { Customer } from '@/lib/types';
import { KANBAN_REASON_STAGES, KANBAN_STAGES, type KanbanStage } from '@/lib/bos-kanban';
import { api } from '@/lib/client';
import { StageCell, WorkTags, waiting } from './customer-table';
import { Download } from 'lucide-react';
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
      delete filter.board;
      filter.group = path.endsWith('legacy') ? 'legacy' : 'current';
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
  changed,
}: {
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
      <small>当前页 · 拖动客户卡片或选择阶段</small>
      {error && <p role="alert">{error}</p>}
      <div className="v-board">
        {KANBAN_STAGES.map(({ key, label }) => {
          const cards = rows.filter((c) => c.stage === key);
          return (
            <section
              key={key}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void move(e.dataTransfer.getData('text/plain'), key);
              }}
            >
              <h4>
                {label}　{cards.length}
              </h4>
              {cards.map((c) => (
                <article
                  key={c.id}
                  draggable={!busy}
                  onDragStart={(e) => e.dataTransfer.setData('text/plain', c.id)}
                >
                  <button onClick={() => open(c)}>{c.name} ↗</button>
                  <small>{c.companyName || c.country}</small>
                  <WorkTags work={c.work} /> {waiting(c.work)}
                  <StageCell c={c} onChanged={changed} />
                </article>
              ))}
            </section>
          );
        })}
      </div>
    </>
  );
}
