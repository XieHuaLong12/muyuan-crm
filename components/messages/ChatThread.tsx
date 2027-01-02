'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  ChevronDown,
  Clock3,
  Globe,
  LockKeyhole,
  Maximize2,
  Minimize2,
  PanelRight,
  RefreshCw,
  Search,
  ShieldCheck,
  UserRound,
  X,
} from 'lucide-react';
import { CrmPanel } from '@/components/crm-panel';
import { Dialog } from '@/components/ui/dialog';
import { api, ApiError } from '@/lib/client';
import { pollInbox } from './poll-inbox';
import { audienceLabel, languages, type MessageScope } from '@/lib/inbox-context';
import { socialStates, type SocialAudience, type SocialThread } from '@/lib/social-contract';
import { GradeControl } from './Grade';
import { TodoMarkBanner, TodoMarkButton } from './TodoMark';
import { MessageLog, MessageSearch } from './MessageLog';
import { RoomComposer } from './RoomComposer';
import { SocialContext, SocialControls, VisitorActions, submitSocial } from './SocialControls';
import {
  explain,
  platformClass,
  platformLabels,
  type Selection,
  type Channel,
  type ChannelProps,
  type DisplayMessage,
} from './RoomTypes';
import { formatTime, formatDateTime, initial, windowLeft, type Thread } from './types';
import { waReplyPolicy } from './wa-reply';
import { usePrivateRoom } from './usePrivateRoom';

