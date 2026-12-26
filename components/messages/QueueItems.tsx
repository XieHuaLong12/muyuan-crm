'use client';
import { useEffect, useState } from 'react';
import { Flag, Search, X } from 'lucide-react';
import { api } from '@/lib/client';
import { purchases, sources } from '@/lib/constants';
import { GradeAvatar } from './Grade';
import { RowTags } from './Tags';
import {
  dueLabel,
  initial,
  toneOf,
  formatListTime,
  type PendingCustomer,
  type TodoCustomer,
  type UnmatchedNumber,
  type LinkCandidate,
} from './types';

/** A customer assigned to someone who has not contacted them yet: the deadline, the ad form and (for administrators) the owner. */
export function PendingItem({
  item,
  active,
  admin,
  timezone,
  now,
  onOpen,
}: {
  item: PendingCustomer;
  active: boolean;
  admin: boolean;
  timezone: string;
  now: number;
  onOpen: () => void;
}) {
  const due = dueLabel(item.firstContactDueAt, now);
  const summary = [
    item.productInterest.replace(/_+/g, ' ').trim() || '产品未填写',
    (purchases as Record<string, string>)[item.purchaseType] && item.purchaseType !== 'OTHER'
      ? (purchases as Record<string, string>)[item.purchaseType]
      : '',
    item.quantity ? `首单 ${item.quantity} 件` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <button type="button" className="bos-chat-conversation" aria-current={active ? 'true' : undefined} onClick={onOpen}>
      <GradeAvatar grade={item.leadGrade} reason={item.gradeReason} />
      <span className="bos-chat-conversation-body">
        <span className="bos-chat-row">
          <strong>{item.name}</strong>
          {item.assignedAt && <time dateTime={item.assignedAt}>分配 {formatListTime(item.assignedAt, timezone)}</time>}
        </span>
        <span className="bos-chat-meta">
          {item.countryCode && <span className="bos-chat-code">{item.countryCode}</span>}
          <span className="bos-chat-tag">{(sources as Record<string, string>)[item.source] ?? item.source}</span>
          {due && (
            <span
              className={`bos-chat-tag${due.tone === 'danger' ? ' is-danger' : due.tone === 'warning' ? ' is-warning' : ''}`}
            >
              {due.text}
            </span>
          )}
          <RowTags tags={item.tags} />
          {admin && <span>· {item.owner.name}</span>}
        </span>
        <span className="bos-chat-preview">
          <span>{summary}</span>
        </span>
      </span>
    </button>
  );
}

/** A 待处理 customer: why they are here (the first reason is the most pressing), their tags and the last message. */
export function TodoItem({
  item,
  active,
  admin,
  timezone,
  onOpen,
}: {
  item: TodoCustomer;
  active: boolean;
  admin: boolean;
  timezone: string;
  onOpen: () => void;
}) {
  const last = item.lastMessage;
  return (
    <button type="button" className="bos-chat-conversation" aria-current={active ? 'true' : undefined} onClick={onOpen}>
      <GradeAvatar grade={item.grade} reason={item.gradeReason} />
      <span className="bos-chat-conversation-body">
        <span className="bos-chat-row">
          <strong>{item.name}</strong>
          {last && <time dateTime={last.sentAt}>{formatListTime(last.sentAt, timezone)}</time>}
        </span>
        <span className={`bos-chat-reason is-${item.group.toLowerCase()}`}>
          {item.marked && <Flag size={12} aria-label="手动标记" />}
          {item.reasons.slice(0, 2).join(' · ')}
        </span>
        <span className="bos-chat-meta">
          <RowTags tags={item.tags} />
          <span>
            {item.lastMessage
              ? `${item.lastMessage.direction === 'OUTBOUND' ? '我方：' : ''}${item.lastMessage.preview}`
              : item.companyName || item.country || '还没有消息'}
          </span>
          {admin && <span>· {item.owner.name}</span>}
        </span>
      </span>
    </button>
  );
}

