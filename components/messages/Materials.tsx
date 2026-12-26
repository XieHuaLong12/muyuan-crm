'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, FileText, Loader2, Search, X } from 'lucide-react';
import type { MessageScope } from '@/lib/inbox-context';
import { api } from '@/lib/client';
import { MATERIAL_CATEGORIES, MATERIAL_LANGUAGES, fileSize, languageBadge } from '@/lib/sales-materials';
import { FIRST_TOUCH_PRODUCT_LINES } from '@/lib/constants';
import { formatDateTime } from './types';

type Picker = {
  language: string;
  files: {
    id: string;
    title: string;
    category: string;
    language: string;
    fileName: string;
    mimeType: string;
    size: number;
    updatedAt: string;
    productLine: string;
    lastSent: string | null;
  }[];
  products: { id: string; model: string; name: string; images: { id: string; hero: boolean; src: string }[] }[];
  recent: { id: string; fileName: string; mimeType: string; sentAt: string; to: string }[];
};
type Kind = 'MATERIAL' | 'PRODUCT_IMAGE' | 'RECENT';
type Picked = { kind: Kind; id: string; version?: string };
const TABS: { key: Kind; label: string }[] = [
  { key: 'MATERIAL', label: '目录与资料' },
  { key: 'PRODUCT_IMAGE', label: '产品图' },
  { key: 'RECENT', label: '最近发过' },
];

/**
 * 产品资料 above the composer: catalogs and spec sheets from the 资料库 (the customer's language first), product
 * photos by model, and files sent lately. The selection attaches to the reviewed draft only.
 */
