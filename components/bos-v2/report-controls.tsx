'use client';
import { useState, useRef, useEffect } from 'react';
import { CalendarDays, ChevronDown, Check } from 'lucide-react';
import { Button, Input } from '@/components/ui/bos';
import { rangeLabels, reportRanges, type ReportQuery, type ReportRange } from '@/lib/report-contract';
import type { ReportAi } from '@/services/report-ai';
import type { AdminReport } from '@/services/admin-report-service';

export type SwitchQuery = (patch: Partial<ReportQuery>) => void;
export type PickerProps = {
  data: Pick<AdminReport, 'today' | 'query'> & {
    current: Pick<AdminReport['current'], 'startKey' | 'endKey'>;
  };
  change: SwitchQuery;
};
export function Popover({
  label,
  children,
  className = '',
  name,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  name: string;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const outside = (e: Event) => {
      if (ref.current && !ref.current.contains(e.target as Node)) ref.current.open = false;
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && ref.current?.open) {
        ref.current.open = false;
        ref.current.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', esc);
    };
  }, []);
  return (
    <details className={'rp-pop ' + className} ref={ref}>
      <summary aria-label={name}>{label}</summary>
      <div
        className="rp-options"
        onClick={(e) => {
          if (
            (e.target as HTMLElement).closest('button:not([type=submit]):not([data-stay])') &&
            ref.current
          ) {
            ref.current.open = false;
            ref.current.querySelector('summary')?.focus({ preventScroll: true });
          }
        }}
      >
        {children}
      </div>
    </details>
  );
}
export function ReportPicker({ data: d, change }: PickerProps) {
  const [custom, setCustom] = useState(d.query.range === 'custom'),
    [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const item = (id: ReportRange) => (
    <button
      key={id}
      type="button"
      data-stay={id === 'custom' || undefined}
      aria-current={id === d.query.range ? 'true' : undefined}
      onClick={() => {
        if (id === 'custom') {
          setCustom(!custom);
          return;
        }
        change({ range: id, compare: 'previous', startDate: undefined, endDate: undefined });
      }}
    >
      {rangeLabels[id]}
      {d.query.range === id && <Check size={14} />}
    </button>
  );
  return (
    <Popover
      name="选择报告日期"
      className="rp-date"
      label={
        <>
          <CalendarDays size={15} />
          {rangeLabels[d.query.range]}
          <ChevronDown size={13} />
        </>
      }
    >
      <div className="rp-dates">{reportRanges.slice(0, 6).map(item)}</div>
      <button type="button" data-stay aria-expanded={more} onClick={() => setMore(!more)}>
        更多日期
        <ChevronDown size={13} />
      </button>
      {more && <div className="rp-dates">{reportRanges.slice(6).map(item)}</div>}
      {custom && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget),
              startDate = String(fd.get('startDate')),
              endDate = String(fd.get('endDate'));
            if (startDate > endDate || Date.parse(endDate) - Date.parse(startDate) > 365 * 86400000) {
              setError('请按先后顺序选择日期，最多 366 天');
              return;
            }
            const menu = e.currentTarget.closest('details');
            if (menu) menu.open = false;
            change({
              range: 'custom',
              startDate,
              endDate,
              compare: fd.get('compare') === 'year' ? 'year' : 'previous',
            });
          }}
        >
          <label>
            开始日期
            <Input name="startDate" type="date" defaultValue={d.current.startKey} required max={d.today} />
          </label>
          <label>
            结束日期
            <Input name="endDate" type="date" defaultValue={d.current.endKey} required max={d.today} />
          </label>
          <label>
            比较对象
            <select name="compare" defaultValue={d.query.compare}>
              <option value="previous">前一等长区间</option>
              <option value="year">去年同期</option>
            </select>
          </label>
          {error && <span role="alert">{error}</span>}
          <Button type="submit" variant="primary">
            应用日期
          </Button>
        </form>
      )}
    </Popover>
  );
}
export type Panel = {
  kind:
    | 'full'
    | 'deals'
    | 'cost'
    | 'pinned'
    | 'morning'
    | 'facts'
    | 'findings'
    | 'table'
    | 'market'
    | 'demand'
    | 'point'
    | 'funnel'
    | 'generate';
  id?: string;
  index?: number;
};
export type OpenPanel = (panel: Panel) => void;
export function reportTime(value: string, timezone: string, full = false) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone,
    ...(full ? { year: 'numeric' } : {}),
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(value));
}
export function rangeText(d: AdminReport['period']) {
  const [first, from] = d.start.split(' '),
    [last, to] = d.end.split(' ');
  const short = (v: string) => v.replaceAll('-', '/');
  return (
    short(first) +
    (from === '00:00' ? '' : ' ' + from) +
    (first === last ? '' : ' – ' + short(first.slice(0, 4) === last.slice(0, 4) ? last.slice(5) : last)) +
    (to === '24:00' ? '' : ' ' + to)
  );
}
export function reportSummary(d: AdminReport, ai: ReportAi) {
  const real = ai.status === 'ready' && ai.reportId === d.id;
  const byId = (id: string) => d.evidence.find((e) => e.id === id);
  const main = real ? byId(ai.headlineId) : d.evidence[0];
  const lines = [...new Set(real ? ai.evidenceIds.map(byId) : [main, byId('lag') || byId('quality')])].filter(
    (e) => e != null,
  );
  return { real, main, lines };
}
