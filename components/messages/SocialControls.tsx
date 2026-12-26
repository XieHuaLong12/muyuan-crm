'use client';
import Link from 'next/link';
import Image from 'next/image';
import type { SocialCommentGroup, SocialCommentPage, SocialPostPreview } from '@/lib/social-contract';
import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, ChevronRight, ExternalLink, ShieldCheck } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { api } from '@/lib/client';
import {
  socialCategories,
  socialStates,
  type SocialActionInput,
  type SocialActionResult,
  type SocialActionKind,
  type SocialCategory,
  type SocialIdentityInput,
  type SocialIdentityResult,
  type SocialThread,
} from '@/lib/social-contract';
import { explain, platformLabels, type Selection } from './RoomTypes';
import { formatDateTime, requestId } from './types';

const actions: Record<SocialActionKind, string> = {
  READ: '已读',
  SKIP: '忽略本条',
  RESTORE: '恢复本条',
  CATEGORIZE: '分类',
  HIDE: '隐藏评论',
  UNHIDE: '恢复显示',
  LIKE: '点赞',
  VERIFY: '核实私邀资格',
  PUBLIC: '公开回复',
  INVITE: '私下邀请',
  DM: '私信',
};
const resultLabels = { DONE: '已处理', PENDING: '处理中', SENT: '平台已确认', UNKNOWN: '结果待核实', FAILED: '未成功' };
export function submitSocial(
  t: SocialThread,
  patch: Omit<SocialActionInput, 'threadId' | 'version' | 'authVersion' | 'requestId'> & { requestId?: string },
) {
  const req: SocialActionInput = {
    threadId: t.id,
    version: t.version,
    authVersion: t.authVersion,
    requestId: requestId(),
    ...patch,
  };
  return api<SocialActionResult>('inbox/social/actions', 'POST', req);
}