export function MaterialsPanel({
  customerId,
  timezone,
  canChat,
  onClose,
  onAttach,
  draftTarget,
}: {
  draftTarget: { actorId: string; scope: MessageScope };
  customerId: string;
  timezone: string;
  canChat: boolean;
  onClose: () => void;
  onAttach: (files: { id: string; fileName: string; size: number; mimeType: string }[]) => void;
}) {
  const [tab, setTab] = useState<Kind>('MATERIAL');
  const [q, setQ] = useState('');
  const [data, setData] = useState<Picker>();
  const [picked, setPicked] = useState<Picked[]>([]);
  const [category, categoryOf] = useState(''),
    [language, languageOf] = useState(''),
    [productLine, line] = useState(''),
    [since, date] = useState('');
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      () => {
        api<Picker>('inbox/materials', 'PATCH', {
          customerId,
          q,
          category: category || undefined,
          language: language || undefined,
          productLine: productLine || undefined,
          versionDate: since ? new Date(since + 'T00:00:00').toISOString() : undefined,
        })
          .then((r) => {
            if (current) {
              setData(r);
              setError('');
            }
          })
          .catch((e) => {
            if (current) setError(e.message);
          });
      },
      q ? 240 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [customerId, q, category, language, productLine, since]);

  const has = (kind: Kind, id: string) => picked.some((p) => p.kind === kind && p.id === id);
  const toggle = (kind: Kind, id: string) =>
    setPicked((list) =>
      has(kind, id)
        ? list.filter((p) => !(p.kind === kind && p.id === id))
        : [...list, { kind, id, version: kind === 'MATERIAL' ? data?.files.find((f) => f.id === id)?.updatedAt : undefined }],
    );

  async function send() {
    if (!picked.length || busy) return;
    setBusy('send');
    setError('');
    try {
      const { assets } = await api<{ assets: { id: string; fileName: string; size: number; mimeType: string }[] }>(
        'inbox/materials',
        'POST',
        { customerId, draftTarget, items: picked },
      );
      onAttach(assets);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  const count = (kind: Kind) => picked.filter((p) => p.kind === kind).length;
  return (
    <div className="bos-chat-panel bos-chat-materials" role="dialog" aria-label="产品资料">
      <div className="bos-chat-panel-head">
        <div className="bos-chat-segments" role="tablist" aria-label="资料来源">
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}>
              {t.label}
              {count(t.key) ? ` ${count(t.key)}` : ''}
            </button>
          ))}
        </div>
        <label className="bos-chat-panel-search">
          <Search size={14} aria-hidden="true" />
          <span className="bos-chat-sr">搜资料</span>
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={tab === 'PRODUCT_IMAGE' ? '搜型号或名字，比如 M-803' : '搜资料名称或文件名'}
          />
        </label>
        <button type="button" className="bos-chat-icon-button" onClick={onClose} aria-label="关闭产品资料">
          <X size={16} />
        </button>
      </div>
      {tab === 'MATERIAL' && (
        <div className="mi-file-filters">
          <select aria-label="资料类型" value={category} onChange={(e) => categoryOf(e.target.value)}>
            <option value="">全部类型</option>
            {Object.entries(MATERIAL_CATEGORIES).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <select aria-label="资料语言" value={language} onChange={(e) => languageOf(e.target.value)}>
            <option value="">全部语言</option>
            {Object.entries(MATERIAL_LANGUAGES).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <select aria-label="产品系列" value={productLine} onChange={(e) => line(e.target.value)}>
            <option value="">全部系列</option>
            {FIRST_TOUCH_PRODUCT_LINES.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
          <label>
            版本起始日
            <input aria-label="资料版本起始日" type="date" value={since} onChange={(e) => date(e.target.value)} />
          </label>
        </div>
      )}
      {!canChat && <p className="bos-chat-panel-note">当前通道不可直接发送，请先核对窗口和业务号。</p>}
      <div className="bos-chat-panel-body">
        {!data && !error && (
          <p className="bos-chat-hint" style={{ display: 'block' }}>
            正在加载…
          </p>
        )}
        {data &&
          tab === 'MATERIAL' &&
          (data.files.length ? (
            data.files.map((f) => (
              <div key={f.id} className="mi-file-preview">
                <button
                  type="button"
                  className="bos-chat-pick-row"
                  aria-pressed={has('MATERIAL', f.id)}
                  onClick={() => toggle('MATERIAL', f.id)}
                >
                  <i className="bos-chat-check" aria-hidden="true">
                    {has('MATERIAL', f.id) && <Check size={12} />}
                  </i>
                  <b className="bos-chat-file-badge">
                    {f.mimeType === 'application/pdf'
                      ? 'PDF'
                      : (f.fileName.split('.').pop() || 'FILE').slice(0, 4).toUpperCase()}
                  </b>
                  <span>
                    <strong>{f.title}</strong>
                    <small>
                      {[
                        MATERIAL_CATEGORIES[f.category as keyof typeof MATERIAL_CATEGORIES] ?? f.category,
                        fileSize(f.size),
                        '版本 ' + formatDateTime(f.updatedAt, timezone),
                      ].join(' · ')}
                    </small>
                  </span>
                  <em className={f.language && f.language === data.language ? 'is-match' : undefined}>
                    {languageBadge(f.language)}
                  </em>
                </button>
                <a
                  href={'/api/materials/' + encodeURIComponent(f.id) + '/file?version=' + encodeURIComponent(f.updatedAt)}
                  target="_blank"
                  rel="noreferrer"
                >
                  预览
                </a>
                {f.lastSent && (
                  <small>本客户在 {formatDateTime(f.lastSent, timezone)} 已有同名文件的发送记录，请核对版本。</small>
                )}
              </div>
            ))
          ) : (
            <p className="bos-chat-panel-empty">
              {q ? '没有找到匹配的资料。' : '资料库还没有文件。'}管理员可以在「产品库 · 资料文件」上传产品目录、规格表。
            </p>
          ))}
        {data &&
          tab === 'PRODUCT_IMAGE' &&
          (data.products.length ? (
            data.products.map((p) => (
              <div key={p.id} className="bos-chat-pick-product">
                <span>
                  <strong>{p.model}</strong> · {p.name}
                </span>
                <div>
                  {p.images.map((image, i) => (
                    <button
                      key={image.id}
                      type="button"
                      aria-pressed={has('PRODUCT_IMAGE', image.id)}
                      aria-label={`${p.model} 第 ${i + 1} 张${image.hero ? '（主图）' : ''}`}
                      onClick={() => toggle('PRODUCT_IMAGE', image.id)}
                    >
                      {/* Authenticated product photos from our own route. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={image.src} alt="" loading="lazy" />
                      <i className="bos-chat-check" aria-hidden="true">
                        {has('PRODUCT_IMAGE', image.id) && <Check size={12} />}
                      </i>
                      {image.hero && <small>主图</small>}
                    </button>
                  ))}
                </div>
              </div>
            ))
          ) : (
            <p className="bos-chat-panel-empty">{q ? '没有这个型号的产品图。' : '产品库还没有上传产品图。'}</p>
          ))}
        {data &&
          tab === 'RECENT' &&
          (data.recent.length ? (
            data.recent.map((f) => (
              <button
                key={f.id}
                type="button"
                className="bos-chat-pick-row"
                aria-pressed={has('RECENT', f.id)}
                onClick={() => toggle('RECENT', f.id)}
              >
                <i className="bos-chat-check" aria-hidden="true">
                  {has('RECENT', f.id) && <Check size={12} />}
                </i>
                <FileText size={18} aria-hidden="true" color="currentColor" />
                <span>
                  <strong>{f.fileName}</strong>
                  <small>
                    {formatDateTime(f.sentAt, timezone)} 发给 {f.to}
                  </small>
                </span>
              </button>
            ))
          ) : (
            <p className="bos-chat-panel-empty">最近 60 天你还没在这里发过文件或图片。</p>
          ))}
      </div>
      {error && (
        <p className="bos-chat-error" role="alert">
          {error}
        </p>
      )}
      <div className="bos-chat-panel-foot">
        <span>已选 {picked.length} 个</span>
        <button
          type="button"
          className="bos-chat-panel-send"
          disabled={!picked.length || picked.length > 6 || !!busy}
          onClick={send}
        >
          {busy ? (
            <>
              <Loader2 size={14} />
              正在准备…
            </>
          ) : picked.length > 6 ? (
            '一次最多 6 份'
          ) : (
            '加入草稿'
          )}
        </button>
      </div>
      <p className="bos-chat-panel-tip">
        资料在 <Link href="/products/materials">产品库 · 资料文件</Link> 里维护，更新后请重新核对版本。
      </p>
    </div>
  );
}