async function loadThread(key: Selection, cursor?: string, signal?: AbortSignal): Promise<Channel> {
  if (key.social) {
    const path =
      'inbox/social/threads/' + encodeURIComponent(key.social) + (cursor ? '?cursor=' + encodeURIComponent(cursor) : '');
    return { type: 'social', thread: await api<SocialThread>(path, 'GET', undefined, signal) };
  }
  const params = new URLSearchParams({ customerId: key.customer || '', focus: '1' });
  if (key.conversation) params.set('conversationId', key.conversation);
  if (key.archive) params.set('archive', key.archive);
  if (key.businessKey) params.set('businessKey', key.businessKey);
  if (cursor) params.set('before', cursor);
  return { type: 'wa', thread: await api<Thread>('inbox/thread?' + params, 'GET', undefined, signal) };
}
function adapt(data: Channel): DisplayMessage[] {
  if (data.type === 'wa') return data.thread.messages.map((m) => ({ ...m, wa: m, deleted: m.messageType === 'DELETED' }));
  return data.thread.messages.map((m) => ({
    id: m.id,
    content: m.text,
    direction: m.direction,
    status: m.status,
    sentAt: m.sentAt,
    social: m,
    deleted: m.deleted,
    messageType: m.media?.kind || 'TEXT',
  }));
}
function pinned(channel: Channel): Selection {
  return channel.type === 'social'
    ? { social: channel.thread.id }
    : {
        customer: channel.thread.customer.id,
        conversation: channel.thread.activeRoom,
        archive: channel.thread.archive,
        businessKey: channel.thread.sending.businessKey || undefined,
      };
}
export function ChatThread(props: ChannelProps) {
  const [data, display] = useState<Channel>(),
    [error, fail] = useState(''),
    [offline, disconnect] = useState(false);
  const [audience, setAudience] = useState<SocialAudience>();
  const [history, prepend] = useState<DisplayMessage[]>([]),
    [next, page] = useState<string | null>();
  const { onResolve } = props;
  const first = useRef<Selection>(props.selection),
    seq = useRef(0),
    live = useRef(true),
    stable = useRef(''),
    switches = useRef(0);
  const poll = useRef<ReturnType<typeof pollInbox> | null>(null);
  const reload = useCallback(async () => { await poll.current?.refresh(); }, []);
  const load = useCallback(async (signal: AbortSignal) => {
    const order = ++seq.current;
    try {
      const fresh = await loadThread(first.current, undefined, signal);
      if (!live.current || order !== seq.current) return;
      const bound = pinned(fresh);
      // Resolve customer-only links before mounting drafts or marking a room as read.
      // The concrete URL survives reloads, back navigation and later incoming messages.
      if (
        !stable.current &&
        fresh.type === 'wa' &&
        (bound.conversation || bound.archive) &&
        (first.current.conversation !== bound.conversation || first.current.archive !== bound.archive)
      ) {
        onResolve(first.current, bound);
        return;
      }
      const stamp = JSON.stringify([
        bound,
        fresh.type === 'social'
          ? [fresh.thread.authVersion, fresh.thread.version]
          : [fresh.thread.sending.businessVersion, fresh.thread.sending.revision],
      ]);
      if (stamp !== stable.current) {
        stable.current = stamp;
        switches.current++;
        prepend([]);
        page(undefined);
      }
      first.current = bound;
      display(fresh);
      fail('');
      disconnect(false);
    } catch (e) {
      if (!live.current || order !== seq.current) return;
      if (e instanceof ApiError && [401, 403, 404, 409].includes(e.status || 0)) {
        display(undefined);
        prepend([]);
        page(undefined);
        switches.current++;
      }
      disconnect(true);
      fail(signal.aborted ? '会话加载超时，将自动重试' : explain(e));
    }
  }, [onResolve]);
  useEffect(() => {
    seq.current++;
    live.current = true;
    const reader = pollInbox(load, 12000);
    poll.current = reader;
    return () => {
      live.current = false;
      poll.current = null;
      reader.stop();
    };
  }, [load]);
  const latest = useMemo(() => (data ? adapt(data) : []), [data]);
  const messages = useMemo(() => {
    const seen = new Set(latest.map((m) => m.id));
    return [...history.filter((m) => !seen.has(m.id)), ...latest];
  }, [latest, history]);
  const cursor = next === undefined ? data?.thread.nextCursor : next;
  const [focus, jump] = useState<{ id: string; at: number }>();
  async function earlier(until?: string) {
    const turn = switches.current;
    let before = cursor,
      found = false;
    const visited = new Set<string>();
    do {
      if (!before || visited.has(before)) break;
      visited.add(before);
      const old = await loadThread(first.current, before);
      if (!live.current || turn !== switches.current) throw new Error('会话已更新，请重新查找。');
      const incoming = adapt(old);
      if (until) found = incoming.some((m) => m.id === until);
      prepend((prev) => [...incoming.filter((m) => !prev.some((p) => p.id === m.id)), ...prev]);
      before = old.thread.nextCursor;
      page(before);
    } while (until && !found);
    if (until && !found) throw new Error('原消息已变化或不可访问。');
  }
  async function locate(id: string) {
    if (!messages.some((m) => m.id === id)) await earlier(id);
    jump({ id, at: Date.now() });
  }
  const { onChanged } = props;
  const changed = useCallback(() => {
    void reload();
    onChanged();
  }, [reload, onChanged]);
  if (!data)
    return (
      <section className="mi-start" aria-busy={!error}>
        <button onClick={props.onBack}>
          <ArrowLeft size={16} />
          返回收件箱
        </button>
        {error ? (
          <>
            <p role="alert">{error}</p>
            <button onClick={reload}>重新加载</button>
          </>
        ) : (
          <p>正在核对会话与账号权限…</p>
        )}
      </section>
    );
  const t = data.thread;
  const scope: MessageScope =
    data.type === 'wa'
      ? {
          platform: 'WHATSAPP',
          customerId: data.thread.customer.id,
          conversationId: data.thread.activeRoom,
          archive: data.thread.archive,
          businessKey: data.thread.sending.businessKey || undefined,
          audience: 'DM',
        }
      : {
          platform: 'SOCIAL',
          threadId: data.thread.id,
          assetId: data.thread.assetId,
          audience: data.thread.kind === 'COMMENT' ? audience || 'PUBLIC' : 'DM',
        };
  return (
    <RoomSurface
      key={JSON.stringify(scope)}
      {...props}
      channel={data}
      messages={messages}
      scope={scope}
      focus={focus}
      changeAudience={setAudience}
      changed={changed}
      older={() => earlier()}
      more={!!cursor}
      locate={locate}
      offline={offline}
      error={error}
      onReload={reload}
      version={'version' in t ? String(t.version) : JSON.stringify([t.sending.businessVersion, t.sending.revision])}
    />
  );
}

