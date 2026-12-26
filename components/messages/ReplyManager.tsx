'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { BookOpen, Check, ChevronRight, Plus, Search, Sparkles, Star, Trash2 } from 'lucide-react';
import { Header } from '@/components/ui/bos';
import { Dialog } from '@/components/ui/dialog';
import { formatDateTime, requestId } from './types';
import { api, ApiError } from '@/lib/client';
import { explain } from './RoomTypes';
import {
  QUICK_REPLY_CATEGORIES as categories,
  REPLY_LANGUAGES as languages,
  REPLY_VARIABLES,
  containsPrice,
  matchesReply,
  replyVariableIssue,
  starterReplies,
  type ReplyBodies,
  type ReplyLanguage,
} from '@/lib/quick-replies';

export type ReplyRow = {
  id: string;
  scope: 'SHARED' | 'MINE';
  title: string;
  category: string;
  zh: string;
  bodies: ReplyBodies;
  useCount: number;
  favorite: boolean;
  top: boolean;
  updatedAt: string;
};
type Form = Pick<ReplyRow, 'scope' | 'title' | 'category' | 'zh'> & {
  bodies: Record<ReplyLanguage, string>;
  expectedUpdatedAt?: string;
};
const langs = Object.keys(languages) as ReplyLanguage[];
const scopes = { ALL: '全部', MINE: '我的', SHARED: '公司共用', FAVORITE: '收藏' };
const empty: Form = { scope: 'MINE', title: '', category: 'FIRST', zh: '', bodies: { fr: '', en: '', ar: '' } };

