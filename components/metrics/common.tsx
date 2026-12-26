'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { CrmPanel } from '@/components/crm-panel';
import { WEEKDAYS } from '@/lib/entry-time';
import type { ReactNode } from 'react';
import './metrics.css';

export function reportLink(path: string, q: object, patch: Record<string, unknown> = {}, anchor = '') {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...q, page: 1, ...patch } as Record<string, unknown>)) {
    if (value === null || value === undefined || value === '' || (key === 'page' && value === 1)) continue;
    params.set(key, String(value));
  }
  return path + (params.size ? '?' + params.toString() : '') + (anchor ? '#' + anchor : '');
}
export const percent = (n: number | null) => (n === null ? '暂无数据' : n + '%');
export const rateText = (f: { numerator: number; denominator: number; rate: number | null }) =>
  f.denominator ? f.numerator + '/' + f.denominator + ' · ' + percent(f.rate) : '暂无数据';
export function minutes(n: number | null | undefined) {
  if (n == null) return '—';
  if (n === 0) return '0 分';
  if (n < 1) return '不足 1 分';
  if (n < 60) return Math.round(n) + ' 分';
  if (n < 1440) return (n / 60).toFixed(1) + ' 小时';
  return (n / 1440).toFixed(1) + ' 天';
}
export const hourLabel = (hour: number) => String(hour).padStart(2, '0') + ':00';
export const slotName = (k: number) => (k < 0 ? '时区未确认' : WEEKDAYS[Math.floor(k / 24)] + ' ' + hourLabel(k % 24));
export function ReportLink({
  href,
  active,
  children,
  anchor = false,
  title,
}: {
  href: string;
  active?: boolean;
  children: ReactNode;
  anchor?: boolean;
  title?: string;
}) {
  return (
    <Link prefetch={false} href={href} title={title} scroll={anchor} aria-current={active ? 'page' : undefined}>
      {children}
    </Link>
  );
}
export function PeriodLinks({ link, range }: { link: (n: string) => string; range: string }) {
  return (
    <nav className="mr-tabs" aria-label="查询期间">
      {['7', '30', '90'].map((d) => (
        <ReportLink key={d} active={range === d} href={link(d)}>
          近 {d} 天
        </ReportLink>
      ))}
    </nav>
  );
}

export function MetricPerson({
  id,
  close,
  tz,
  ids,
  admin = true,
}: {
  id: string;
  close: () => void;
  tz: string;
  ids?: string[];
  admin?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    root.showModal();
    return () => {
      root.close();
    };
  }, []);
  return (
    <dialog
      className="mr-person"
      aria-label="客户资料"
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <aside className="v-drawer">
        <CrmPanel
          key={id}
          id={id}
          admin={admin}
          tz={tz}
          onClose={close}
          onChanged={() => router.refresh()}
          more={ids?.length ? <small>当前列表第 {ids.indexOf(id) + 1} 位</small> : undefined}
        />
      </aside>
    </dialog>
  );
}

export type HeatCell = {
  detail?: string;
  unready?: string;
  key: number;
  label: string;
  value: number;
  hint: string;
  colored: boolean;
  href: string;
  active?: boolean;
};
export function Heat({ cells, label }: { cells: HeatCell[]; label: string }) {
  const highest = cells.reduce((prev, current) => (current.colored ? Math.max(prev, current.value) : prev), 1);
  const map = new Map(cells.map((c) => [c.key, c]));
  return (
    <div
      className={'mr-heat' + (cells.some((c) => c.detail) ? ' mr-heat-outcomes' : '')}
      tabIndex={0}
      role="region"
      aria-label={label + '，可横向滚动'}
    >
      <table>
        <caption className="bos-sr-only">{label}</caption>
        <thead>
          <tr>
            <th scope="col">时间</th>
            {Array.from({ length: 24 }, (_, h) => (
              <th key={h} scope="col">
                {String(h).padStart(2, '0')}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {WEEKDAYS.map((day, w) => (
            <tr key={day}>
              <th scope="row">{day}</th>
              {Array.from({ length: 24 }, (_, h) => {
                const c = map.get(w * 24 + h);
                const shade = c?.colored ? Math.max(1, Math.ceil((c.value / highest) * 5)) : 0;
                return (
                  <td key={h} data-shade={shade} aria-label={c ? undefined : '此时段暂无数据'}>
                    {c ? (
                      <Link
                        href={c.href}
                        prefetch={false}
                        aria-current={c.active ? 'true' : undefined}
                        aria-label={c.hint}
                        title={c.hint}
                      >
                        {c.label}
                        {c.detail && <small>{c.detail}</small>}
                        {c.unready && <small>{c.unready}</small>}
                      </Link>
                    ) : (
                      <span aria-hidden="true">·</span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function Pagination({ page, pages, link }: { page: number; pages: number; link: (page: number) => string }) {
  return pages > 1 ? (
    <nav className="mr-pager" aria-label="明细翻页">
      {page > 1 && (
        <ReportLink href={link(page - 1)} anchor>
          上一页
        </ReportLink>
      )}
      <small>
        第 {page} / {pages} 页
      </small>
      {page < pages && (
        <ReportLink href={link(page + 1)} anchor>
          下一页
        </ReportLink>
      )}
    </nav>
  ) : null;
}
