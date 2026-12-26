'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronRight, RefreshCw, Settings2 } from 'lucide-react';
import { api } from '@/lib/client';
import { Dialog } from './ui/dialog';
import { explain, type Business } from './messages/RoomTypes';
import { formatDateTime } from './messages/types';

const states = [
  ['NORMAL', '允许已有授权的操作'],
  ['READ_ONLY', '只读'],
  ['REVOKED', '停用并清理会话缓存'],
];
const providerName = (p: string) => (p === 'cloud_api' ? 'Cloud API' : p === 'gupshup' ? 'Gupshup' : '历史导入');
type Edited = Pick<Business, 'key' | 'alias' | 'brand' | 'mode' | 'version'>;
export function WaBusinessManager({ initial, timezone }: { initial: Business[]; timezone: string }) {
  const [all, setAll] = useState(initial),
    [editing, edit] = useState<Edited>(),
    [confirmed, confirm] = useState(false);
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [notice, tell] = useState('');
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const seq = ++sequence.current;
    wait(true);
    fail('');
    tell('');
    try {
      const data = await api<Business[]>('whatsapp/businesses');
      if (seq === sequence.current) setAll(data);
    } catch (e) {
      if (seq === sequence.current) fail(explain(e));
    } finally {
      if (seq === sequence.current) wait(false);
    }
  }, []);
  useEffect(() => {
    const refresh = () => void load();
    window.addEventListener('crm:wa-business', refresh);
    return () => window.removeEventListener('crm:wa-business', refresh);
  }, [load]);
  const original = all.find((a) => a.key === editing?.key);
  const switched = editing?.mode !== original?.mode;
  function begin(b?: Business) {
    if (b) edit({ key: b.key, version: b.version, alias: b.alias, brand: b.brand, mode: b.mode });
    else edit(undefined);
    fail('');
    tell('');
    confirm(false);
  }
  async function save() {
    if (!editing || busy || (switched && !confirmed)) return;
    const seq = ++sequence.current;
    wait(true);
    fail('');
    tell('');
    try {
      const data = await api<Business[]>('whatsapp/businesses', 'PATCH', { ...editing, confirmed });
      if (seq !== sequence.current) return;
      setAll(data);
      edit(undefined);
      tell('业务号设置已更新，请按新权限操作。');
    } catch (e) {
      if (seq === sequence.current) fail(explain(e));
    } finally {
      if (seq === sequence.current) wait(false);
    }
  }
  const show = (date: string | null) => (date ? formatDateTime(date, timezone) : '暂无记录');
  return (
    <section className="wa-business" aria-label="业务号与权限">
      <header>
        <strong>业务号与权限 · {all.length}</strong>
        <button type="button" disabled={busy} onClick={() => void load()}>
          <RefreshCw size={15} />
          刷新
        </button>
      </header>
      <p>每个号码单独判断接收身份、服务窗口、模板和最近来信。销售只能查看有权访问的客户。</p>
      {!editing && error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {all.length === 0 && <p className="wa-empty">当前没有业务号。可在下方通过官方授权连接，或核对 Gupshup 配置。</p>}
      {all.map((b) => (
        <section id={'business-' + b.key} key={b.key}>
          <header>
            <div>
              <strong>{b.alias}</strong>
              <p>
                {b.brand || '品牌待设置'} · {providerName(b.provider)} · {b.display}
              </p>
            </div>
            <button type="button" onClick={() => begin(b)} disabled={busy} aria-label={'设置 ' + b.alias}>
              <Settings2 size={15} />
              管理
            </button>
          </header>
          <dl>
            <div>
              <dt>授权状态</dt>
              <dd>{b.connected ? '有连接配置' : '未连接'}</dd>
            </div>
            <div>
              <dt>操作范围</dt>
              <dd>{b.mode === 'REVOKED' ? '已停用' : b.canSend ? '核对后发送' : '只读'}</dd>
            </div>
            <div>
              <dt>审核模板</dt>
              <dd>{b.templates ? '可选择已审核模板' : '当前不可用'}</dd>
            </div>
            <div>
              <dt>最近核验</dt>
              <dd>{show(b.lastVerifiedAt)}</dd>
            </div>
            <div>
              <dt>最近入站</dt>
              <dd>{show(b.lastEventAt)}</dd>
            </div>
          </dl>
          <footer>
            {b.reason && <p>{b.reason}</p>}
            {b.mode !== 'REVOKED' && (
              <Link href={'/messages?platform=WHATSAPP&assetId=' + b.key}>
                查看该号会话
                <ChevronRight size={14} />
              </Link>
            )}
          </footer>
        </section>
      ))}
      <Dialog
        open={!!editing}
        onClose={() => {
          if (!busy) begin();
        }}
        title="管理业务号"
        className="mi-dialog"
      >
        {editing && original && (
          <form
            className="mi-form"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <strong>
              {original.alias} · {providerName(original.provider)} {original.display}
            </strong>
            <label>
              账号别名
              <input value={editing.alias} maxLength={80} onChange={(e) => edit({ ...editing, alias: e.target.value })} />
            </label>
            <label>
              业务品牌
              <input value={editing.brand} maxLength={80} onChange={(e) => edit({ ...editing, brand: e.target.value })} />
            </label>
            <label>
              本系统内的操作范围
              <select
                value={editing.mode}
                onChange={(e) => {
                  edit({ ...editing, mode: e.target.value });
                  confirm(false);
                }}
              >
                {states.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {switched && (
              <>
                {editing.mode === 'REVOKED' ? (
                  <p role="alert">
                    停用影响所有成员。将清理该号的私人草稿、标星、内部备注、译文和偏好，移除本地 Cloud API
                    凭证。原始客户、消息和附件保留。如需撤销平台授权，还需在对应官方后台处理。
                  </p>
                ) : (
                  <p>本操作影响所有成员。未配置的通道、禁联和已过期的窗口仍然不可用。</p>
                )}
                <label className="mi-check">
                  <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
                  已核对号码与权限影响
                </label>
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="mi-flex">
              <button disabled={busy || (switched && !confirmed)} className="mi-primary">
                {busy ? '保存中…' : '保存设置'}
              </button>
              {error && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    begin();
                    void load();
                  }}
                >
                  放弃本次修改并刷新
                </button>
              )}
            </div>
          </form>
        )}
      </Dialog>
    </section>
  );
}