function RoomSurface(
  props: ChannelProps & {
    channel: Channel;
    scope: MessageScope;
    messages: DisplayMessage[];
    error: string;
    offline: boolean;
    version: string;
    more: boolean;
    older: () => Promise<void>;
    locate: (id: string) => Promise<void>;
    changeAudience: (v: SocialAudience) => void;
    focus?: { id: string; at: number };
    onReload: () => Promise<void>;
    changed: () => void;
  },
) {
  const { channel, scope, messages, actorId, isolated, timezone: zone, admin, onChanged, changed, version } = props;
  const wa = channel.type === 'wa' ? channel.thread : null,
    s = channel.type === 'social' ? channel.thread : null,
    c = wa?.customer;
  const customerId = c?.id || s?.customerId;
  const container = useRef<HTMLElement>(null),
    readVersion = useRef(''),
    summary = useRef(() => {}),
    health = useRef(() => {});
  const p = usePrivateRoom(actorId, scope, messages, version, isolated);
  const [search, setSearch] = useState(false),
    [tools, showTools] = useState(false),
    [info, tell] = useState(''),
    [error, fail] = useState('');
  const [request, ask] = useState<{ text: string; at: number }>(),
    [retry, take] = useState<{ m: DisplayMessage; at: number }>();
  const hasLoaded = !!p.info;
  const markRead = p.markRead;
  const lastIn = messages.filter((m) => m.direction === 'INBOUND' && !m.deleted).at(-1)?.id;
  useEffect(() => {
    if (!hasLoaded || document.hidden || props.offline || !lastIn) return;
    if (s) {
      if (s.unread && s.capabilities.READ.allowed && readVersion.current !== version) {
        readVersion.current = version;
        submitSocial(s, { kind: 'READ' })
          .then(() => onChanged())
          .catch((e) => {
            readVersion.current = '';
            fail(explain(e));
          });
      }
    } else
      void markRead(lastIn).then((updated) => {
        if (updated) onChanged();
      });
  }, [s, lastIn, hasLoaded, markRead, version, onChanged, props.offline]);
  const onSummary = useCallback((fn: () => void) => {
    summary.current = fn;
  }, []);
  const onHealth = useCallback((fn: () => void) => {
    health.current = fn;
  }, []);
  const choose = async (a: SocialAudience) => {
    if (a === scope.audience) return;
    await p.flush();
    if (p.edits.current !== p.saved.current) {
      fail('本稿尚未保存，请先处理保存错误。');
      return;
    }
    props.changeAudience(a);
  };
  const audience = scope.audience,
    comment = s?.kind === 'COMMENT';
  const name = c?.remarkName || c?.name || s?.name || '待确认';
  const permission = s?.capabilities[audience];
  const expiry = wa?.window.expiresAt || permission?.expiresAt || null;
  const left = windowLeft(expiry);
  const reply = wa && waReplyPolicy(wa, props.offline);
  const [, refreshWindow] = useState(0);
  useEffect(() => {
    if (!reply?.open || !expiry) return;
    const timer = window.setTimeout(() => refreshWindow(n => n + 1), Math.max(0, Date.parse(expiry) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [reply?.open, expiry]);
  const blocked = reply?.blocked ?? (props.offline
    ? '连接中断，需重新加载核对'
    : permission?.allowed ? '' : permission?.reason || '请先核对平台权限');
  const status =
    comment && audience === 'PUBLIC'
      ? '公开可见'
      : (reply?.open ?? !!left?.minutes)
        ? '窗口剩余 ' + (left?.minutes ? left.text : '不足 1 分钟')
        : expiry && (!wa || wa.window.status !== 'UNKNOWN')
          ? '窗口已关闭'
          : '暂无有效窗口';
  const hideAccount = !!props.singleWa && !!wa?.activeRoom && !wa.archive && wa.sending.businessKey === props.singleWa;
  const profile = (
    <div className="mi-profile-content">
      {!props.drawer && (
        <header>
          <strong>{customerId ? '客户资料' : '社交访客'}</strong>
          <button onClick={props.toggleProfile} aria-label="收起资料">
            <X size={17} />
          </button>
        </header>
      )}
      {s && !customerId && (
        <>
          <div className="mi-visitor-name">
            <span className={platformClass(s.platform)}>{initial(name)}</span>
            <div>
              <strong>{name}</strong>
              <small>
                {platformLabels[s.platform]} · {s.assetName}
              </small>
            </div>
          </div>
          <VisitorActions thread={s} changed={changed} zone={zone} />
        </>
      )}
      {customerId && (
        <CrmPanel
          key={customerId}
          id={customerId}
          admin={admin}
          tz={zone}
          chat
          social={!!s}
          conversation={wa?.activeRoom}
          hideBusinessAccount={hideAccount}
          revision={messages.length}
          onChanged={(message) => {
            tell(message);
            changed();
          }}
          onAsk={
            audience === 'DM'
              ? (text) => {
                  if (props.drawer) props.toggleProfile();
                  ask({ text, at: Date.now() });
                }
              : undefined
          }
          more={s ? <VisitorActions thread={s} changed={changed} zone={zone} /> : undefined}
        />
      )}
      {s && <SocialControls thread={s} zone={zone} changed={changed} admin={admin} />}
    </div>
  );
  return (
    <>
      <section className="mi-room" aria-label={name + '的会话'} ref={container}>
        <header className="mi-room-head">
          <div className="mi-flex">
            <button aria-label="返回会话列表" title="返回会话列表" onClick={props.onBack}>
              <ArrowLeft size={17} />
            </button>
            {wa && c ? (
              <GradeControl
                customerId={c.id}
                grade={c.leadGrade}
                reason={c.leadGradeReason}
                source={c.leadGradeSource}
                gradedAt={c.leadGradedAt}
                suggestion={wa.gradeSuggestion}
                timezone={zone}
                onChanged={changed}
              />
            ) : (
              s && <span className={platformClass(s.platform)}>{initial(name)}</span>
            )}
            <div className="mi-heading">
              <h2>{name}</h2>
              {!hideAccount && (
                <span>
                  {s ? platformLabels[s.platform] + (comment ? ' 评论' : ' 私信') : 'WhatsApp'} ·{' '}
                  {s?.assetName || wa?.sending.alias || '未选业务号'}
                </span>
              )}
            </div>
            <button aria-label="搜索会话内消息" title="搜索会话内消息" onClick={() => setSearch(true)}>
              <Search size={17} />
            </button>
            <button
              aria-label={props.fullscreen ? '退出全屏' : '全屏会话'}
              onClick={props.toggleFullscreen}
              className="mi-desktop"
            >
              {props.fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
            <button
              aria-label={props.profile ? '收起客户资料' : '查看客户资料'}
              aria-expanded={props.profile}
              onClick={props.toggleProfile}
            >
              {props.drawer ? <UserRound size={18} /> : <PanelRight size={17} />}
            </button>
          </div>
          <div className="mi-context-row">
            <button
              className="mi-pill"
              onClick={() => showTools(!tools)}
              aria-expanded={tools}
              title="查看业务号、窗口与服务状态"
            >
              <Clock3 size={13} />
              {status}
              <ChevronDown size={12} />
            </button>
            <select
              aria-label="客户语言"
              disabled={!p.info || p.changingLanguage}
              title={p.info?.preference.source}
              value={p.info?.preference.language || ''}
              onChange={(e) => void p.preference({ language: e.target.value })}
            >
              <option value="">{p.info?.preference.suggested ? '自动 · ' + p.info.preference.suggested : '选择语言'}</option>
              {languages.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
            <label className="mi-check">
              <input
                type="checkbox"
                disabled={!p.info}
                checked={!!p.info?.preference.autoTranslate}
                onChange={(e) => void p.preference({ autoTranslate: e.target.checked })}
              />
              自动翻译
            </label>
            {s && (
              <button aria-label="互动处理" onClick={() => showTools(true)}>
                处理
              </button>
            )}
          </div>
          {comment && (
            <div className="mi-audience" role="group" aria-label="回复受众">
              {(['PUBLIC', 'INVITE'] as const).map((a) => (
                <button key={a} aria-pressed={audience === a} onClick={() => void choose(a)}>
                  {a === 'PUBLIC' ? <Globe size={14} /> : <LockKeyhole size={14} />}
                  {audienceLabel[a]}
                </button>
              ))}
              <small>{audience === 'PUBLIC' ? '所有人可见' : s.invited ? '本次已邀请' : '仅对方可见 · 一次'}</small>
            </div>
          )}
        </header>
        <Dialog open={tools} onClose={() => showTools(false)} title="会话与处理状态" className="mi-dialog">
          <div className="mi-form">
            <strong>
              {name} · {audienceLabel[audience]}
            </strong>
            {s && (
              <p>
                {platformLabels[s.platform]} · {s.assetName} · {comment ? '评论' : '私信'}
              </p>
            )}
            {wa && c && (
              <>
                <p>
                  {[wa.sending.brand, wa.sending.alias || '未选业务号', wa.sending.businessNumber].filter(Boolean).join(' · ')}
                  {wa.archive ? ' · 只读历史' : ' → ' + (wa.sending.recipient || c.whatsapp || c.phone || '待确认号码')}
                </p>
                <p>
                  {c.country} {c.contactTimezone ? '· 当地时间 ' + formatTime(new Date().toISOString(), c.contactTimezone) : ''}
                </p>
                <p>
                  {wa.archive
                    ? '历史消息不能直接回复。切换业务号后请重新核对收件人。'
                    : (wa.sending.templates ? '可选择已审核模板' : '当前通道不提供审核模板') +
                      ' · ' +
                      (wa.sending.optedOut ? '禁联' : '发送前将再次核对授权和联系人')}
                </p>
                <label>
                  切换业务号
                  <select
                    value={wa.sending.businessKey || ''}
                    onChange={(e) => {
                      if (e.target.value) props.onOpen({ customer: c.id, businessKey: e.target.value });
                    }}
                  >
                    <option value="">请选择</option>
                    {props.businesses
                      .filter((b) => b.mode !== 'REVOKED')
                      .map((b) => (
                        <option key={b.key} value={b.key}>
                          {b.alias} · {b.brand} {b.reason}
                        </option>
                      ))}
                  </select>
                </label>
                <TodoMarkButton customerId={c.id} mark={wa.pendingMark} timezone={zone} onChanged={changed} />
                {admin && <Link href="/settings/integrations/whatsapp">核对 WhatsApp 业务号</Link>}
              </>
            )}
            <p>
              {status} {expiry && ' · ' + formatDateTime(expiry, zone)} {blocked}
            </p>
            <p>语言依据　{p.info?.preference.language ? '人工选择' : p.info?.preference.source || '待读取'}</p>
            <div className="mi-wrap">
              <button
                onClick={() => {
                  showTools(false);
                  health.current();
                }}
              >
                模型状态
              </button>
              <button
                onClick={() => {
                  showTools(false);
                  void props.onReload();
                  p.reload();
                }}
              >
                <RefreshCw size={14} />
                刷新会话
              </button>
            </div>
            {s && (
              <>
                <VisitorActions thread={s} changed={changed} zone={zone} />
                <SocialControls thread={s} changed={changed} admin={admin} zone={zone} />
              </>
            )}
          </div>
        </Dialog>
        {(props.error || error) && (
          <div className="mi-alert" role="alert">
            {props.error || error}
            <button
              onClick={() => {
                fail('');
                void props.onReload();
              }}
            >
              重新核对
            </button>
          </div>
        )}
        {info && (
          <div role="status" className="mi-receipt">
            {info}
            <button title="关闭提示" onClick={() => tell('')}>
              <X size={13} />
            </button>
          </div>
        )}
        <div className="mi-context-row mi-brief">
          <button
            onClick={() => summary.current()}
            disabled={!p.readyToSend || !messages.length || !customerId || audience !== 'DM'}
            title="按需生成有引用的交接摘要"
          >
            <ShieldCheck size={14} />
            会话交接
          </button>
          {s ? (
            <small>
              {socialStates[s.assetState]} · {s.customerId ? '已关联' : '访客'}
              {s.pendingSince ? ' · 待回复' : ''}
            </small>
          ) : (
            <small>
              {c?.country} {c?.contactTimezone && ' · 当地 ' + formatTime(new Date().toISOString(), c.contactTimezone)}
            </small>
          )}
          <button onClick={() => health.current()}>模型状态</button>
        </div>
        {wa?.pendingMark && (
          <TodoMarkBanner customerId={wa.customer.id} mark={wa.pendingMark} timezone={zone} onChanged={changed} />
        )}
        {wa && !wa.activeRoom && !wa.archive && (
          <div className="mi-alert">
            首联需选业务号和可用模板。
            <button onClick={() => showTools(true)}>{wa.sending.alias || '选择业务号'}</button>
          </div>
        )}
        <MessageLog
          zone={zone}
          controller={p}
          name={name}
          messages={messages}
          customerId={customerId}
          changed={changed}
          more={props.more}
          older={props.older}
          focus={props.focus}
          onRetry={(m) => take({ m, at: Date.now() })}
          header={s && <SocialContext thread={s} admin={admin} zone={zone} onOpen={props.onOpen} onPost={props.onPost} />}
        />
        <RoomComposer
          {...props}
          controller={p}
          channel={channel}
          actorId={actorId}
          customerId={customerId}
          scope={scope}
          retry={retry}
          request={request}
          blocked={blocked}
          canTemplate={!!reply?.canTemplate}
          container={container}
          onSummary={onSummary}
          onHealth={onHealth}
        />
        {search && <MessageSearch controller={p} zone={zone} onClose={() => setSearch(false)} locate={props.locate} />}
      </section>
      {props.profile &&
        (props.drawer ? (
          <Dialog open title={customerId ? '客户资料' : '访客资料'} className="mi-drawer crm-v3" onClose={props.toggleProfile}>
            {profile}
          </Dialog>
        ) : (
          <aside className="mi-profile" aria-label="资料与跟进">
            {profile}
          </aside>
        ))}
    </>
  );
}
