'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Inbox,
  Instagram,
  Facebook,
  MessageCircle,
  MessagesSquare,
  MessageSquareText,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { api, ApiError } from '@/lib/client';
import { defaultInboxSort } from '@/lib/inbox-context';
import { inboxDisplay, listReceipt } from './inbox-display';
import { Status } from './ChatMedia';
import { pollInbox } from './poll-inbox';
import { socialCategories, socialStates } from '@/lib/social-contract';
import { Dialog } from '@/components/ui/dialog';
import { formatDateTime } from './types';
import { ChatThread } from './ChatThread';
import { GradeFilter } from './Grade';
import { TagFilter, RowTags } from './Tags';
import { PendingItem, TodoItem, LinkDialog, NewChatDialog } from './QueueItems';
import { initial, formatListTime, windowLeft, type InboxList, type UnmatchedNumber } from './types';
import {
  platformLabels,
  platformClass,
  targetFor,
  explain,
  type Rooms,
  type Room,
  type Selection,
  type CenterProps,
} from './RoomTypes';

const filters = [
  'filter',
  'kind',
  'sort',
  'platform',
  'assetId',
  'category',
  'status',
  'ownerId',
  'grades',
  'tagId',
  'brand',
  'group',
  'postId',
  'highIntent',
  'waAfter',
  'socialAfter',
  'page',
] as const;
type FilterName = (typeof filters)[number];
const selectedKeys = ['social', 'customer', 'conversation', 'archive', 'businessKey'] as const;
const viewKeys = filters.filter((key) => !['page', 'waAfter', 'socialAfter', 'postId'].includes(key));
const clearSelection = Object.fromEntries(selectedKeys.map((k) => [k, undefined]));
const statusOptions = { PENDING: '待回复', UNREAD: '未读', VISITOR: '待建档', DONE: '已处理', IGNORED: '已忽略' };
function pick<T extends readonly string[]>(params: URLSearchParams | Readonly<URLSearchParams>, keys: T) {
  return Object.fromEntries(
    keys.flatMap((k) => {
      const v = params.get(k);
      return v && v.length <= 191 ? [[k, v]] : [];
    }),
  ) as Partial<Record<T[number], string>>;
}
function formatWait(iso: string, now: number) {
  const n = Math.max(0, Math.floor((now - Date.parse(iso)) / 60000));
  return n < 60 ? n + ' 分钟' : n < 1440 ? Math.floor(n / 60) + ' 小时' : Math.floor(n / 1440) + ' 天';
}
function ThreadItem({
  item: r,
  display,
  active,
  zone,
  now,
  compact,
  choose,
  group,
}: {
  item: Room;
  display: ReturnType<typeof inboxDisplay>;
  active: boolean;
  zone: string;
  now: number;
  compact: boolean;
  choose: () => void;
  group: boolean;
}) {
  const comment = r.kind === 'COMMENT';
  const post = comment && group && !!r.postId;
  const who = post ? r.postTitle || '原帖评论' : r.name;
  const channel = r.platform === 'FACEBOOK' && !comment ? 'Messenger' : platformLabels[r.platform];
  const badge = display.label(r);
  const receipt = r.platform === 'WHATSAPP' ? listReceipt(r.outbound, r.status) : null;
  const grade = r.platform === 'WHATSAPP' && r.grade ? r.grade + ' 级' : '';
  const Icon = r.platform === 'INSTAGRAM' ? Instagram : r.platform === 'FACEBOOK' ? Facebook : MessageCircle;
  const left = windowLeft(r.expiresAt, now);
  return (
    <button
      type="button"
      className="mi-thread-item"
      data-room={r.id}
      onClick={choose}
      aria-current={active ? 'true' : undefined}
      title={[who, channel, r.assetName, r.brand].filter(Boolean).join(' · ')}
      aria-label={[who, channel, r.assetName, r.unread && '未读', grade, receipt && '我方' + receipt.label]
        .filter(Boolean)
        .join(' · ')}
    >
      <span className={platformClass(r.platform)}>
        {post ? <MessagesSquare size={18} /> : initial(who)}
        {r.unread && <i />}
      </span>
      {!compact && (
        <span className="mi-thread-info">
          <span>
            <strong>{who}</strong>
            {badge?.icon && <Icon size={14} aria-hidden="true" />}
            {badge?.text && <span className="mi-account">{badge.text}</span>}
            {badge && comment && <span className="mi-account">评论</span>}
            <time dateTime={r.lastAt}>{formatListTime(r.lastAt, zone, new Date(now))}</time>
          </span>
          {!badge && (
            <span className="mi-account">
              <b>
                {channel} {comment ? '评论' : ''}
              </b>
              <span>{r.assetName}</span>
            </span>
          )}
          <span className="mi-snippet" dir="auto">
            {post ? r.name + ' · ' : ''}
            {r.preview}
          </span>
          <span className="mi-thread-footer">
            <span className="mi-tags">
              {post ? (
                <em>
                  {r.postCount} 条 · {r.pendingCount} 待处理
                </em>
              ) : r.pendingSince ? (
                <em className="mi-wait">待回复 {formatWait(r.pendingSince, now)}</em>
              ) : r.platform !== 'WHATSAPP' && r.ignored ? (
                <em>已忽略</em>
              ) : null}
              {!r.customerId && <em>访客</em>}
              {comment && r.category !== 'UNSORTED' && <em>{socialCategories[r.category]}</em>}
              {r.platform === 'WHATSAPP' && grade && (
                <em className={'bos-chat-grade is-' + r.grade}>{grade}</em>
              )}
              {r.platform !== 'WHATSAPP' && r.assetState !== 'ACTIVE' && <em>{socialStates[r.assetState]}</em>}
              {r.platform === 'WHATSAPP' && !r.canSend && <em>只读</em>}
              {left && left.minutes > 0 && left.minutes < 120 && <em>剩 {left.text}</em>}
              {r.platform === 'WHATSAPP' && <RowTags tags={r.tags} />}
            </span>
            {receipt && (
              <span className="mi-list-receipt" data-status={receipt.status}>
                {['SENT', 'DELIVERED', 'READ'].includes(receipt.status) ? (
                  <Status status={receipt.status} />
                ) : (
                  receipt.label
                )}
              </span>
            )}
          </span>
        </span>
      )}
    </button>
  );
}
export function MessageCenter(props: CenterProps) {
  const { actorId, timezone, admin, isolated } = props;
  const params = useSearchParams();
  const f = pick(params, filters),
    selection = pick(params, selectedKeys);
  const [q, search] = useState(''),
    [query, submit] = useState('');
  const [rooms, setRooms] = useState<Rooms>(),
    [queue, setQueue] = useState<InboxList>();
  const [loading, wait] = useState(true),
    [failure, fail] = useState(''),
    [revision, refresh] = useState(0);
  const [more, advanced] = useState(false),
    [newChat, create] = useState(false),
    [link, associate] = useState<UnmatchedNumber>();
  const [full, showFull] = useState(false),
    [compact, collapse] = useState(false),
    [drawer, setDrawer] = useState(false),
    [phone, setPhone] = useState(false);
  const [profile, showProfile] = useState(true),
    [now, tick] = useState(Date.now);
  const [showAccounts, openAccounts] = useState(false);
  const [savedView, setView] = useState<string | null>(null),
    [viewStatus, viewNote] = useState('');
  const [notice, tell] = useState(''),
    [retrying, setRetrying] = useState(false);
  const list = useRef<HTMLDivElement>(null),
    retryFocus = useRef<string | null>(null),
    lastFetch = useRef('');
  const chosen = selection.social || selection.customer;
  const special = ['pending', 'todo', 'unmatched'].includes(f.filter || '');
  const filterString = JSON.stringify({ ...f, q: query });
  const changed = useCallback(() => refresh((v) => v + 1), []);
  const inboxChanged = useCallback(() => {
    changed();
    // Refresh the shell after a confirmed mutation, not on each list poll or filter change.
    window.dispatchEvent(new Event('crm:work-changed'));
  }, [changed]);
  const raw = useMemo(() => JSON.parse(filterString) as Record<string, string>, [filterString]);
  const storage = 'mu-inbox:' + actorId;
  useEffect(() => {
    const vp = window.visualViewport;
    function size() {
      if (!vp || vp.scale !== 1) return;
      const style = document.documentElement.style;
      style.setProperty('--mi-height', Math.floor(vp.height) + 'px');
      document.body.toggleAttribute('data-mi-short', vp.height < 600);
    }
    size();
    vp?.addEventListener('resize', size);
    return () => {
      vp?.removeEventListener('resize', size);
      document.documentElement.style.removeProperty('--mi-height');
      document.body.removeAttribute('data-mi-short');
    };
  }, []);
  useEffect(() => {
    let wasSmall: boolean | undefined;
    const resize = () => {
      const small = matchMedia('(max-width:1179px)').matches;
      setDrawer(small);
      setPhone(matchMedia('(max-width:767px)').matches);
      if (wasSmall !== small) showProfile(!small);
      wasSmall = small;
    };
    try {
      collapse(localStorage.getItem(storage + ':fold') === '1');
      setView(localStorage.getItem(storage + ':view'));
    } catch {}
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [storage]);
  useEffect(() => {
    const timer = setTimeout(() => submit(q.trim()), 260);
    return () => clearTimeout(timer);
  }, [q]);
  useEffect(() => {
    let live = true;
    if (filterString !== lastFetch.current) {
      wait(true);
      fail('');
      setQueue(undefined);
    }
    lastFetch.current = filterString;
    const load = async (signal: AbortSignal) => {
      tick(Date.now());
      try {
        if (special) {
          const data = await api<InboxList>('inbox/conversations', 'POST', raw, signal);
          if (live) setQueue(data);
        } else {
          const data = await api<Rooms>('inbox/rooms', 'POST', raw, signal);
          if (live) setRooms(data);
        }
        if (!live) return;
        fail('');
        requestAnimationFrame(() => {
          if (!live || !list.current) return;
          const el = list.current;
          if (retryFocus.current && !location.search.match(/[?&](customer|social)=/)) {
            const focus = [...el.querySelectorAll<HTMLElement>('[data-room]')].find(
              (r) => r.dataset.room === retryFocus.current,
            );
            focus?.focus({ preventScroll: true });
            retryFocus.current = null;
          }
          const old = history.state?.miY;
          if (typeof old === 'number' && old > 0 && el.scrollTop === 0) el.scrollTop = old;
        });
      } catch (e) {
        if (!live) return;
        fail(signal.aborted ? '列表加载超时，将自动重试' : explain(e));
        if (e instanceof ApiError && [401, 403, 404].includes(e.status || 0)) {
          setQueue(undefined);
          setRooms(undefined);
        }
      } finally {
        if (live) wait(false);
      }
    };
    const reader = pollInbox(load, 18000);
    return () => {
      live = false;
      reader.stop();
    };
  }, [filterString, raw, revision, special]);
  const navigate = useCallback((patch: Record<string, string | undefined>, push = false, clearPage = false) => {
    const next = new URLSearchParams(location.search);
    if (clearPage) for (const k of ['page', 'waAfter', 'socialAfter']) next.delete(k);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    const url = '/messages' + (next.size ? '?' + next.toString() : '');
    const y = list.current?.scrollTop || 0;
    if (push) window.history.replaceState({ ...window.history.state, miY: y }, '', location.href);
    const opensRoom = !!(next.get('social') || next.get('customer'));
    const nextState = {
      miY: clearPage ? 0 : y,
      miPrev: push || history.state?.miPrev,
      miRoom: opensRoom && (push || !!history.state?.miRoom),
    };
    if (push) window.history.pushState(nextState, '', url);
    else window.history.replaceState(nextState, '', url);
    if (clearPage && list.current) list.current.scrollTop = 0;
  }, []);
  const change = (patch: Partial<Record<FilterName, string | undefined>>) => {
    viewNote('');
    const changesIdentity = ['brand', 'assetId', 'platform', 'ownerId', 'kind', 'filter', 'group', 'postId'].some(
      (k) => k in patch,
    );
    navigate({ ...patch, ...(changesIdentity ? clearSelection : {}) }, false, true);
  };
  const selectRoom = useCallback(
    (target: Selection) => {
      retryFocus.current = target.social || target.conversation || target.archive || target.customer || null;
      if (matchMedia('(max-width:1179px)').matches) showProfile(false);
      const current = new URLSearchParams(location.search);
      navigate(Object.fromEntries(selectedKeys.map((k) => [k, target[k]])), !current.has('social') && !current.has('customer'));
    },
    [navigate],
  );
  const resolveRoom = useCallback(
    (requested: Selection, target: Selection) => {
      // A previous request can finish while the user switches assets or presses Back.
      if (location.pathname !== '/messages') return;
      const current = pick(new URLSearchParams(location.search), selectedKeys);
      if (selectedKeys.some((key) => current[key] !== requested[key])) return;
      retryFocus.current = target.conversation || target.archive || null;
      navigate({ conversation: target.conversation, archive: target.archive });
    },
    [navigate],
  );
  const close = useCallback(() => {
    if (history.state?.miRoom) {
      history.back();
      return;
    }
    navigate(clearSelection);
  }, [navigate]);
  useEffect(() => {
    if (chosen) return;
    const last = retryFocus.current;
    if (last)
      requestAnimationFrame(() =>
        [...(list.current?.querySelectorAll<HTMLElement>('[data-room]') || [])]
          .find((r) => r.dataset.room === last)
          ?.focus({ preventScroll: true }),
      );
  }, [chosen]);
  // Give the profile drawer its own history entry. A phone back gesture closes one level.
  useEffect(() => {
    const restore = (e: PopStateEvent) => {
      if (matchMedia('(max-width:1179px)').matches) showProfile(!!e.state?.miProfile);
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);
  const toggleProfile = useCallback(() => {
    if (!drawer) {
      showProfile((v) => !v);
      return;
    }
    if (profile) {
      showProfile(false);
      if (history.state?.miProfile) history.back();
    } else {
      const { miY, miPrev, miRoom } = history.state || {};
      window.history.pushState({ miY, miPrev, miRoom, miProfile: true }, '', location.href);
      showProfile(true);
    }
  }, [profile, drawer]);
  const toggleFull = useCallback(() => showFull((v) => !v), []);
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || document.querySelector('[role=dialog]')) return;
      if (more) advanced(false);
      else if (profile && drawer) toggleProfile();
      else if (full) showFull(false);
      else if (chosen && phone) close();
    }
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, [more, profile, drawer, full, phone, chosen, close, toggleProfile]);
  const post = useCallback(
    (postId: string) =>
      navigate(
        {
          postId,
          kind: 'COMMENT',
          group: 'THREAD',
          social: undefined,
          customer: undefined,
          conversation: undefined,
          archive: undefined,
          businessKey: undefined,
        },
        true,
        true,
      ),
    [navigate],
  );
  async function retry() {
    if (!confirm('只按已有身份重新匹配待确认号码。确定继续？')) return;
    setRetrying(true);
    try {
      const r = await api<{ imported: number; remaining: number }>('inbox/retry', 'POST', {});
      tell('已匹配 ' + r.imported + ' 条，剩余 ' + r.remaining + ' 条待确认');
      inboxChanged();
    } catch (e) {
      fail(explain(e));
    } finally {
      setRetrying(false);
    }
  }
  const counts = rooms?.counts,
    items = rooms?.items || [];
  const stages = f.status?.split(',').filter(Boolean) || [];
  const accounts = [
    ...(rooms?.socialAssets || []).map((r) => ({ id: r.id, name: r.name, brand: r.brand, platform: r.platform })),
    ...(rooms?.businesses || [])
      .filter((r) => r.mode !== 'REVOKED')
      .map((r) => ({ id: r.key, name: r.alias, display: r.display, brand: r.brand, platform: 'WHATSAPP' as const })),
  ];
  const display = inboxDisplay(accounts, f.assetId);
  const hideTypes = display.onlyWhatsApp && !counts?.comments && !f.kind && !f.postId && !f.category && !special;
  const healthy = accounts.length
    ? accounts.length -
      (rooms?.socialAssets || []).filter((r) => r.state !== 'ACTIVE' || r.gapSince).length -
      (rooms?.businesses || []).filter((r) => r.mode !== 'REVOKED' && !r.canSend).length
    : 0;
  const brands = [...new Set(accounts.map((a) => a.brand).filter(Boolean))];
  const hideRail = compact && !phone;
  const page = Number(f.page) || 1;
  const hasNext = special ? !!queue?.hasMore : !!rooms?.next;
  const statusClick = (key: string) => {
    const next = stages.includes(key)
      ? stages.filter((s) => s !== key)
      : [...stages.filter((s) => !((key === 'PENDING' && s === 'DONE') || (key === 'DONE' && s === 'PENDING'))), key];
    change({ filter: undefined, status: next.join(',') });
  };
  const reset = () => {
    search('');
    submit('');
    change(Object.fromEntries(filters.map((k) => [k, undefined])));
    advanced(false);
  };
  const rememberView = () => {
    const next = new URLSearchParams();
    for (const key of viewKeys) if (f[key] && (admin || key !== 'ownerId')) next.set(key, f[key]!);
    try {
      localStorage.setItem(storage + ':view', next.toString());
      setView(next.toString());
      viewNote('已在此设备保存筛选和排序，不保存搜索内容。');
    } catch {
      viewNote('此浏览器不允许保存个人视图。');
    }
  };
  const applyView = () => {
    const saved = pick(new URLSearchParams(savedView || ''), viewKeys);
    if (
      (saved.assetId && !accounts.some((a) => a.id === saved.assetId)) ||
      (saved.brand && !brands.includes(saved.brand)) ||
      (saved.ownerId && saved.ownerId !== 'mine' && (!admin || !rooms?.sales.some((r) => r.id === saved.ownerId))) ||
      (saved.filter === 'unmatched' && !admin)
    ) {
      viewNote('原视图的账号、品牌或负责人已不可用，请重新筛选后保存。');
      return;
    }
    search('');
    submit('');
    change({ ...Object.fromEntries(filters.map((k) => [k, undefined])), ...saved });
    advanced(false);
  };
  const forgetView = () => {
    try {
      localStorage.removeItem(storage + ':view');
      setView(null);
      viewNote('已移除保存的视图。');
    } catch {
      viewNote('浏览器无法清除视图。');
    }
  };
  const active = (r: Room) =>
    r.platform === 'WHATSAPP'
      ? r.customerId === selection.customer &&
        (selection.conversation
          ? selection.conversation === r.conversationId
          : !!selection.archive && selection.archive === r.archive)
      : selection.social === r.id;
  const filterButton = (
    <button title="筛选和排序" aria-label="筛选和排序" aria-expanded={more} onClick={() => advanced(!more)}>
      <SlidersHorizontal size={16} />
    </button>
  );
  const noRows = special ? !queue?.pending.length && !queue?.todo.length && !queue?.numbers.length : !items.length;
  return (
    <div
      className={
        'bos-messages-page mi-inbox' +
        (full ? ' mi-full' : '') +
        (chosen ? ' mi-selected' : '') +
        (hideRail ? ' mi-fold' : '')
      }
    >
      <div className="mi-top">
        <h1>收件箱</h1>
        {!special && (
          <span className="mi-counts">
            {counts ? (
              <>
                <span>
                  待回复 <b>{counts.pendingDm}</b>
                </span>
                {counts.pendingComments > 0 && (
                  <span>
                    待处理评论 <b>{counts.pendingComments}</b>
                  </span>
                )}
                <span>
                  未读 <b>{counts.unread}</b>
                </span>
                {counts.visitors > 0 && (
                  <span>
                    访客 <b>{counts.visitors}</b>
                  </span>
                )}
                <span>
                  客户 <b>{counts.customers}</b>
                </span>
              </>
            ) : loading ? (
              '正在核对…'
            ) : (
              '暂无统计'
            )}
          </span>
        )}
        {!special && rooms && (!accounts.length || healthy < accounts.length) && (
          <button className="mi-health" onClick={() => openAccounts(true)} aria-label="查看接收账号状态">
            {accounts.length ? '可读写 ' + healthy + '/' + accounts.length : '暂无可读账号'}
            {healthy < accounts.length ? ' · ' + (accounts.length - healthy) + ' 需核对' : ''}
          </button>
        )}
        <div className="mi-links">
          <Link href="/messages/replies">常用回复</Link>
          <Link href="/outreach/library">破冰话术</Link>
          {admin && <Link href="/settings/channels">账号管理</Link>}
        </div>
      </div>
      <Dialog open={showAccounts} onClose={() => openAccounts(false)} title="接收账号状态" className="mi-dialog">
        <div className="mi-form">
          <p>仅显示你可访问的账号。切换筛选不会重新授权。{isolated ? '本机隔离体验禁止外发。' : ''}</p>
          {!!rooms && !accounts.length && <p>当前没有可读取的接收账号。</p>}
          {rooms?.socialAssets.map((a) => (
            <section className="mi-service" key={a.id}>
              <strong>
                {a.brand} · {platformLabels[a.platform]} / {a.name}
              </strong>
              <span>
                {socialStates[a.state]} {a.reason}
              </span>
              <small>上次同步　{a.lastSyncAt ? formatDateTime(a.lastSyncAt, timezone) : '暂无核验记录'}</small>
              {a.gapSince && <small>缺口起点　{formatDateTime(a.gapSince, timezone)}</small>}
              <div className="mi-flex">
                <button
                  onClick={() => {
                    openAccounts(false);
                    change({ assetId: a.id, platform: a.platform, brand: undefined, postId: undefined });
                  }}
                >
                  仅看此账号
                </button>
                {admin && (
                  <Link href={'/settings/channels?assetId=' + encodeURIComponent(a.id) + '&tab=sync'}>核对授权和同步</Link>
                )}
              </div>
            </section>
          ))}
          {rooms?.businesses
            .filter((b) => b.mode !== 'REVOKED')
            .map((b) => (
              <section key={b.key} className="mi-service">
                <strong>
                  {b.brand} · WhatsApp / {b.alias}
                </strong>
                <span>{b.reason || '已连接 · 发送时再检查窗口'}</span>
                <small>最近来信　{b.lastEventAt ? formatDateTime(b.lastEventAt, timezone) : '暂无记录'}</small>
                <div className="mi-flex">
                  <button
                    onClick={() => {
                      openAccounts(false);
                      change({
                        assetId: b.key,
                        platform: 'WHATSAPP',
                        brand: undefined,
                        kind: undefined,
                        category: undefined,
                        postId: undefined,
                      });
                    }}
                  >
                    仅看此账号
                  </button>
                  {admin && <Link href={'/settings/integrations/whatsapp#business-' + b.key}>核对业务号</Link>}
                </div>
              </section>
            ))}
          {admin && <Link href="/settings/channels">管理渠道与账号</Link>}
        </div>
      </Dialog>
      <div className="mi-columns">
        <section className="mi-list" aria-label="会话列表">
          <div className="mi-controls">
            <div className="mi-flex">
              {!hideRail && (
                <label className="mi-search">
                  <Search size={15} />
                  <input
                    type="search"
                    aria-label="搜索会话"
                    value={q}
                    maxLength={100}
                    onChange={(e) => {
                      search(e.target.value);
                      if (f.page) change({});
                    }}
                    placeholder="找客户、消息或公司"
                  />
                </label>
              )}
              {!hideRail && display.hidePicker && filterButton}
              <button title="发起新会话" aria-label="发起新会话" onClick={() => create(true)}>
                <Plus size={17} />
              </button>
              {!phone && (
                <button
                  title={hideRail ? '展开会话列表' : '收起会话列表'}
                  aria-label={hideRail ? '展开会话列表' : '收起会话列表'}
                  onClick={() => {
                    collapse((v) => !v);
                    try {
                      localStorage.setItem(storage + ':fold', compact ? '0' : '1');
                    } catch {}
                  }}
                >
                  {hideRail ? <ChevronsRight size={16} /> : <ChevronsLeft size={16} />}
                </button>
              )}
            </div>
            {!hideRail && (
              <>
                {!display.hidePicker && (
                  <div className="mi-flex">
                    <select
                      aria-label="接收账号"
                      value={f.assetId || ''}
                      disabled={special}
                      onChange={(e) => {
                        const a = accounts.find((a) => a.id === e.target.value);
                        change({
                          assetId: a?.id,
                          platform: a?.platform,
                          brand: undefined,
                          postId: undefined,
                          kind: a?.platform === 'WHATSAPP' ? undefined : f.kind,
                        });
                      }}
                    >
                      <option value="">全部已授权账号 · {accounts.length}</option>
                      {accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {platformLabels[a.platform]} · {a.brand ? a.brand + ' / ' : ''}
                          {a.name}
                        </option>
                      ))}
                    </select>
                    {filterButton}
                  </div>
                )}
                {!hideTypes && (
                  <div className="mi-segments" role="group" aria-label="消息类型">
                    {(
                      [
                        ['', '全部', counts?.total],
                        ['DM', '私信', counts?.dm],
                        ['COMMENT', '评论', counts?.comments],
                      ] as const
                    ).map(([key, name, n]) => (
                      <button
                        key={key}
                        aria-pressed={!special && (f.kind || '') === key}
                        onClick={() =>
                          change({
                            kind: key,
                            filter: undefined,
                            postId: undefined,
                            category: key === 'COMMENT' ? f.category : undefined,
                          })
                        }
                      >
                        {name} {n ?? ''}
                      </button>
                    ))}
                  </div>
                )}
                <div className="mi-flex mi-status">
                  <select
                    aria-label="处理范围"
                    value={
                      special || f.filter ? f.filter : stages.length === 1 ? stages[0] : stages.length ? 'mix' : ''
                    }
                    onChange={(e) => {
                      const value = e.target.value;
                      const status = Object.hasOwn(statusOptions, value) ? value : '';
                      change({
                        status,
                        filter: status ? '' : value,
                        postId: undefined,
                        ...(['pending', 'unmatched', 'todo'].includes(value)
                          ? {
                              assetId: undefined,
                              brand: undefined,
                              platform: undefined,
                              category: undefined,
                              kind: undefined,
                              highIntent: undefined,
                            }
                          : {}),
                      });
                    }}
                  >
                    <option value="">全部状态</option>
                    {stages.length > 1 && <option value="mix">多条件 · {stages.length}</option>}
                    {Object.entries(statusOptions).map(([s, l]) => (
                      <option key={s} value={s}>
                        {l}
                      </option>
                    ))}
                    {f.filter === 'awaiting' && <option value="awaiting">待回复</option>}
                    {f.filter === 'unread' && <option value="unread">未读</option>}
                    <option value="follow">待跟进</option>
                    <option value="pending">待首联</option>
                    <option value="todo">待处理客户</option>
                    {admin && <option value="unmatched">未关联号码 {rooms?.unmatchedTotal || ''}</option>}
                  </select>
                  {!special && (
                    <select aria-label="会话排序" value={f.sort || defaultInboxSort} onChange={(e) => change({ sort: e.target.value })}>
                      <option value="LATEST">最近消息</option>
                      <option value="OLDEST">等待最久</option>
                      <option value="EXPIRING">窗口将到期</option>
                    </select>
                  )}
                </div>
                {!special && f.kind === 'COMMENT' && (
                  <div className="mi-flex">
                    <select
                      aria-label="评论分类"
                      value={f.category || ''}
                      onChange={(e) => change({ category: e.target.value })}
                    >
                      <option value="">全部评论</option>
                      {Object.entries(socialCategories).map(([v, k]) => (
                        <option key={v} value={v}>
                          {k}
                        </option>
                      ))}
                    </select>
                    <button
                      aria-pressed={f.group === 'POST'}
                      onClick={() => change({ group: f.group === 'POST' ? undefined : 'POST', postId: undefined })}
                    >
                      按原帖聚合
                    </button>
                  </div>
                )}
                {f.postId && (
                  <button className="mi-chip" onClick={() => change({ postId: undefined, group: 'POST' })}>
                    <ChevronLeft size={14} />
                    返回原帖列表
                  </button>
                )}
                {more && (
                  <div className="mi-filters">
                    <div className="mi-flex">
                      <strong>筛选</strong>
                      {!special && accounts.length > 0 && healthy === accounts.length && (
                        <button onClick={() => openAccounts(true)}>接收账号状态</button>
                      )}
                      <button onClick={reset}>清空</button>
                      <button aria-label="关闭筛选" onClick={() => advanced(false)}>
                        <X size={16} />
                      </button>
                    </div>
                    {!special && (
                      <>
                        <select
                          aria-label="平台"
                          value={f.platform || ''}
                          onChange={(e) => change({ platform: e.target.value, assetId: undefined, postId: undefined })}
                        >
                          <option value="">全部平台</option>
                          {Object.entries(platformLabels).map(([v, k]) => (
                            <option key={v} value={v}>
                              {k}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label="品牌"
                          value={f.brand || ''}
                          onChange={(e) => change({ brand: e.target.value, assetId: undefined })}
                        >
                          <option value="">全部品牌</option>
                          {brands.map((b) => (
                            <option key={b}>{b}</option>
                          ))}
                        </select>
                        <div className="mi-wrap">
                          {Object.entries(statusOptions).map(([k, v]) => (
                            <button key={k} aria-pressed={stages.includes(k)} onClick={() => statusClick(k)}>
                              {v}
                            </button>
                          ))}
                          <button
                            aria-pressed={f.highIntent === '1'}
                            onClick={() => change({ highIntent: f.highIntent ? undefined : '1' })}
                          >
                            高意向
                          </button>
                        </div>
                      </>
                    )}
                    {admin && (
                      <select aria-label="负责人" value={f.ownerId || ''} onChange={(e) => change({ ownerId: e.target.value })}>
                        <option value="">全部负责人</option>
                        <option value="mine">我负责的</option>
                        {(rooms?.sales || queue?.sales || []).map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    )}
                    <TagFilter value={f.tagId || ''} onChange={(tagId) => change({ tagId })} />
                    <GradeFilter value={f.grades || ''} onChange={(grades) => change({ grades })} />
                    <div className="mi-wrap mi-views">
                      <button onClick={rememberView}>{savedView === null ? '保存我的视图' : '更新我的视图'}</button>
                      {savedView !== null && (
                        <>
                          <button onClick={applyView}>应用</button>
                          <button onClick={forgetView}>移除</button>
                        </>
                      )}
                    </div>
                    {viewStatus && <small role="status">{viewStatus}</small>}
                  </div>
                )}
              </>
            )}
          </div>
          <div className="mi-entries" ref={list} aria-busy={loading}>
            {failure && (
              <div className="mi-alert" role="alert">
                {failure}{' '}
                <button onClick={() => (page > 1 ? change({}) : changed())}>
                  <RefreshCw size={13} />
                  重试
                </button>
                <button onClick={reset}>重置筛选</button>
              </div>
            )}
            {loading ? (
              <p className="mi-note">正在加载…</p>
            ) : special ? (
              <>
                {f.filter === 'unmatched' && admin && (
                  <div className="mi-note">
                    {notice || '未关联的陌生号码需人工确认。'}
                    <button disabled={retrying} onClick={retry}>
                      {retrying ? '核对中…' : '重新匹配'}
                    </button>
                  </div>
                )}
                {queue?.numbers.map((r) => (
                  <button key={r.key} className="mi-thread-item" onClick={() => associate(r)}>
                    <span className="mi-thread-info">
                      <strong>{r.peerName || r.peerPhone || '待核对'}</strong>
                      <span>
                        {r.reason} · {r.count} 条
                      </span>
                      <span>{r.lastMessage}</span>
                    </span>
                  </button>
                ))}
                {queue?.pending.map((r) => (
                  <PendingItem
                    key={r.id}
                    item={r}
                    now={now}
                    timezone={timezone}
                    admin={admin}
                    active={selection.customer === r.id}
                    onOpen={() => selectRoom({ customer: r.id })}
                  />
                ))}
                {queue?.todo.map((r) => (
                  <TodoItem
                    key={r.id}
                    item={r}
                    timezone={timezone}
                    admin={admin}
                    active={selection.customer === r.id}
                    onOpen={() => selectRoom({ customer: r.id })}
                  />
                ))}
              </>
            ) : (
              items.map((r) => (
                <ThreadItem
                  key={r.platform + r.id}
                  item={r}
                  display={display}
                  zone={timezone}
                  now={now}
                  active={active(r)}
                  compact={hideRail}
                  group={f.group === 'POST'}
                  choose={() =>
                    r.kind === 'COMMENT' && r.postId && f.group === 'POST' ? post(r.postId) : selectRoom(targetFor(r))
                  }
                />
              ))
            )}
            {!loading && noRows && !failure && (
              <div className="mi-note">
                当前范围暂无记录<button onClick={reset}>查看全部</button>
              </div>
            )}
          </div>
          {(hasNext || page > 1) && (
            <div className="mi-pager">
              <button
                disabled={page < 2}
                aria-label="上一页"
                onClick={() => (history.state?.miPrev ? history.back() : change({}))}
              >
                <ChevronLeft size={16} />
              </button>
              {!hideRail && <span>第 {page} 页</span>}
              <button
                aria-label="下一页"
                disabled={!hasNext}
                onClick={() => {
                  navigate({ ...clearSelection, page: String(page + 1), ...(special ? {} : rooms?.next) }, true);
                  if (list.current) list.current.scrollTop = 0;
                }}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}
        </section>
        {chosen ? (
          <ChatThread
            key={JSON.stringify(selection)}
            {...props}
            selection={selection}
            singleWa={display.singleWa}
            businesses={rooms?.businesses || []}
            onOpen={selectRoom}
            onResolve={resolveRoom}
            onBack={close}
            onChanged={inboxChanged}
            fullscreen={full}
            toggleFullscreen={toggleFull}
            profile={profile}
            toggleProfile={toggleProfile}
            drawer={drawer}
            onPost={post}
          />
        ) : (
          <section className="mi-start">
            <Inbox size={32} strokeWidth={1.45} />
            <h2>
              {loading
                ? '正在整理会话'
                : counts?.pendingDm || counts?.pendingComments
                  ? '选择一条待回复消息'
                  : '查看会话与评论'}
            </h2>
            {items.length > 0 && !special && (
              <button className="mi-primary" onClick={() => selectRoom(targetFor(items[0]))}>
                <MessageSquareText size={16} />
                打开{items[0].name}的{items[0].kind === 'DM' ? '私信' : '评论'}
              </button>
            )}
            <p>查看消息会标记已读，回复和跟进计划独立保留。</p>
            {admin && (
              <div className="mi-links">
                <Link href="/settings/channels">Facebook 与 Instagram 授权</Link>
                <Link href="/settings/integrations/whatsapp">WhatsApp 业务号</Link>
              </div>
            )}
          </section>
        )}
      </div>
      {newChat && (
        <NewChatDialog
          onClose={() => create(false)}
          onPick={(id) => {
            create(false);
            selectRoom({ customer: id });
          }}
        />
      )}
      {link && (
        <LinkDialog
          number={link}
          onClose={() => associate(undefined)}
          onLinked={(id) => {
            associate(undefined);
            inboxChanged();
            if (id) selectRoom({ customer: id });
          }}
        />
      )}
    </div>
  );
}