export function ReplyManager({
  initial,
  canShare,
  startNew,
  focus,
  timezone,
  isolated,
}: {
  initial: ReplyRow[];
  canShare: boolean;
  startNew: boolean;
  focus?: string;
  timezone: string;
  isolated: boolean;
}) {
  const [rows, list] = useState(initial),
    [scope, select] = useState<keyof typeof scopes>('ALL'),
    [query, search] = useState('');
  const [category, filter] = useState(''),
    [library, examples] = useState(false);
  const [editing, edit] = useState<ReplyRow | 'new'>(),
    [form, change] = useState<Form>(empty);
  const [busy, work] = useState(''),
    [error, fail] = useState(''),
    [notice, tell] = useState(''),
    [conflict, stale] = useState(false);
  const [pending, translate] = useState<ReplyBodies>({});
  const last = useRef(''),
    lock = useRef(false);
  const readOnly = !!editing && editing !== 'new' && editing.scope === 'SHARED' && !canShare;
  const issue = [form.zh, ...Object.values(form.bodies)].map(replyVariableIssue).find(Boolean);
  const priced = [form.zh, ...Object.values(form.bodies)].some(containsPrice);
  const shown = rows.filter(
    (r) =>
      (scope === 'ALL' || (scope === 'FAVORITE' ? r.favorite : scope === r.scope)) &&
      (!category || category === r.category) &&
      matchesReply(r, query),
  );
  function open(row: ReplyRow | 'new', starter?: (typeof starterReplies)[number]) {
    if (lock.current) return;
    fail('');
    tell('');
    stale(false);
    translate({});
    examples(false);
    edit(row);
    change(
      row === 'new'
        ? {
            ...empty,
            scope: canShare && scope === 'SHARED' ? 'SHARED' : 'MINE',
            category: starter?.category || category || empty.category,
            title: starter?.title || '',
            zh: starter?.zh || '',
            bodies: { ...empty.bodies, en: starter?.en || '' },
          }
        : {
            scope: row.scope,
            title: row.title,
            category: row.category,
            zh: row.zh,
            bodies: { ...empty.bodies, ...row.bodies },
            expectedUpdatedAt: row.updatedAt,
          },
    );
  }
  function close() {
    if (lock.current) return;
    edit(undefined);
    fail('');
    stale(false);
    translate({});
    if (focus || startNew) window.history.replaceState(window.history.state, '', '/messages/replies');
  }
  useEffect(() => {
    const key = startNew ? 'new' : focus;
    if (!key || key === last.current) return;
    last.current = key;
    const row = initial.find((r) => r.id === focus);
    if (startNew) open('new');
    else if (row) open(row);
    else fail('没有找到这条回复，可能已移除或当前账号无权查看。');
    // Entry intent comes only from the bookmark, not from a filter or a favorite change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startNew, focus, initial]);
  async function run(key: string, callback: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    work(key);
    fail('');
    tell('');
    try {
      await callback();
    } catch (e) {
      fail(explain(e));
      if (e instanceof ApiError && e.status === 409) stale(true);
    } finally {
      lock.current = false;
      work('');
    }
  }
  async function refresh() {
    const data = await api<{ replies: ReplyRow[] }>('quick-replies');
    list(data.replies);
    return data.replies;
  }
  async function favorite(row: ReplyRow) {
    await run(row.id, async () => {
      const result = await api<{ favorite: boolean }>('quick-replies/' + row.id, 'PATCH', {
        action: 'favorite',
        favorite: !row.favorite,
      });
      list((items) =>
        items
          .map((r) => (r.id === row.id ? { ...r, favorite: result.favorite } : r))
          .sort((a, b) => Number(b.favorite) - Number(a.favorite)),
      );
    });
  }
  async function save() {
    if (!editing || readOnly || !form.title.trim() || !form.zh.trim() || priced || issue || conflict) return;
    await run('save', async () => {
      if (editing === 'new') await api('quick-replies', 'POST', form);
      else await api('quick-replies/' + editing.id, 'PATCH', form);
      // Close only after the server accepted the change. A failed refresh must never repeat the create.
      edit(undefined);
      select(form.scope);
      filter('');
      search('');
      window.history.replaceState(window.history.state, '', '/messages/replies');
      tell('已保存「' + form.title + '」');
      await refresh();
    });
  }
  async function remove(row: ReplyRow) {
    if (!window.confirm('确定移除「' + row.title + '」吗？' + (row.scope === 'SHARED' ? '其他成员将不能再使用此回复。' : '')))
      return;
    await run('delete', async () => {
      await api('quick-replies/' + row.id + '?version=' + encodeURIComponent(row.updatedAt), 'DELETE');
      list((old) => old.filter((r) => r.id !== row.id));
      edit(undefined);
      tell('已移除「' + row.title + '」');
      window.history.replaceState(window.history.state, '', '/messages/replies');
    });
  }
  async function draft() {
    const missing = langs.filter((l) => !form.bodies[l].trim());
    await run('draft', async () => {
      const data = await api<ReplyBodies>('quick-replies/draft', 'POST', {
        operationId: requestId(),
        zh: form.zh,
        languages: missing.length ? missing : langs,
      });
      translate(data);
    });
  }
  return (
    <div className="qr-page">
      <Header
        title="常用回复"
        description="在会话里输入 / 查找并填入草稿。发送前可以修改和核对。"
        actions={
          <>
            <Link href="/messages">返回收件箱</Link>
            <button className="qr-main" onClick={() => open('new')}>
              <Plus size={16} />
              新建回复
            </button>
          </>
        }
      />
      <section className="qr-box">
        <div className="qr-filters">
          <div role="group" aria-label="回复范围">
            {(Object.keys(scopes) as Array<keyof typeof scopes>).map((k) => (
              <button key={k} aria-pressed={scope === k} onClick={() => select(k)}>
                {scopes[k]}
              </button>
            ))}
          </div>
          <label className="qr-find">
            <Search size={15} />
            <input
              type="search"
              aria-label="查找回复"
              placeholder="查找标题、正文或分类"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <select aria-label="筛选分类" value={category} onChange={(e) => filter(e.target.value)}>
            <option value="">全部分类</option>
            {Object.entries(categories).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          <button aria-expanded={library} onClick={() => examples(!library)}>
            <BookOpen size={15} />
            可选草稿
          </button>
        </div>
        {library && (
          <section className="qr-starters" aria-label="起草建议">
            <p>选择后可自行编辑。只有点保存才会写入回复库，使用前请核实用途和收件人。</p>
            {starterReplies.map((r) => (
              <button key={r.title} onClick={() => open('new', r)}>
                <span>
                  <strong>{r.title}</strong>
                  <small>{r.zh}</small>
                </span>
                <ChevronRight size={15} />
              </button>
            ))}
          </section>
        )}
        {!editing && error && (
          <p role="alert">
            {error}{' '}
            <button
              onClick={() =>
                void run('refresh', async () => {
                  await refresh();
                })
              }
            >
              刷新
            </button>
          </p>
        )}
        {!editing && notice && <p role="status">{notice}</p>}
        <div className="qr-list" role="region" aria-label="常用回复列表">
          {shown.map((r) => (
            <div key={r.id} className="qr-row">
              <button
                aria-label={(r.favorite ? '取消收藏' : '收藏') + r.title}
                aria-pressed={r.favorite}
                disabled={!!busy}
                onClick={() => void favorite(r)}
              >
                <Star size={17} fill={r.favorite ? 'currentColor' : 'none'} />
              </button>
              <button className="qr-entry" onClick={() => open(r)}>
                <span>
                  <strong>{r.title}</strong>　<small>{categories[r.category as keyof typeof categories] || r.category}</small>
                  <span>{r.zh}</span>
                </span>
                <span>
                  {scopes[r.scope]}
                  <small>{['中文', ...langs.filter((l) => r.bodies[l]).map((l) => languages[l])].join(' · ')}</small>
                </span>
                <small>
                  使用 {r.useCount} 次<br />
                  {formatDateTime(r.updatedAt, timezone)}
                </small>
                <ChevronRight size={16} />
              </button>
            </div>
          ))}
          {!shown.length && (
            <div className="qr-empty">
              <strong>{!rows.length ? '还没有常用回复' : '这个范围没有回复'}</strong>
              <p>{!rows.length ? '可以从八条销售场景草稿开始，也可以自己写。' : '试试其他分类，或清空查找条件。'}</p>
              {!rows.length ? (
                <button onClick={() => examples(true)}>浏览可选草稿</button>
              ) : (
                <button
                  onClick={() => {
                    select('ALL');
                    search('');
                    filter('');
                  }}
                >
                  查看全部
                </button>
              )}
            </div>
          )}
        </div>
      </section>
      <p className="qr-help">
        常用回复只填入内容。<Link href="/outreach/library">破冰话术</Link>按实验配置轮换，通道要求使用审核模板时请回会话选择。
      </p>
      <Dialog
        open={!!editing}
        onClose={close}
        title={readOnly ? '查看公司共用回复' : editing === 'new' ? '新建常用回复' : '编辑常用回复'}
        className="mi-dialog qr-editor"
      >
        {editing && (
          <form
            className="mi-form"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div className="qr-fields">
              <fieldset disabled={!!busy || readOnly}>
                <label>
                  标题
                  <input
                    data-dialog-focus=""
                    required
                    maxLength={60}
                    value={form.title}
                    onChange={(e) => change({ ...form, title: e.target.value })}
                  />
                </label>
                <div className="mi-flex">
                  <label>
                    分类
                    <select value={form.category} onChange={(e) => change({ ...form, category: e.target.value })}>
                      {Object.entries(categories).map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    使用范围
                    <select
                      value={form.scope}
                      disabled={editing !== 'new' || !canShare}
                      onChange={(e) => change({ ...form, scope: e.target.value as Form['scope'] })}
                    >
                      <option value="MINE">我的</option>
                      {(canShare || form.scope === 'SHARED') && <option value="SHARED">公司共用</option>}
                    </select>
                  </label>
                </div>
                <label>
                  中文原稿
                  <textarea
                    rows={3}
                    required
                    maxLength={1000}
                    value={form.zh}
                    onChange={(e) => {
                      change({ ...form, zh: e.target.value });
                      translate({});
                    }}
                  />
                </label>
                <small>支持 {REPLY_VARIABLES.join(' 和 ')}。信息缺失时必须在会话补全。价格和折扣请使用报价单。</small>
                {!readOnly && (
                  <div className="mi-flex">
                    <button
                      type="button"
                      onClick={() => void draft()}
                      disabled={!form.zh.trim() || isolated || !!issue || priced}
                    >
                      <Sparkles size={15} />
                      {busy === 'draft' ? '翻译中…' : '生成各语言初稿'}
                    </button>
                    <small>{isolated ? '隔离环境禁用外部模型' : '按需调用，逐条采用'}</small>
                  </div>
                )}
                {langs.map((lang) => (
                  <div key={lang}>
                    <label>
                      {languages[lang]}版
                      <textarea
                        dir="auto"
                        rows={2}
                        value={form.bodies[lang]}
                        maxLength={2000}
                        onChange={(e) => change({ ...form, bodies: { ...form.bodies, [lang]: e.target.value } })}
                      />
                    </label>
                    {pending[lang] && (
                      <div className="mi-version">
                        <p dir="auto">{pending[lang]}</p>
                        <button
                          type="button"
                          onClick={() => {
                            change({ ...form, bodies: { ...form.bodies, [lang]: pending[lang] || '' } });
                            translate({ ...pending, [lang]: undefined });
                          }}
                        >
                          <Check size={14} />
                          采用此版
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </fieldset>
              {editing !== 'new' && (
                <small>
                  版本　{formatDateTime(editing.updatedAt, timezone)} · 已填入 {editing.useCount} 次
                </small>
              )}
            </div>
            {priced && <p role="alert">常用回复不能包含具体金额，请用报价单核对。</p>}
            {issue && <p role="alert">{issue}</p>}
            {error && <p role="alert">{error}</p>}
            {conflict && (
              <button
                type="button"
                disabled={!!busy}
                onClick={() => {
                  if (confirm('重新读取会放弃当前修改，确定继续？')) {
                    close();
                    void run('refresh', async () => {
                      await refresh();
                    });
                  }
                }}
              >
                放弃修改并刷新
              </button>
            )}
            <div className="mi-flex qr-buttons">
              {!readOnly && editing !== 'new' && (
                <button type="button" disabled={!!busy || conflict} onClick={() => void remove(editing)}>
                  <Trash2 size={14} />
                  移除
                </button>
              )}
              <button type="button" disabled={!!busy} onClick={close}>
                {readOnly ? '关闭' : '取消'}
              </button>
              {!readOnly && (
                <button
                  type="submit"
                  className="mi-primary"
                  disabled={!!busy || !form.title.trim() || !form.zh.trim() || priced || !!issue || conflict}
                >
                  {busy === 'save' ? '正在保存…' : '保存回复'}
                </button>
              )}
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}