type Common = { thread: SocialThread; zone: string; changed: () => void };
const identityLabels = {
  LINK: '关联已有客户',
  CREATE: '新建客户',
  UNLINK: '撤销关联',
  IGNORE: '忽略此访客',
  RESTORE: '恢复访客',
  DEFER: '暂缓处理',
  INQUIRY: '确认询盘',
};
type IdentityKind = keyof typeof identityLabels;
type CustomerPick = { id: string; name: string; companyName: string; country: string };
export function VisitorActions({ thread: t, changed, zone }: { thread: SocialThread; changed: () => void; zone: string }) {
  const [kind, choose] = useState<IdentityKind>(),
    [error, fail] = useState(''),
    [busy, wait] = useState(false);
  const [name, setName] = useState(t.name),
    [phone, setPhone] = useState(''),
    [q, search] = useState(''),
    [reason, setReason] = useState('');
  const [rows, setRows] = useState<CustomerPick[]>([]),
    [customerId, pick] = useState(''),
    [inquiry, mark] = useState(false);
  const [messageId, which] = useState(''),
    [inquiryId, setExisting] = useState(''),
    [loading, load] = useState(false);
  const [preview, setPreview] = useState<{ req: SocialIdentityInput; response: SocialIdentityResult }>(),
    [notice, tell] = useState('');
  const version = t.version,
    authVersion = t.authVersion;
  useEffect(() => {
    if (kind !== 'LINK' || !q.trim()) {
      setRows([]);
      return;
    }
    let live = true;
    load(true);
    const timer = setTimeout(
      () =>
        api<{ rows: CustomerPick[] }>('crm/customer-list', 'POST', { filter: { q: q.trim(), group: 'all', pageSize: 10 } })
          .then((data) => {
            if (live) {
              setRows(data.rows);
              fail('');
            }
          })
          .catch((e) => {
            if (live) fail(explain(e));
          })
          .finally(() => {
            if (live) load(false);
          }),
      240,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, kind]);
  function open(value?: IdentityKind) {
    choose(value);
    setPreview(undefined);
    fail('');
    search('');
    pick('');
    setReason('');
    mark(false);
    setExisting('');
    which('');
    setPhone('');
    setName(t.name);
  }
  async function execute() {
    if (!kind || busy) return;
    wait(true);
    fail('');
    try {
      const req: SocialIdentityInput = preview
        ? { ...preview.req, proof: preview.response.proof }
        : {
            threadId: t.id,
            version,
            authVersion,
            kind,
            ...(kind === 'LINK'
              ? { customerId, inquiry }
              : kind === 'CREATE'
                ? { name, inquiry, phone: phone || undefined }
                : {}),
            ...(kind === 'INQUIRY' || inquiry
              ? { messageId: messageId || undefined, inquiryId: inquiryId.trim() || undefined }
              : {}),
            reason: reason.trim() || undefined,
          };
      const response = await api<SocialIdentityResult>('inbox/social/identities', 'POST', req);
      if (response.confirmed) {
        tell(response.message);
        open();
        changed();
      } else setPreview({ req, response });
    } catch (e) {
      fail(explain(e));
      setPreview(undefined);
    } finally {
      wait(false);
    }
  }
  const buttons: IdentityKind[] =
    t.visitorStatus === 'IGNORED' ? ['RESTORE'] : t.customerId ? ['INQUIRY', 'UNLINK'] : ['LINK', 'CREATE', 'DEFER', 'IGNORE'];
  return (
    <section className="mi-identity">
      <strong>
        {t.customerId
          ? '身份已关联'
          : t.visitorStatus === 'IGNORED'
            ? '已忽略访客'
            : t.visitorStatus === 'DEFERRED'
              ? '暂缓建档'
              : '待确认访客'}
      </strong>
      {!t.customerId && <p>同名不会自动合并。确认身份后，可将本账号下的互动关联到客户。</p>}
      {t.inquiryId && <p>本次询盘已记录</p>}
      {t.canIdentify ? (
        <div className="mi-wrap">
          {buttons.map((k) => (
            <button key={k} onClick={() => open(k)}>
              {identityLabels[k]}
            </button>
          ))}
        </div>
      ) : (
        <p>需要此账号的访客核对权限。</p>
      )}
      {notice && <p role="status">{notice}</p>}
      <Dialog open={!!kind} onClose={() => open()} title={kind ? identityLabels[kind] : '访客'} className="mi-dialog">
        {kind && (
          <div className="mi-form">
            <p>
              {platformLabels[t.platform]} · {t.assetName} · {t.name}
            </p>
            {preview ? (
              <>
                <h3>确认影响范围</h3>
                <p>{preview.response.message}</p>
                <p>
                  本账号下共 {preview.response.threads} 条互动 · {preview.response.name}
                </p>
                <p>
                  {preview.response.from} → {preview.response.to}
                </p>
                {(preview.req.version !== version || preview.req.authVersion !== authVersion) && (
                  <p role="alert">会话已更新，请重新核对。</p>
                )}
                <div className="mi-flex">
                  <button onClick={() => setPreview(undefined)}>返回修改</button>
                  <button
                    className="mi-primary"
                    disabled={busy || preview.req.version !== version || preview.req.authVersion !== authVersion}
                    onClick={execute}
                  >
                    确认{identityLabels[kind]}
                  </button>
                </div>
              </>
            ) : (
              <>
                {kind === 'LINK' && (
                  <>
                    <label>
                      查找有权查看的客户
                      <input
                        value={q}
                        maxLength={100}
                        onChange={(e) => {
                          search(e.target.value);
                          pick('');
                        }}
                        placeholder="客户、公司或号码"
                      />
                    </label>
                    <div className="mi-results">
                      {loading
                        ? '查找中…'
                        : rows.map((c) => (
                            <button key={c.id} aria-pressed={c.id === customerId} onClick={() => pick(c.id)}>
                              <strong>{c.name}</strong> {c.companyName} · {c.country}
                              {c.id === customerId && <Check size={15} />}
                            </button>
                          ))}
                      {!loading && q && !rows.length && <p>没有符合条件的客户</p>}
                    </div>
                  </>
                )}
                {kind === 'CREATE' && (
                  <>
                    <label>
                      客户姓名
                      <input maxLength={190} value={name} onChange={(e) => setName(e.target.value)} />
                    </label>
                    <label>
                      已核实的电话（可选）
                      <input
                        type="tel"
                        maxLength={40}
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="+ 国家码和号码"
                      />
                    </label>
                  </>
                )}
                {(kind === 'CREATE' || kind === 'LINK') && (
                  <label className="mi-check">
                    <input type="checkbox" checked={inquiry} onChange={(e) => mark(e.target.checked)} />
                    同时确认本次询盘
                  </label>
                )}
                {(kind === 'INQUIRY' || inquiry) && (
                  <>
                    <label>
                      询盘依据
                      <select value={messageId} onChange={(e) => which(e.target.value)}>
                        <option value="">本次最近一条来信</option>
                        {t.messages
                          .filter((m) => m.direction === 'INBOUND' && !m.deleted)
                          .map((m) => (
                            <option value={m.id} key={m.id}>
                              {formatDateTime(m.sentAt, zone)} {m.text.slice(0, 70)}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      关联已有询盘（可选）
                      <input
                        value={inquiryId}
                        maxLength={191}
                        onChange={(e) => setExisting(e.target.value)}
                        placeholder="询盘编号或来源事件标识"
                      />
                    </label>
                  </>
                )}
                <label>
                  处理原因 {['IGNORE', 'UNLINK'].includes(kind) ? '（必填）' : '（可选）'}
                  <textarea value={reason} maxLength={400} onChange={(e) => setReason(e.target.value)} />
                </label>
                <button
                  className="mi-primary"
                  disabled={
                    busy ||
                    (kind === 'LINK' && !customerId) ||
                    (kind === 'CREATE' && !name.trim()) ||
                    (['UNLINK', 'IGNORE'].includes(kind) && !reason.trim())
                  }
                  onClick={execute}
                >
                  {busy ? '正在核对…' : '预览影响'}
                </button>
              </>
            )}
            {error && (
              <p className="mi-alert" role="alert">
                {error}
              </p>
            )}
          </div>
        )}
      </Dialog>
    </section>
  );
}

export function SocialContext({
  thread: t,
  onOpen,
  onPost,
  admin,
  zone,
}: {
  thread: SocialThread;
  onOpen: (s: Selection) => void;
  onPost: (id: string) => void;
  admin: boolean;
  zone: string;
}) {
  const { post, parent, related, currentComment } = t;
  const key = [t.id, t.authVersion, t.version, t.contextVersion, t.replyCount, t.otherCount].join('.');
  const [context, show] = useState<{ key: string; group: SocialCommentGroup; page: SocialCommentPage }>();
  const [preview, reveal] = useState<{ key: string; data: SocialPostPreview }>();
  const [pending, wait] = useState(''),
    [notice, tell] = useState<{ key: string; text: string }>();
  const [unavailable, hideImage] = useState('');
  const active = context?.key === key ? context : undefined;
  const latest = preview?.key === key ? preview.data : null;
  const checking = pending === key;
  const titles: Record<string, string> = {
    POST: '普通帖',
    PROMOTED: '推广帖',
    AD: '广告帖',
    REEL: 'Reel',
    LIVE: '直播',
    STORY: '快拍',
    UNKNOWN: '原帖类型待核实',
  };
  const content = latest || post;
  const full = content?.text || content?.title || '';
  const summary = Array.from(full).slice(0, 112).join('');
  const contentId = post?.externalId || t.commentId;
  const replyPage: SocialCommentPage = {
    items: t.replies,
    count: t.replyCount,
    nextCursor: t.repliesNextCursor,
    version: t.version,
    authVersion: t.authVersion,
  };
  const adLink = (id: string) =>
    admin && /^[a-zA-Z0-9_.-]{1,191}$/.test(id) && !['.', '..'].includes(id) ? (
      <Link prefetch={false} key={id} href={'/analytics/ads/' + encodeURIComponent(id)}>
        广告 {id}
        <ArrowUpRight size={13} />
      </Link>
    ) : null;
  async function copy() {
    if (!contentId) return;
    try {
      await navigator.clipboard.writeText(contentId);
      tell({ key, text: '已复制' + (post ? '原帖' : '评论') + ' ID' });
    } catch {
      tell({ key, text: '请手动复制' + (post ? '原帖' : '评论') + ' ID　' + contentId });
    }
  }
  async function original() {
    if (checking || !t.postPreviewAllowed) return;
    if (latest) {
      reveal(undefined);
      return;
    }
    wait(key);
    tell(undefined);
    hideImage('');
    try {
      const data = await api<SocialPostPreview>('inbox/social/cover', 'POST', {
        threadId: t.id,
        version: t.version,
        authVersion: t.authVersion,
      });
      reveal({ key, data });
    } catch (error) {
      tell({ key, text: explain(error) });
    } finally {
      wait('');
    }
  }
  async function expand(group: SocialCommentGroup, more = false) {
    if (checking) return;
    if (!more && active?.group === group) {
      show(undefined);
      return;
    }
    if (!more && group === 'REPLIES') {
      show({ key, group, page: replyPage });
      return;
    }
    const prior = more && active?.group === group ? active.page : null;
    const q = new URLSearchParams({ group, version: String(t.version), authVersion: String(t.authVersion), limit: '8' });
    if (prior?.nextCursor) q.set('cursor', prior.nextCursor);
    wait(key);
    tell(undefined);
    try {
      const page = await api<SocialCommentPage>('inbox/social/threads/' + encodeURIComponent(t.id) + '/comments?' + q);
      const seen = new Set(prior?.items.map((r) => r.id));
      show({ key, group, page: { ...page, items: [...(prior?.items || []), ...page.items.filter((r) => !seen.has(r.id))] } });
    } catch (error) {
      show(undefined);
      tell({ key, text: explain(error) });
    } finally {
      wait('');
    }
  }
  const rowStyle = {
    whiteSpace: 'normal',
    height: 'auto',
    width: '100%',
    maxWidth: '100%',
    minWidth: 0,
    overflowWrap: 'anywhere',
    textAlign: 'left',
    justifyContent: 'flex-start',
  } as const;
  return (
    <>
      {t.kind === 'COMMENT' && (
        <section className="mi-post" aria-label="原帖与楼层" style={{ overflowWrap: 'anywhere' }}>
          <div className="mi-wrap">
            <strong>{post?.deleted ? '原帖已删除' : !content ? '原帖暂不可用' : titles[content.kind] || titles.UNKNOWN}</strong>
            <small>{t.assetName}</small>
            {content && !post?.deleted && (
              <small>
                {content.publishedAt ? (
                  <time dateTime={content.publishedAt}>{formatDateTime(content.publishedAt, zone)} 发布</time>
                ) : (
                  '发布时间待核实'
                )}
              </small>
            )}
          </div>
          {post?.deleted ? (
            <p>原帖与附件已撤回，请到原平台核对。</p>
          ) : (
            <>
              {content ? (
                <div>
                  {latest?.image && unavailable !== key && (
                    <Image
                      src={latest.image}
                      alt="原帖封面"
                      width={128}
                      height={88}
                      unoptimized
                      style={{ objectFit: 'contain', maxWidth: '100%', borderRadius: 6 }}
                      onError={() => hideImage(key)}
                    />
                  )}
                  {latest?.reason && <small>{latest.reason}</small>}
                  {unavailable === key && <small>封面已失效，请在原平台核对。</small>}
                  {latest?.changed && <div className="mi-alert">原帖内容已变动，请先核对最新原文再回复。</div>}
                  {full ? (
                    <p dir="auto">
                      {summary}
                      {summary !== full ? '…' : ''}
                    </p>
                  ) : (
                    <small>暂未取得原帖正文。</small>
                  )}
                  {summary !== full && (
                    <details>
                      <summary>展开完整原文</summary>
                      <p dir="auto">{full}</p>
                    </details>
                  )}
                </div>
              ) : (
                <small>本次回调未提供可核实的原帖编号，请按评论 ID 到原平台查找。</small>
              )}
              <div className="mi-wrap">
                {content?.url ? (
                  <a href={content.url} target="_blank" rel="noopener noreferrer">
                    打开原帖
                    <ExternalLink size={13} />
                  </a>
                ) : (
                  contentId && (
                    <button type="button" onClick={() => void copy()}>
                      复制{post ? '原帖' : '评论'} ID
                    </button>
                  )
                )}
                {t.postPreviewAllowed && (
                  <button type="button" disabled={checking} onClick={() => void original()}>
                    {latest ? '收起原帖预览' : '核对原帖与封面'}
                  </button>
                )}
                {t.postId && (
                  <button type="button" onClick={() => onPost(t.postId!)}>
                    查看同帖评论
                    <ChevronRight size={13} />
                  </button>
                )}
              </div>
              {t.adId ? (
                adLink(t.adId) || <small>此条互动附有广告来源证据</small>
              ) : post?.adCandidates.length ? (
                <small>同帖关联 {post.adCandidates.length} 条候选广告，此条互动待归因</small>
              ) : (
                <small>{t.source === 'ORGANIC' ? '已核实自然互动' : '暂无可核实的广告来源'}</small>
              )}
              {admin && post && post.adCandidates.some((id) => id !== t.adId) && (
                <details>
                  <summary>核对同帖候选广告</summary>
                  <div className="mi-wrap">{post.adCandidates.filter((id) => id !== t.adId).map(adLink)}</div>
                  <small>仅供核对，不将本次转化分摊给候选广告。</small>
                </details>
              )}
            </>
          )}
          {parent ? (
            <button type="button" style={rowStyle} onClick={() => onOpen({ social: parent.id })}>
              <span style={{ minWidth: 0 }}>
                父评论 · {parent.name}　<bdi>{parent.text}</bdi>
              </span>
              <ChevronRight size={13} />
            </button>
          ) : (
            t.hasParent && <small>父评论尚未同步、已删除或不可访问。</small>
          )}
          {currentComment && (
            <div className="mi-wrap">
              <strong>当前评论 · {currentComment.name}</strong>
              {currentComment.sentAt && <small>{formatDateTime(currentComment.sentAt, zone)}</small>}
              {t.handledAt && <small>{t.assetName} 已公开回复</small>}
            </div>
          )}
          {(t.replyCount > 0 || t.otherCount > 0) && (
            <div className="mi-wrap">
              {t.replyCount > 0 && (
                <button
                  type="button"
                  disabled={checking}
                  aria-expanded={active?.group === 'REPLIES'}
                  onClick={() => void expand('REPLIES')}
                >
                  楼中楼 · {t.replyCount}
                </button>
              )}
              {t.otherCount > 0 && (
                <button
                  type="button"
                  disabled={checking}
                  aria-expanded={active?.group === 'OTHER'}
                  onClick={() => void expand('OTHER')}
                >
                  同帖其他评论 · {t.otherCount}
                </button>
              )}
            </div>
          )}
          {active && (
            <div
              style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', maxHeight: 'min(36vh,300px)', overflowY: 'auto' }}
              role="group"
              aria-label={active.group === 'REPLIES' ? '子回复' : '同帖其他评论'}
            >
              {active.page.items.map((r) => (
                <button type="button" style={rowStyle} key={r.id} onClick={() => onOpen({ social: r.id })}>
                  <span style={{ minWidth: 0 }}>
                    {r.name} · {r.pending ? '待处理' : '已处理'}　<bdi>{r.text}</bdi>
                  </span>
                  <ChevronRight size={13} />
                </button>
              ))}
              {active.page.nextCursor && (
                <button type="button" disabled={checking} onClick={() => void expand(active.group, true)}>
                  查看更多（{active.page.items.length}/{active.page.count}）
                </button>
              )}
            </div>
          )}
          {checking && <small role="status">正在核对…</small>}
          {notice?.key === key && <small role="status">{notice.text}</small>}
        </section>
      )}
      {related && (
        <button className="mi-related" onClick={() => onOpen({ social: related.id })}>
          {t.kind === 'COMMENT' ? '查看回流私信' : '查看来源评论'} · {related.name} <ArrowUpRight size={14} />
        </button>
      )}
      {t.gapSince && <div className="mi-alert">自 {formatDateTime(t.gapSince, zone)} 存在同步缺口。请在原平台核对。</div>}
      {t.actions
        .filter((a) => a.status === 'UNKNOWN' || a.status === 'PENDING')
        .map((a) => (
          <div key={a.id} className="mi-alert">
            {actions[a.kind]} · {resultLabels[a.status]}　{a.reason || '核对前请勿重发。'}
          </div>
        ))}
    </>
  );
}
export function SocialControls({ thread: t, changed, zone, admin }: Common & { admin: boolean }) {
  const [busy, setBusy] = useState(false),
    [error, fail] = useState(''),
    [notice, tell] = useState('');
  const [op, choose] = useState<SocialActionKind>(),
    [reason, setReason] = useState('');
  const [bound, bind] = useState(0);
  const targets: SocialActionKind[] =
    t.kind === 'COMMENT'
      ? [t.threadIgnored ? 'RESTORE' : 'SKIP', 'VERIFY', 'LIKE', t.hidden ? 'UNHIDE' : 'HIDE']
      : [t.threadIgnored ? 'RESTORE' : 'SKIP'];
  async function act(kind: SocialActionKind, category?: SocialCategory) {
    if (busy) return;
    setBusy(true);
    fail('');
    tell('');
    try {
      const result = await submitSocial(t, { kind, category, confirmed: true, reason: reason.trim() || undefined });
      tell([actions[kind], resultLabels[result.status], result.reason].filter(Boolean).join(' · '));
      choose(undefined);
      setReason('');
      changed();
    } catch (e) {
      fail(explain(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mi-platform-tools">
      <strong>
        {platformLabels[t.platform]} · {t.assetName}
      </strong>
      <div>
        {t.brand} · {socialStates[t.assetState]}
      </div>
      <div>
        来源　
        {(
          {
            UNKNOWN: '待核实',
            UNATTRIBUTED: '待归因',
            INVITE: '评论私邀回流',
            REEL: 'Reel',
            LIVE: '直播',
            AD: '广告',
            ORGANIC: '自然互动',
            REQUEST: '消息请求',
            DIRECT: '主页私信',
            REFERRAL: '引荐入口',
          } as Record<string, string>
        )[t.source] || t.source}
      </div>
      {admin && (
        <Link href={'/settings/channels?assetId=' + encodeURIComponent(t.assetId) + '&tab=sync'}>
          核对授权与同步记录 <ChevronRight size={14} />
        </Link>
      )}
      {t.kind === 'COMMENT' && (
        <label>
          评论分类
          <select
            aria-label="设置评论分类"
            disabled={busy || !t.capabilities.CATEGORIZE.allowed}
            value={t.category}
            onChange={(e) => void act('CATEGORIZE', e.target.value as SocialCategory)}
          >
            {Object.entries(socialCategories).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
      )}
      {targets.map((k) => (
        <div key={k} className="mi-action-row">
          <button
            disabled={busy || !t.capabilities[k].allowed}
            onClick={() => {
              setReason('');
              fail('');
              bind(t.version);
              choose(k);
            }}
          >
            {actions[k]}
          </button>
          {!t.capabilities[k].allowed && <small>{t.capabilities[k].reason}</small>}
        </div>
      ))}
      {notice && <p role="status">{notice}</p>}
      {error && !op && (
        <p className="mi-alert" role="alert">
          {error}
        </p>
      )}
      <details>
        <summary>最近处理记录 · {t.actions.length}</summary>
        {t.actions.map((a) => (
          <div key={a.id}>
            {formatDateTime(a.at, zone)} · {actions[a.kind]} · {resultLabels[a.status]}
            <p>{a.reason}</p>
            {a.text && <p>仅私邀可见　{a.text}</p>}
          </div>
        ))}
        {!t.actions.length && <p>暂无操作记录</p>}
      </details>
      <Dialog title={op ? actions[op] : '确认操作'} open={!!op} className="mi-dialog" onClose={() => choose(undefined)}>
        {op && (
          <div className="mi-form">
            <strong>
              {t.assetName} · {t.name}
            </strong>
            <p>{t.preview}</p>
            <p>
              {op === 'VERIFY'
                ? t.platform === 'INSTAGRAM'
                  ? '请先在原平台核对这条评论尚未私邀，且对方可收取私信。确认后将向平台核实原评论。'
                  : '将向平台核实原评论和邀请资格。'
                : op === 'SKIP' || op === 'RESTORE'
                  ? '仅更新本条互动的内部待办，不会删除评论或屏蔽用户。'
                  : '确认后将请求平台更新这条评论，操作可能对访客可见。'}
            </p>
            <label>
              处理原因
              <textarea value={reason} maxLength={400} onChange={(e) => setReason(e.target.value)} />
            </label>
            {t.version !== bound && <p role="alert">会话已更新，请返回核对。</p>}
            {error && <p role="alert">{error}</p>}
            <button
              className="mi-primary"
              disabled={
                busy ||
                bound !== t.version ||
                !t.capabilities[op].allowed ||
                (['SKIP', 'RESTORE'].includes(op) && !reason.trim())
              }
              onClick={() => void act(op)}
            >
              <ShieldCheck size={16} />
              确认{actions[op]}
            </button>
          </div>
        )}
      </Dialog>
    </div>
  );
}