/** Start a chat with any customer this person can see (new customers need a template first). */
export function NewChatDialog({ onClose, onPick }: { onClose: () => void; onPick: (id: string) => void }) {
  const [q, setQ] = useState(''),
    [rows, setRows] = useState<{ id: string; name: string; companyName: string; country: string }[]>([]),
    [error, setError] = useState('');
  useEffect(() => {
    if (q.trim().length < 2) {
      setRows([]);
      return;
    }
    const timer = setTimeout(
      () =>
        api<{ rows: typeof rows }>('crm/customer-list', 'POST', { filter: { group: 'all', q: q.trim(), pageSize: 10 } })
          .then((r) => {
            setRows(r.rows);
            setError('');
          })
          .catch((e) => setError((e as Error).message)),
      300,
    );
    return () => clearTimeout(timer);
  }, [q]);
  return (
    <div
      className="bos-chat-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-chat-title"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <div>
        <header>
          <div>
            <h2 id="new-chat-title">发起新会话</h2>
            <p>选择客户后打开聊天。客户还没联系过业务号时，需要先发送模板消息。</p>
          </div>
          <button type="button" className="bos-chat-icon-button" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </header>
        <label className="bos-chat-search" style={{ margin: 0 }}>
          <Search size={16} aria-hidden="true" />
          <span className="bos-chat-sr">搜索客户</span>
          <input
            autoFocus
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="输入客户姓名、公司或电话"
          />
        </label>
        {error && <p className="bos-chat-error">{error}</p>}
        <div className="bos-chat-options">
          {rows.map((row) => (
            <button key={row.id} type="button" className="bos-chat-option" onClick={() => onPick(row.id)}>
              <span className={`bos-chat-avatar bos-chat-tone-${toneOf(row.id)}`} aria-hidden="true">
                {initial(row.name)}
              </span>
              <span>
                <strong>{row.name}</strong>
                {[row.companyName, row.country].filter(Boolean).join(' · ') || '资料待补充'}
              </span>
            </button>
          ))}
          {q.trim().length >= 2 && !rows.length && !error && (
            <p className="bos-chat-hint" style={{ display: 'block' }}>
              没有找到匹配的客户
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/** Administrators link a number the system could not tie to exactly one customer. */
export function LinkDialog({
  number,
  onClose,
  onLinked,
}: {
  number: UnmatchedNumber;
  onClose: () => void;
  onLinked: (customerId: string) => void;
}) {
  const [q, setQ] = useState(''),
    [candidates, setCandidates] = useState<LinkCandidate[]>([]),
    [chosen, setChosen] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    const timer = setTimeout(
      () =>
        api<{ candidates: LinkCandidate[] }>('inbox/link', 'PATCH', { key: number.key, q: q.trim() })
          .then((r) => {
            setCandidates(r.candidates);
            setError('');
          })
          .catch((e) => setError((e as Error).message)),
      q ? 300 : 0,
    );
    return () => clearTimeout(timer);
  }, [number.key, q]);
  async function link(action = 'link') {
    setBusy(true);
    try {
      const result = await api<{ customerId: string | null }>('inbox/link', 'POST', {
        key: number.key,
        action,
        customerId: action === 'link' ? chosen : undefined,
      });
      onLinked(result.customerId || '');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      className="bos-chat-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="link-title"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <div>
        <header>
          <div>
            <h2 id="link-title">把这个号码关联到客户</h2>
            <p>
              {number.peerPhone || '号码无效'}
              {number.peerName ? ` · ${number.peerName}` : ''} · {number.count} 条消息 · 最近：“
              {number.lastMessage.slice(0, 60)}”
            </p>
          </div>
          <button type="button" className="bos-chat-icon-button" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </header>
        <div className="bos-chat-options" role="radiogroup" aria-label="选择要关联的客户">
          {candidates.map((c) => (
            <button
              key={c.id}
              type="button"
              className="bos-chat-option"
              aria-pressed={chosen === c.id}
              onClick={() => setChosen(c.id)}
            >
              <span className={`bos-chat-avatar bos-chat-tone-${toneOf(c.id)}`} aria-hidden="true">
                {initial(c.name)}
              </span>
              <span>
                <strong>{c.name}</strong>
                {[c.companyName, c.country, `负责人 ${c.owner.name}`].filter(Boolean).join(' · ')}
              </span>
              {c.samePhone && (
                <span className="bos-chat-tag is-green" style={{ flex: 'none' }}>
                  号码一致
                </span>
              )}
            </button>
          ))}
          {!candidates.length && (
            <p className="bos-chat-hint" style={{ display: 'block' }}>
              没有号码相同的客户，可以按姓名或公司搜索。
            </p>
          )}
        </div>
        <label className="bos-chat-search" style={{ margin: 0 }}>
          <Search size={15} aria-hidden="true" />
          <span className="bos-chat-sr">搜索其他客户</span>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="都不对？搜索其他客户" />
        </label>
        {error && (
          <p className="bos-chat-error" role="alert">
            {error}
          </p>
        )}
        <div className="bos-chat-actions" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" className="is-primary" disabled={!chosen || busy} onClick={() => link()}>
            {busy ? '关联中…' : '确认关联'}
          </button>
        </div>
        <div className="bos-chat-actions">
          {['create', 'ignore', 'reject'].map((action, i) => (
            <button
              key={action}
              type="button"
              disabled={busy}
              onClick={() => {
                if (confirm('确认处理本会话的全部待确认消息？')) void link(action);
              }}
            >
              {['新建档案', '忽略', '拒绝'][i]}
            </button>
          ))}
        </div>
        <p className="bos-chat-hint" style={{ display: 'block' }}>
          关联后，这个号码的历史消息会归入客户档案，以后的消息自动匹配。
        </p>
      </div>
    </div>
  );
}
