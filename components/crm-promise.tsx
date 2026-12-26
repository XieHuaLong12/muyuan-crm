'use client';
import { useState, type ReactNode } from 'react';
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import { api, dateTimeText } from '@/lib/client';
import { Dialog } from './ui/dialog';
import type { PromisePreview } from '@/services/crm-promise-service';

type Props = {
  customerId: string;
  messageId: string;
  source: 'whatsapp' | 'social';
  text?: string;
  onSaved?: () => void;
  children?: ReactNode;
  className?: string;
};
export function PromiseButton({ customerId, messageId, source, children, onSaved, className }: Props) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<PromisePreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const reference = { customerId, messageId, source };
  async function preview() {
    setData(undefined);
    setError('');
    setDone('');
    setOpen(true);
    setBusy(true);
    try {
      setData(await api<PromisePreview>('crm/promises?' + new URLSearchParams(reference)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" className={className} disabled={busy} onClick={() => void preview()}>
        {children ?? '转为承诺'}
      </button>
      {open && (
        <Dialog
          open
          className="sales-form-dialog"
          title="从会话安排跟进"
          onClose={() => {
            if (!busy) setOpen(false);
          }}
        >
          {data ? (
            <form
              className="v-form sales-promise"
              onSubmit={async (e) => {
                e.preventDefault();
                if (busy || done || data.existing) return;
                const fd = new FormData(e.currentTarget);
                const when = String(fd.get('date')) + 'T' + String(fd.get('time'));
                const date = fromZonedTime(when, data.zone);
                if (!Number.isFinite(+date) || formatInTimeZone(date, data.zone, "yyyy-MM-dd'T'HH:mm") !== when) {
                  setError('当地时间无效，请核对时区与日期');
                  return;
                }
                setBusy(true);
                setError('');
                try {
                  const saved = await api<{ repeated: boolean; title: string; due: string }>('crm/promises', 'POST', {
                    ...reference,
                    title: fd.get('title'),
                    due: date.toISOString(),
                    version: data.version,
                    confirmed: true,
                  });
                  setDone(
                    (saved.repeated ? '已存在，未重复创建' : '已保存到跟进计划') +
                      ' · ' +
                      saved.title +
                      ' · ' +
                      dateTimeText(saved.due, data.zone),
                  );
                  window.dispatchEvent(new CustomEvent('crm:work-changed', { detail: { customerId } }));
                  onSaved?.();
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <strong>
                {data.customer} · {dateTimeText(data.at, data.zone)}
              </strong>
              <blockquote dir="auto" style={{ overflowWrap: 'anywhere', maxHeight: 120, overflow: 'auto', margin: 0 }}>
                {data.text}
              </blockquote>
              {data.existing ? (
                <p role="status">
                  已登记 · {data.existing.status} · {dateTimeText(data.existing.due, data.zone)} · {data.existing.title}
                </p>
              ) : done ? (
                <p role="status">{done}</p>
              ) : (
                <>
                  <label>
                    承诺事项
                    <input required maxLength={180} name="title" defaultValue={data.text.trim().slice(0, 180)} />
                  </label>
                  <label>
                    到期日 · {data.zone}
                    <input required type="date" name="date" defaultValue={data.date} />
                  </label>
                  <label>
                    时间
                    <input required type="time" name="time" />
                  </label>
                  <small>
                    {data.date ? '根据原消息日期推算，请核对日期并补选时间。' : '原话中没有明确日期，请指定到期日与时间。'}
                    只创建内部计划，不发送消息。
                  </small>
                  <button className="primary" type="submit" disabled={busy}>
                    {busy ? '正在保存…' : '确认创建承诺'}
                  </button>
                </>
              )}
              {(done || data.existing) && (
                <button type="button" onClick={() => setOpen(false)}>
                  返回会话
                </button>
              )}
            </form>
          ) : busy ? (
            <p role="status">正在核对原消息…</p>
          ) : null}
          {error && (
            <p role="alert">
              {error}{' '}
              <button type="button" onClick={() => void preview()} disabled={busy}>
                重新核对
              </button>
            </p>
          )}
        </Dialog>
      )}
    </>
  );
}
