'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
const AssistantHost=dynamic(()=>import('@/components/assistant/assistant-host').then(m=>m.AssistantHost),{ssr:false});
import { usePathname, useSearchParams } from 'next/navigation';
import type { Bootstrap } from '@/lib/types';
import type { NotificationFeed } from '@/services/notification-service';
import { activeWorkspace } from '@/lib/role-workspace';
import { Sidebar } from '@/components/ui/Sidebar';
import { MobileNav } from '@/components/ui/MobileNav';
import { QuickCapture } from '@/components/ideas/QuickCapture';
import { Search } from '@/components/ui/bos';
import { LiveNotifications, NotificationControls } from '@/components/live-notifications';
import { InstallAppBanner } from '@/components/pwa';

// New leads must reach someone within minutes, so the feed refreshes every 20 seconds (every minute while the
// tab is in the background, where desktop notifications still fire). The full task sync is only a safety net
// (business events sync their own customer), so the browser asks for it at most every 15 minutes.
const VISIBLE_POLL_MS = 20_000, HIDDEN_POLL_MS = 60_000, SYNC_EVERY_MS = 15 * 60_000;
let lastSyncRequest = 0;

const minutesSince = (iso: string | null) => iso ? Math.floor((Date.now() - Date.parse(iso)) / 60_000) : 0;

const PERIOD_PARAMS = ['range', 'startDate', 'endDate'];

/** Pages that belong together (e.g. list and kanban of the same customers) share one sidebar entry and these tabs. */
function SectionTabs({ path, role }: { path: string; role: string }) {
  const params = useSearchParams();
  const active = activeWorkspace(path, role);
  const current = active?.tab?.href;
  const nav = useRef<HTMLElement>(null);
  // On a phone the tabs are one row that scrolls sideways: bring the open one into view without moving the page.
  useEffect(() => {
    const row = nav.current, tab = row?.querySelector<HTMLElement>('[aria-current=page]');
    if (row && tab && row.scrollWidth > row.clientWidth) row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
  }, [current]);
  if (!active?.section.tabs) return null;
  // Analysis pages share one period, so moving between them keeps the selected range.
  const period = new URLSearchParams(active.section.keepPeriod ? PERIOD_PARAMS.flatMap(key => params.get(key) ? [[key, params.get(key)!]] : []) : []).toString();
  return (
    <nav ref={nav} className="bos-section-tabs" aria-label={`${active.section.label}页面`}>
      {active.section.tabs.map(tab => (
        <Link key={tab.href} href={period ? `${tab.href}?${period}` : tab.href} aria-current={active.tab?.href === tab.href ? 'page' : undefined}>{tab.label}</Link>
      ))}
    </nav>
  );
}

export function BOSShell({ boot, children }: { boot: Bootstrap; children: React.ReactNode }) {
  const path = usePathname();
  const page = ({'/workbench':'今日工作台','/customers':'客户管理','/customers/legacy':'旧客户','/analytics/ads':'广告分析','/command-center/customers':'客户分析','/messages':'聊天中心'} as Record<string,string>)[path];
  const [feed, setFeed] = useState<NotificationFeed>();
  const [error, setError] = useState('');
  const admin = boot.user.role === 'ADMIN';
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await fetch('/api/notifications', { cache: 'no-store', signal: controller.signal });
        const body = await response.json();
        if (!body.success) throw new Error('提醒暂时不可用');
        if (!controller.signal.aborted) { setFeed(body.data); setError(''); }
        if (!document.hidden && Date.now() - lastSyncRequest >= SYNC_EVERY_MS) {
          lastSyncRequest = Date.now();
          const sync = await fetch('/api/workflows/sync', { method: 'POST', signal: controller.signal });
          if (!sync.ok) throw new Error('自动任务同步暂时不可用');
        }
      } catch (e) {
        if (!controller.signal.aborted) setError((e as Error).message);
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, document.hidden ? HIDDEN_POLL_MS : VISIBLE_POLL_MS);
    }
    const wake = () => { if (!document.hidden) { clearTimeout(timer); void refresh(); } };
    document.addEventListener('visibilitychange', wake);
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', wake); };
  }, []);
  const counts = feed?.counts;
  const poolWait = minutesSince(counts?.poolOldestAt ?? null);
  const poolLate = !!counts?.pool && !!feed && poolWait >= feed.adLeadMinutes;
  const messages = counts ? { count: counts.unreadConversations, urgent: false } : undefined;
  const badges = admin
    ? { pool: counts ? { count: counts.pool, urgent: poolLate } : undefined, messages }
    : { today: counts ? { count: counts.today, urgent: counts.todayOverdue > 0 } : undefined, messages };
  return (
    <div className={'bos bos-v2'+(page?' crm-v3':'')} data-screen={page}>
      <a className="bos-skip" href="#bos-main">跳到主要内容</a>
      <Sidebar name={boot.user.name} role={boot.user.role} badges={badges} />
      <div className="bos-main-frame">
        <div className="bos-topbar">
          <span className="bos-topbar-label">LVANJU　/　{page&&<><strong>{page}</strong>　<small>V3.1</small></>} <span>{!page&&(admin ? '管理员 · 团队经营' : '销售 · 我的工作空间')}</span></span>
          {!page&&<form action="/customers"><Search name="q" label={admin ? '搜索团队客户' : '搜索我的客户'} placeholder="搜索客户、公司或联系方式" /></form>}
          {admin && !!counts?.pool && (
            <Link href="/customers?assign=pending" className={`bos-lead-notice${poolLate ? ' is-urgent' : ''}`} title={poolLate ? `最早的线索已等待 ${poolWait} 分钟` : undefined}>
              待分配 {counts.pool}{poolLate && <span className="bos-lead-notice-detail"> · 已等 {poolWait} 分钟</span>}
            </Link>
          )}
          {!page && admin && !!counts?.pendingFirstContact && (
            <Link href="/sales?queue=new" className={`bos-lead-notice${counts.overdueFirstContact ? ' is-urgent' : ''}`}>
              待首联 {counts.pendingFirstContact}{!!counts.overdueFirstContact && <span className="bos-lead-notice-detail"> · 超时 {counts.overdueFirstContact}</span>}
            </Link>
          )}
          {!page && !admin && !!counts?.today && (
            <Link href="/sales" className={`bos-lead-notice${counts.todayOverdue ? ' is-urgent' : ''}`} title="今日工作：待首联、到期跟进和到期待办的客户">
              今日待办 {counts.today}{!!counts.todayOverdue && <span className="bos-lead-notice-detail"> · 超时 {counts.todayOverdue}</span>}
            </Link>
          )}
          {page&&<QuickCapture path={path} role={boot.user.role} />}
          <NotificationControls />
        </div>
        {error && <p className="bos-sync-error" role="status">{error}，将在后台重试。</p>}
        <main id="bos-main" className="bos-main"><InstallAppBanner />{page? <details className="v-menu"><summary>更多页面</summary><SectionTabs path={path} role={boot.user.role} /></details>:<SectionTabs path={path} role={boot.user.role} />}{children}</main>
      </div>
      <MobileNav name={boot.user.name} role={boot.user.role} badges={badges} />
      <LiveNotifications userId={boot.user.id} items={feed?.items} />
      {!page&&<QuickCapture path={path} role={boot.user.role} />}
      {boot.assistant?.enabled && !/\/(?:login|print|share|export)(?:\/|$)/.test(path) && <AssistantHost key={boot.user.id} boot={boot}/>}
    </div>
  );
}
