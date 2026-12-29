'use client';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { addDays, format, parseISO } from 'date-fns';
import { fromZonedTime } from 'date-fns-tz';
import { ChevronDown, ExternalLink, Languages, Search, Star, StickyNote } from 'lucide-react';
import { PromiseButton } from '@/components/crm-promise';
import { Dialog } from '@/components/ui/dialog';
import type { NoteRow, RoomSearch } from '@/lib/inbox-context';
import { compareTerms } from '@/lib/inbox-guard';
import { Media, Status, visibleText } from './ChatMedia';
import { DeliveryNotice, DeliveryStatus } from './delivery-diagnostic';
import { formatDateTime, formatDay, formatTime } from './types';
import { explain, type DisplayMessage } from './RoomTypes';
import type { PrivateController } from './usePrivateRoom';

export function Difference({ source, text }: { source: string; text: string }) {
  if (!source || !text) return null;
  const diff = compareTerms(source, text);
  return diff.changed ? (
    <span className="mi-diff">
      核对差异　
      {diff.missing.length > 0 && (
        <>
          原稿 <mark>{diff.missing.join(' · ')}</mark>{' '}
        </>
      )}
      {diff.added.length > 0 && (
        <>
          现稿 <mark>{diff.added.join(' · ')}</mark>
        </>
      )}
    </span>
  ) : null;
}
type SearchProps = { controller: PrivateController; zone: string; onClose: () => void; locate: (id: string) => Promise<void> };
export function MessageSearch({ controller: p, zone, onClose, locate }: SearchProps) {
  const [q, text] = useState(''),
    [from, start] = useState(''),
    [to, end] = useState(''),
    [kind, select] = useState('ANY');
  const [result, show] = useState<RoomSearch>(),
    [failure, fail] = useState(''),
    [busy, wait] = useState(false);
  async function find(before?: string) {
    if (busy) return;
    wait(true);
    fail('');
    try {
      const until = to ? format(addDays(parseISO(to), 1), 'yyyy-MM-dd') : '';
      const next = await p.call<RoomSearch>({
        op: 'search',
        q,
        kind,
        before,
        from: from ? fromZonedTime(from + 'T00:00:00', zone).toISOString() : undefined,
        to: until ? fromZonedTime(until + 'T00:00:00', zone).toISOString() : undefined,
      });
      show((old) => (before && old ? { items: [...old.items, ...next.items], next: next.next } : next));
    } catch (e) {
      fail(explain(e));
    } finally {
      wait(false);
    }
  }
  const jump = async (id: string) => {
    wait(true);
    try {
      await locate(id);
      onClose();
    } catch (e) {
      fail(explain(e));
    } finally {
      wait(false);
    }
  };
  return (
    <Dialog open onClose={onClose} title="搜索本会话" className="mi-dialog">
      <form
        className="mi-form"
        onSubmit={(e) => {
          e.preventDefault();
          void find();
        }}
      >
        <label>
          关键词或文件名
          <input
            type="search"
            maxLength={128}
            value={q}
            onChange={(e) => {
              show(undefined);
              text(e.target.value);
            }}
            placeholder="留空可只按日期或类型查找"
          />
        </label>
        <div className="mi-flex">
          <label>
            开始日期
            <input
              type="date"
              value={from}
              onChange={(e) => {
                show(undefined);
                start(e.target.value);
              }}
            />
          </label>
          <label>
            结束日期
            <input
              type="date"
              value={to}
              onChange={(e) => {
                show(undefined);
                end(e.target.value);
              }}
            />
          </label>
        </div>
        <div className="mi-flex">
          <select
            aria-label="消息类型"
            value={kind}
            onChange={(e) => {
              show(undefined);
              select(e.target.value);
            }}
          >
            <option value="ANY">全部消息</option>
            <option value="FILE">文件和媒体</option>
            <option value="QUOTE">报价相关</option>
            <option value="STAR">我的星标</option>
          </select>
          <button type="submit" className="mi-primary" disabled={busy}>
            <Search size={15} />
            查找
          </button>
        </div>
        <small>按 {zone} 筛选，仅查原文。报价相关按文件名和关键词匹配。</small>
      </form>
      <div className="mi-results">
        {busy && <p>正在查找…</p>}
        {failure && <p role="alert">{failure}</p>}
        {result && !result.items.length && <p>没有匹配的原消息。</p>}
        {result?.items.map((r) => (
          <button key={r.id} disabled={busy} onClick={() => void jump(r.id)}>
            <small>
              {r.starred ? '★ ' : ''}
              {formatDateTime(r.at, zone)} · {r.direction === 'INBOUND' ? '对方' : '我方'}
            </small>
            <span dir="auto">
              {r.file} {r.text}
            </span>
          </button>
        ))}
        {result?.next && (
          <button disabled={busy} onClick={() => void find(result.next!)}>
            显示更早结果
          </button>
        )}
      </div>
    </Dialog>
  );
}
export function MessageLog({
  controller: p,
  zone,
  messages,
  customerId,
  header,
  name,
  older,
  more,
  changed,
  focus,
  onRetry,
}: {
  controller: PrivateController;
  zone: string;
  messages: DisplayMessage[];
  customerId?: string | null;
  header?: ReactNode;
  name: string;
  older: () => Promise<void>;
  more: boolean;
  changed: () => void;
  focus?: { id: string; at: number };
  onRetry: (m: DisplayMessage) => void;
}) {
  const [editing, choose] = useState<NoteRow>(),
    [busy, wait] = useState(''),
    [error, fail] = useState(''),
    [broken, setBroken] = useState<string[]>([]);
  const [hidden, hide] = useState<string[]>([]),
    [down, showDown] = useState(false);
  const log = useRef<HTMLDivElement>(null),
    sticky = useRef(true),
    delta = useRef(0);
  const bottom = () => {
    if (log.current && sticky.current) log.current.scrollTop = log.current.scrollHeight;
  };
  const first = messages[0]?.id,
    last = messages.at(-1)?.id,
    lastDelivery = messages.at(-1)?.wa?.delivery;
  useLayoutEffect(() => {
    if (delta.current && log.current) {
      log.current.scrollTop += log.current.scrollHeight - delta.current;
      delta.current = 0;
    } else bottom();
  }, [first, last, lastDelivery?.label, lastDelivery?.failureReason, p.info?.translations]);
  useEffect(() => {
    if (!focus?.id) return;
    const timer = setTimeout(() => {
      const node = document.getElementById('mi-message-' + focus.id);
      if (!node) return;
      sticky.current = false;
      node.focus({ preventScroll: true });
      node.scrollIntoView({ block: 'center', behavior: 'instant' });
    }, 140);
    return () => clearTimeout(timer);
  }, [focus]);
  async function annotate(note: NoteRow) {
    wait(note.id);
    fail('');
    try {
      await p.annotate(note);
      choose(undefined);
    } catch (e) {
      fail(explain(e));
    } finally {
      wait('');
    }
  }
  async function previous() {
    if (busy) return;
    wait('history');
    fail('');
    delta.current = log.current?.scrollHeight || 0;
    sticky.current = false;
    try {
      await older();
    } catch (e) {
      fail(explain(e));
      delta.current = 0;
    } finally {
      wait('');
    }
  }
  return (
    <div className="mi-log-box">
      <div
        className="mi-log"
        ref={log}
        role="log"
        aria-label="消息记录"
        aria-live="off"
        onScroll={(e) => {
          const box = e.currentTarget;
          sticky.current = box.scrollHeight - box.scrollTop - box.clientHeight < 72;
          showDown(!sticky.current);
        }}
      >
        {header}
        {more && (
          <button className="mi-older" disabled={!!busy} onClick={previous}>
            查看更早记录
          </button>
        )}
        {!messages.length && (
          <div className="mi-note">
            <strong>还没有聊天记录</strong>
            <p>可根据表单准备首联草稿。WhatsApp 需要先核实业务号和可用模板。</p>
          </div>
        )}
        {messages.map((m, i) => {
          const internal = p.info?.notes.find((n) => n.id === m.id) || { id: m.id, version: 0, starred: false, note: '' };
          const translated = p.info?.translations.find((t) => t.id === m.id);
          const body = m.wa ? visibleText(m.wa) : m.content;
          const incoming = m.direction === 'INBOUND';
          const delivery = !m.deleted && m.direction === 'OUTBOUND' ? m.wa?.delivery : null;
          const day = formatDay(m.sentAt, zone);
          const media = m.social?.media;
          const hasText = !!body.trim() && !/^\[[^\]]*\]$/.test(body.trim());
          const isBusy = p.translating.includes(m.id) || translated?.state === 'PENDING';
          return (
            <Fragment key={m.id}>
              {(!i || formatDay(messages[i - 1].sentAt, zone) !== day) && <div className="mi-day">{day}</div>}
              <article
                id={'mi-message-' + m.id}
                tabIndex={-1}
                className={'mi-message' + (!incoming ? ' mi-out' : '') + (focus?.id === m.id ? ' mi-focused' : '')}
              >
                <div className={delivery ? 'mi-by mi-wrap' : 'mi-by'}>
                  <strong>{incoming ? name : '我方'}</strong>
                  <time dateTime={m.sentAt}>{formatTime(m.sentAt, zone)}</time>
                  {delivery
                    ? <DeliveryStatus data={delivery} id={m.id} zone={zone} />
                    : !incoming && <Status status={m.status} />}
                </div>
                <div className="mi-bubble">
                  {m.deleted ? (
                    <span>消息已撤回</span>
                  ) : (
                    <>
                      {m.social?.reference && <blockquote>{m.social.reference}</blockquote>}
                      {m.wa && (
                        <Media
                          message={m.wa}
                          broken={broken.includes(m.id)}
                          onBroken={() => setBroken((s) => [...s, m.id])}
                          onLoad={bottom}
                        />
                      )}
                      {body && <p dir="auto">{body}</p>}
                      {media &&
                        (media.available && media.url ? (
                          <a href={media.url} rel="noreferrer" target="_blank">
                            查看{media.kind} <ExternalLink size={14} />
                          </a>
                        ) : (
                          <small>{media.reason}</small>
                        ))}
                      {translated?.state === 'READY' && !hidden.includes(m.id) && (
                        <div className="mi-translated">
                          <p lang="zh-CN" dir="auto">
                            {translated.text}
                          </p>
                          <small>
                            中文 · {translated.provider} {translated.model} · {formatDateTime(translated.at, zone)}
                          </small>
                          <Difference source={body} text={translated.text} />
                        </div>
                      )}
                      {translated?.error && (
                        <p className="mi-issue" role="status">
                          {translated.error}
                        </p>
                      )}
                    </>
                  )}
                </div>
                {delivery && <DeliveryNotice data={delivery} />}
                {!m.deleted && (
                  <div className="mi-message-actions">
                    {hasText &&
                      (translated?.state === 'READY' ? (
                        <button
                          onClick={() => hide((ids) => (ids.includes(m.id) ? ids.filter((i) => i !== m.id) : [...ids, m.id]))}
                        >
                          {hidden.includes(m.id) ? '显示译文' : '收起译文'}
                        </button>
                      ) : (
                        <button disabled={isBusy || !p.info} onClick={() => void p.translate(m.id, false, !!translated?.error)}>
                          <Languages size={13} />
                          {isBusy ? '翻译中…' : translated?.error ? '重试翻译' : '翻译'}
                        </button>
                      ))}
                    <button
                      disabled={!!busy || !p.info}
                      aria-label={internal.starred ? '取消星标' : '添加星标'}
                      aria-pressed={internal.starred}
                      onClick={() => void annotate({ ...internal, starred: !internal.starred })}
                    >
                      <Star size={14} fill={internal.starred ? 'currentColor' : 'none'} />
                    </button>
                    <button
                      disabled={!p.info}
                      onClick={() => {
                        choose(internal);
                        fail('');
                      }}
                    >
                      <StickyNote size={13} />
                      内部备注
                    </button>
                    {customerId && (
                      <PromiseButton
                        customerId={customerId}
                        source={m.wa ? 'whatsapp' : 'social'}
                        messageId={m.id}
                        text={m.content}
                        onSaved={changed}
                      >
                        转跟进
                      </PromiseButton>
                    )}
                    {!incoming && m.status === 'FAILED' && m.messageType !== 'TEMPLATE' && (
                      <button onClick={() => onRetry(m)}>取回草稿</button>
                    )}
                  </div>
                )}
                {internal.note && !m.deleted && (
                  <p className="mi-internal">
                    <strong>仅本人</strong>　{internal.note}
                  </p>
                )}
              </article>
            </Fragment>
          );
        })}
        {(error || p.translationError) && !editing && (
          <p className="mi-alert" role="alert">
            {error || p.translationError}
          </p>
        )}
      </div>
      {down && (
        <button
          className="mi-down"
          aria-label="回到最新消息"
          onClick={() => {
            sticky.current = true;
            bottom();
          }}
        >
          <ChevronDown size={18} />
        </button>
      )}
      <Dialog open={!!editing} title="内部备注" onClose={() => choose(undefined)} className="mi-dialog">
        <div className="mi-form">
          <label>
            仅本人可见，发送区不会读取
            <textarea
              rows={5}
              value={editing?.note || ''}
              maxLength={1800}
              onChange={(e) => editing && choose({ ...editing, note: e.target.value })}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <button disabled={!!busy} className="mi-primary" onClick={() => editing && void annotate(editing)}>
            保存备注
          </button>
        </div>
      </Dialog>
    </div>
  );
}
