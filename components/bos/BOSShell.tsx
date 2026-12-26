'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { usePathname, useSearchParams } from 'next/navigation';
import type { Bootstrap } from '@/lib/types';
import type { NotificationFeed } from '@/services/notification-service';
import { REPORT_ASSISTANT_EVENT, type ReportAssistantContext } from '@/components/assistant/report-context';
import { analysisTabHref, type ReportDates } from '@/lib/report-links';
import { activeWorkspace } from '@/lib/role-workspace';
import { loginHref } from '@/lib/workspace-return';
import { SalesHistory } from '@/components/sales-history';
import { Sidebar } from '@/components/ui/Sidebar';
import { WorkspaceToolbar } from '@/components/ui/workspace-toolbar';
import { MobileNav } from '@/components/ui/MobileNav';
import { LiveNotifications } from '@/components/live-notifications';
const AssistantHost = dynamic(() => import('@/components/assistant/assistant-host').then((m) => m.AssistantHost), {
  ssr: false,
});
const PERIOD_PARAMS = ['range', 'preset', 'startDate', 'endDate', 'timezone', 'tz', 'period', 'window', 'from', 'to'];
function SectionTabs({ path, boot, reportDates }: { path: string; boot: Bootstrap; reportDates?: ReportDates }) {
  const params = useSearchParams(),
    active = activeWorkspace(path, boot.user.role);
  const current = active?.tab?.href;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = ref.current,
      tab = row?.querySelector<HTMLElement>('[aria-current=page]');
    if (row && tab && row.scrollWidth > row.clientWidth)
      row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
  }, [current]);
  if (!active || !['analytics', 'settings'].includes(active.section.icon)) return null;
  const tabs =
    active.section.tabs?.filter((tab) => !tab.hidden && (tab.href !== '/settings/ai' || boot.aiManagement)) ?? [];
  if (tabs.length < 2) return null;
  const period = new URLSearchParams(
    active.section.keepPeriod ? PERIOD_PARAMS.flatMap((k) => (params.get(k) ? [[k, params.get(k)!]] : [])) : [],
  ).toString();
  return (
    <nav ref={ref} className="bos-section-tabs" aria-label={active.section.label + '页面'}>
      {tabs.map((tab) => (
        <Link
          key={tab.href}
          prefetch={false}
          href={active.section.keepPeriod ? analysisTabHref(path, tab.href, new URLSearchParams(path === '/command-center' ? params.toString() : period), reportDates) : tab.href}
          aria-current={
            current === tab.href || (active.tab?.hidden && tab.href !== '/command-center' && path.startsWith(tab.href + '/')) ? 'page' : undefined
          }
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}

export function BOSShell({ boot, children, reportDates }: { boot: Bootstrap; children: React.ReactNode; reportDates?:ReportDates }) {
  return (
    <SessionShell key={boot.user.id + ':' + boot.user.role} boot={boot} reportDates={reportDates}>
      {children}
    </SessionShell>
  );
}

function SessionShell({ boot, children, reportDates }: { boot: Bootstrap; children: React.ReactNode; reportDates?:ReportDates }) {
  const path = usePathname();
  const [panel, setPanel] = useState('');
  const [report,setReport]=useState<ReportAssistantContext|null>(null);
  useEffect(()=>{
    if (path!=='/command-center'||boot.user.role!=='ADMIN'||!boot.assistant?.enabled) return;
    const listener=(e:Event)=>{
      const detail=(e as CustomEvent<ReportAssistantContext|null>).detail;
      setReport(detail);
      setPanel(detail?path:'');
    };
    window.addEventListener(REPORT_ASSISTANT_EVENT,listener);
    return ()=>window.removeEventListener(REPORT_ASSISTANT_EVENT,listener);
  },[path,boot.assistant?.enabled,boot.user.role]);
  const [feed, setFeed] = useState<NotificationFeed>();
  const [error, setError] = useState('');
  const actor = boot.user.id;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let current: AbortController | undefined;
    async function refresh() {
      clearTimeout(timer);
      current?.abort();
      if (document.hidden) return;
      const controller = new AbortController();
      current = controller;
      try {
        const res = await fetch('/api/notifications', { cache: 'no-store', signal: controller.signal });
        if (res.status === 401) {
          window.location.replace(loginHref(location.pathname + location.search));
          return;
        }
        const body = await res.json();
        if (!body.success || !body.data?.viewerId || !body.data.viewerRole) throw Error();
        if (controller.signal.aborted) return;
        if (body.data.viewerId !== actor || body.data.viewerRole !== boot.user.role) {
          setFeed(undefined);
          window.location.reload();
          return;
        }
        if (!controller.signal.aborted) {
          setFeed(body.data);
          setError('');
        }
      } catch {
        if (!controller.signal.aborted) {
          setFeed(undefined);
          setError('提醒暂时不可用，稍后将重试');
        }
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 20000);
      }
    }
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('muyuan-auth') : null;
    if (channel) channel.onmessage = () => window.location.replace('/login');
    // The logout action redirects this document. Only the other tabs should also redirect.
    const stop = () => {
      current?.abort();
      clearTimeout(timer);
      channel?.close();
    };
    window.addEventListener('crm:signed-out', stop);
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', restore);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('crm:work-changed', refresh);
    void refresh();
    return () => {
      stop();
      window.removeEventListener('crm:signed-out', stop);
      window.removeEventListener('pageshow', restore);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('crm:work-changed', refresh);
    };
  }, [actor, boot.user.role]);
  const counts = feed?.counts;
  const badges = counts
    ? {
        messages: { count: counts.unreadConversations, urgent: false },
        today: { count: counts.today, urgent: counts.todayOverdue > 0 },
      }
    : {};
  const active = activeWorkspace(path, boot.user.role);
  return (
    <div
      className="bos bos-v2 crm-v3 muyuan"
      data-section={active?.section.icon}
      data-screen={active?.tab?.label || active?.section.label}
    >
      <a className="bos-skip" href="#bos-main">
        跳到主要内容
      </a>
      <SalesHistory actor={actor} />
      <Sidebar name={boot.user.name} role={boot.user.role} badges={badges} />
      <div className="bos-main-frame">
        <WorkspaceToolbar boot={boot} path={path} feed={feed} error={error} onAssistant={() => {setReport(null); setPanel(path);}} />
        <SectionTabs path={path} boot={boot} reportDates={reportDates} />
        <div className="bos-live-tray">
          <LiveNotifications userId={actor} items={feed?.items} />
        </div>
        <main id="bos-main" className="bos-main" tabIndex={-1}>
          {children}
          {boot.assistant?.enabled && path === '/assistant' && <AssistantHost key={actor} boot={boot} />}
        </main>
      </div>
      <MobileNav name={boot.user.name} role={boot.user.role} badges={badges} />
      {boot.assistant?.enabled && panel === path && path !== '/assistant' && (
        <AssistantHost
          key={actor+':'+(report?.reportId||'')}
          report={report??undefined}
          boot={boot}
          onDismiss={() => {
            setPanel('');
            setReport(null);
            document.querySelector<HTMLButtonElement>('.mu-command-trigger')?.focus();
          }}
        />
      )}
    </div>
  );
}
