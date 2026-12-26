'use client';
import Link from 'next/link';
import { api } from '@/lib/client';
import './sales-pages.css';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import {
  salesItem,
  salesLabels,
  salesLocation,
  validatedLocation,
  type SalesLocation,
  type SalesItem,
} from '@/lib/sales-navigation';

type Entry = SalesLocation & SalesItem;
const key = (actor: string) => 'crm:sales-return:' + actor;
function remembered(actor: string): Entry[] {
  try {
    const items = JSON.parse(sessionStorage.getItem(key(actor)) || '[]');
    return Array.isArray(items)
      ? items.slice(0, 40).flatMap((v) => {
          const hit = validatedLocation(v);
          return hit ? [{ ...hit, type: v.type, id: v.id }] : [];
        })
      : [];
  } catch {
    return [];
  }
}
const container = () =>
  document.querySelector<HTMLElement>('main.bos-main,main.bos-content,.bos-content') || document.scrollingElement;
function remember(actor: string, item: SalesItem, location: SalesLocation) {
  try {
    const keep = remembered(actor).filter((r) => r.id !== item.id || r.type !== item.type || r.kind !== location.kind);
    sessionStorage.setItem(key(actor), JSON.stringify([{ ...location, ...item }, ...keep].slice(0, 40)));
  } catch {
    /* Navigation remains available with storage disabled. */
  }
}

/** Listen only to an explicit activation of an existing internal sales link. */
export function SalesHistory({ actor }: { actor: string }) {
  const path = usePathname(),
    params = useSearchParams();
  useEffect(() => {
    const click = (e: MouseEvent) => {
      const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
      if (
        !(link instanceof HTMLAnchorElement) ||
        link.target === '_blank' ||
        link.origin !== location.origin ||
        e.button !== 0 ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey
      )
        return;
      const target = new URL(link.href);
      if (link.hasAttribute('data-sales-return')) {
        const record = validatedLocation({
          at: Date.now(),
          kind: link.dataset.salesReturn,
          path: target.pathname + target.search,
          top: Number(link.dataset.top),
        });
        if (record)
          try {
            sessionStorage.setItem(key(actor) + ':restore', JSON.stringify(record));
          } catch {}
        return;
      }
      const item = salesItem(target);
      if (!item) return;
      const source = salesLocation(new URL(location.href), container()?.scrollTop || window.scrollY);
      if (!source) return;
      if (source.kind === 'chat') {
        const customer = new URL(source.path, location.origin).searchParams.get('customer');
        if (customer && item.type === 'customer' && customer !== item.id) return;
      }
      remember(actor, item, source);
    };
    document.addEventListener('click', click, true);
    return () => document.removeEventListener('click', click, true);
  }, [actor]);
  useEffect(() => {
    let timer = 0;
    try {
      const k = key(actor) + ':restore';
      const row = validatedLocation(JSON.parse(sessionStorage.getItem(k) || 'null'));
      if (!row || Date.now() - row.at > 15000 || row.path !== location.pathname + location.search) return;
      sessionStorage.removeItem(k);
      if (!row.top || row.kind === 'chat') return;
      let n = 0;
      const apply = () => {
        const box = container();
        if (!box || box.scrollHeight < box.clientHeight + row.top) {
          if (n++ < 12) timer = window.setTimeout(apply, 75);
        }
        if (box) box.scrollTop = row.top;
      };
      timer = window.setTimeout(apply, 0);
    } catch {
      /* optional position restoration */
    }
    return () => window.clearTimeout(timer);
  }, [actor, path, params]);
  return null;
}

export function SalesReturn({
  actor,
  admin,
  customerId,
  quoteId,
  orderId,
  productId,
}: {
  actor: string;
  admin: boolean;
  customerId?: string;
  quoteId?: string;
  orderId?: string;
  productId?: string;
}) {
  const [items, setItems] = useState<SalesLocation[]>([]);
  useEffect(() => {
    const ids = { customer: customerId, quote: quoteId, order: orderId, product: productId };
    const found = remembered(actor).filter(
      (v) => !!v.id && ids[v.type] === v.id && (admin || !['ad', 'analytics'].includes(v.kind)),
    );
    const unique = found
      .filter((r, i) => found.findIndex((v) => v.kind === r.kind) === i)
      .map(({ kind, path, at, top }) => ({ kind, path, at, top }));
    const history = unique.filter((r) => !['ad', 'chat', 'analytics'].includes(r.kind));
    const origins = unique.filter((r) => ['ad', 'chat', 'analytics'].includes(r.kind));
    let active = true;
    setItems(history);
    if (customerId && origins.length)
      void api<SalesLocation[]>('crm/sales-return', 'POST', { customerId, items: origins })
        .then((valid) => {
          if (active) setItems([...valid, ...history]);
        })
        .catch(() => {
          /* keep only non-sensitive navigation */
        });
    const timeout = window.setTimeout(
      () => {
        if (active) setItems([]);
      },
      Math.max(50, Math.min(1800000, ...unique.map((r) => r.at + 1800000 - Date.now()))),
    );
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [actor, admin, customerId, quoteId, orderId, productId]);
  if (!items.length) return null;
  return (
    <nav className="sales-returns" aria-label="返回原位置">
      {items.map((row) => (
        <Link key={row.kind} href={row.path} data-sales-return={row.kind} data-top={row.top}>
          <ArrowLeft size={14} aria-hidden />
          {salesLabels[row.kind]}
        </Link>
      ))}
    </nav>
  );
}
