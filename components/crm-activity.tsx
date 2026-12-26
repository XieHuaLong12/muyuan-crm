'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api, dateTimeText } from '@/lib/client';
import type { SalesActivity } from '@/services/crm-activity-service';

const groups = { all: '全部', lead: '来源与询盘', chat: '对话', work: '跟进与阶段', sale: '报价与成交' };
export function CrmActivity({ id, tz, refresh }: { id: string; tz: string; refresh: number }) {
  const [group, choose] = useState('all');
  const [past, move] = useState<string[]>([]);
  const [data, setData] = useState<SalesActivity>();
  const [error, fail] = useState('');
  const [retry, again] = useState(0);
  const cursor = past.at(-1);
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ customerId: id, category: group, ...(cursor ? { cursor } : {}) });
    fail('');
    setData(undefined);
    api<SalesActivity>('crm/activity?' + query)
      .then((r) => {
        if (active) setData(r);
      })
      .catch((e) => {
        if (active) fail(e.message);
      });
    return () => {
      active = false;
    };
  }, [id, group, cursor, retry, refresh]);
  return (
    <section className="crm-story">
      <div className="v-line">
        <h4>销售时间线</h4>
        <select
          aria-label="选择记录类型"
          value={group}
          onChange={(e) => {
            move([]);
            choose(e.target.value);
          }}
        >
          {Object.entries(groups).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {error && (
        <p role="alert">
          {error} <button onClick={() => again((n) => n + 1)}>重试</button>
        </p>
      )}
      {!data && !error && <p role="status">正在整理记录…</p>}
      {data && !data.rows.length && <p>没有这类记录</p>}
      {data?.rows.map((row) => (
        <article className="v-event" dir="ltr" key={row.source + row.id}>
          <small>{dateTimeText(row.at, tz)}</small>
          <strong>{row.title}</strong>
          {row.text.length > 180 ? (
            <details>
              <summary>{row.text.slice(0, 130)}…</summary>
              <p dir="auto">{row.text}</p>
            </details>
          ) : (
            <p dir="auto">{row.text}</p>
          )}
          {row.href && <Link href={row.href}>查看原记录 ↗</Link>}
          {row.detail && <small>{row.detail}</small>}
        </article>
      ))}
      {(!!data?.next || past.length > 0) && (
        <div className="v-line">
          <button disabled={!past.length} onClick={() => move((p) => p.slice(0, -1))}>
            较新
          </button>
          <small>第 {past.length + 1} 页</small>
          <button
            disabled={!data?.next}
            onClick={() => {
              if (data?.next) move((p) => [...p, data.next!]);
            }}
          >
            较早
          </button>
        </div>
      )}
    </section>
  );
}
