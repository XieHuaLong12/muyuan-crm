'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Bell, ChevronRight, Plus, Search, X } from 'lucide-react';
import { workspaceHome, activeWorkspace, creationActions, workspaceCommands } from '@/lib/role-workspace';
import type { Bootstrap } from '@/lib/types';
import type { NotificationFeed } from '@/services/notification-service';
import type { WorkspaceHit } from '@/services/workspace-search-service';
import { NotificationControls } from '@/components/live-notifications';
import { loginHref } from '@/lib/workspace-return';
import { BrandMark } from './brand';

type Mode = 'search' | 'create' | 'notifications';
const names = { search: '全局搜索', create: '快速新建', notifications: '通知' };
export function WorkspaceToolbar({
  boot,
  path,
  feed,
  error,
  onAssistant,
}: {
  boot: Bootstrap;
  path: string;
  feed?: NotificationFeed;
  error: string;
  onAssistant: () => void;
}) {
  const role = boot.user.role,
    active = activeWorkspace(path, role);
  const dialog = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<Mode>('search'),
    [q, setQ] = useState(''),
    [hits, showHits] = useState<WorkspaceHit[]>([]);
  const [loading, setLoading] = useState(false),
    [failure, fail] = useState(''),
    [retry, again] = useState(0),
    [index, select] = useState(0);
  const [composing, compose] = useState(false);
  const query = q.trim().toLowerCase();
  function open(view: Mode) {
    setMode(view);
    compose(false);
    setQ('');
    select(0);
    showHits([]);
    fail('');
    dialog.current?.showModal();
    if (view === 'search') requestAnimationFrame(() => input.current?.focus());
  }
  useEffect(() => {
    const hotkey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open],[role=dialog]')) return;
      const editing = (e.target as Element)?.closest?.('input,textarea,select,[contenteditable=true]');
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') || (!editing && e.key === '/')) {
        e.preventDefault();
        open('search');
      }
    };
    window.addEventListener('keydown', hotkey);
    return () => window.removeEventListener('keydown', hotkey);
  }, []);
  useEffect(() => {
    if (!query || composing) {
      showHits([]);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    fail('');
    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/workspace/search', {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ q: query }),
          signal: controller.signal,
        });
        if (res.status === 401) {
          window.location.replace(loginHref(location.pathname + location.search));
          return;
        }
        const result = await res.json();
        if (!res.ok || !result.success) throw Error(result.error || '搜索未完成');
        if (!controller.signal.aborted) showHits(result.data);
      } catch {
        if (!controller.signal.aborted) fail('搜索暂时不可用');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 200);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [query, composing, retry]);
  const commands =
    mode === 'create'
      ? creationActions(role)
      : workspaceCommands(role, boot.aiManagement).filter((t) => t.label.toLowerCase().includes(query));
  const assistants =
    mode === 'search' && boot.assistant?.enabled && query && '智能助手'.includes(query)
      ? [
          ...(path !== '/assistant' && !path.startsWith('/messages')
            ? [{ href: '/assistant#side', kind: '工具', label: '打开侧边助手', hint: '与当前页面协作' }]
            : []),
          { href: '/assistant', kind: '前往', label: '智能助手', hint: '进入独立工作区' },
        ]
      : [];
  const links = [
    ...hits,
    ...assistants,
    ...commands.slice(0, query ? 16 : 8).map((t) => ({ ...t, kind: mode === 'create' ? '新建' : '前往', hint: '' })),
  ];
  const items = feed?.items ?? [];
  const parent = active?.section,
    leaf = active?.tab;
  return (
    <header className="bos-topbar">
      <div className="mu-crumb">
        <Link className="mu-home" href={workspaceHome(role)} aria-label="木远 CRM">
          <BrandMark />
        </Link>
        {parent && <Link href={parent.href}>{parent.label}</Link>}
        {leaf && leaf.label !== parent?.label && (
          <>
            <ChevronRight size={13} aria-hidden />
            <span>{leaf.label}</span>
          </>
        )}
      </div>
      {boot.isolated && (
        <span className="mu-isolated" title="仅本机测试记录，外部服务已隔离">
          隔离体验
        </span>
      )}
      <button type="button" className="mu-command-trigger" aria-label="全局搜索" onClick={() => open('search')}>
        <Search size={16} />
        <span>搜索客户、广告或操作</span>
        <kbd>⌘ K</kbd>
      </button>
      <button type="button" className="mu-new" aria-label="快速新建" onClick={() => open('create')}>
        <Plus size={17} />
        <span>新建</span>
      </button>
      <button type="button" className="mu-bell" aria-label={'通知 ' + items.length} onClick={() => open('notifications')}>
        <Bell size={18} />
        {(!!items.length || error) && <i aria-hidden />}
      </button>
      <dialog
        className="mu-command"
        ref={dialog}
        aria-label={names[mode]}
        onClose={(event) => {
          // Native close fires asynchronously and can follow the next keyboard-open.
          if (event.currentTarget.open) return;
          setQ('');
          showHits([]);
          compose(false);
          fail('');
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close();
        }}
      >
        <div>
          <header>
            {mode === 'search' ? (
              <>
                <Search size={18} />
                <input
                  ref={input}
                  type="search"
                  aria-label="输入搜索内容"
                  placeholder="客户、公司、号码后四位、广告、常用回复…"
                  autoComplete="off"
                  maxLength={80}
                  value={q}
                  onChange={(e) => {
                    setQ(e.target.value);
                    showHits([]);
                    select(0);
                  }}
                  onCompositionStart={() => compose(true)}
                  onCompositionEnd={() => compose(false)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || composing) return;
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      dialog.current?.close();
                      return;
                    }
                    if (!links.length) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      dialog.current?.querySelector<HTMLElement>('[data-active=true]')?.click();
                    }
                    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                      e.preventDefault();
                      select((links.length + index + (e.key === 'ArrowDown' ? 1 : -1)) % links.length);
                      requestAnimationFrame(() =>
                        dialog.current?.querySelector('[data-active=true]')?.scrollIntoView({ block: 'nearest' }),
                      );
                    }
                  }}
                />
              </>
            ) : (
              <strong>{names[mode]}</strong>
            )}
            <button aria-label="关闭" onClick={() => dialog.current?.close()}>
              <X size={17} />
            </button>
          </header>
          <div className="mu-command-list">
            {mode === 'notifications' ? (
              <>
                <div className="mu-notification-prefs">
                  <span>最近 24 小时</span>
                  <NotificationControls />
                </div>
                {error ? (
                  <p role="alert">{error}</p>
                ) : !feed ? (
                  <p role="status">正在读取通知…</p>
                ) : !items.length ? (
                  <p>暂无新通知</p>
                ) : (
                  items.map((item) => (
                    <Link href={item.href} key={item.id} prefetch={false} onClick={() => dialog.current?.close()}>
                      <div>
                        <strong>{item.title}</strong>
                        <small>{item.body}</small>
                      </div>
                      <span>
                        {new Date(item.at).toLocaleTimeString('zh-CN', {
                          hour: '2-digit',
                          minute: '2-digit',
                          timeZone: boot.settings.timezone,
                        })}
                      </span>
                    </Link>
                  ))
                )}
              </>
            ) : (
              <>
                {mode === 'search' && loading && <p role="status">正在查找…</p>}
                {failure && (
                  <p role="alert">
                    {failure} <button onClick={() => again((v) => v + 1)}>重试</button>
                  </p>
                )}
                {!loading && !failure && !links.length && <p>没有匹配的结果，请更换关键词</p>}
                {links.map((hit, i) => (
                  <Link
                    key={hit.href + ':' + i}
                    href={hit.href}
                    prefetch={false}
                    data-active={index === i}
                    onMouseMove={() => select(i)}
                    onClick={(e) => {
                      dialog.current?.close();
                      if (hit.href === '/assistant#side' && !e.metaKey && !e.ctrlKey) {
                        e.preventDefault();
                        onAssistant();
                      }
                    }}
                  >
                    <span>{hit.kind}</span>
                    <div>
                      <strong>{hit.label}</strong>
                      {hit.hint && <small>{hit.hint}</small>}
                    </div>
                    <ChevronRight size={14} />
                  </Link>
                ))}
              </>
            )}
          </div>
        </div>
      </dialog>
    </header>
  );
}
