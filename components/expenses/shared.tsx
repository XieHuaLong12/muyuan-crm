'use client';
import { useEffect, useRef, useState } from 'react';
import { Button, Input } from '@/components/ui/bos';
import { api } from '@/lib/client';
import type { ExpenseReport } from '@/services/expense-service';
export type MoneyRow = ExpenseReport['rows'][number];
export type Plan = ExpenseReport['plans'][number];
export type SaveResult = { id: string; version: number; linkedId?: string };
export type Save = (message: string) => void;
export const failText = (e: unknown) =>
  e instanceof Error && e.name !== 'TypeError' ? e.message : '暂时无法连接，请核对网络后重试';
export const simpleKey = () => crypto.randomUUID();
export function useExpenseSave() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const key = useRef('');
  async function run(save: (requestId: string) => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    if (!key.current) key.current = simpleKey();
    try {
      await save(key.current);
      key.current = '';
    } catch (e) {
      setError(failText(e));
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return { run, error, busy };
}

export function FormEnd({ busy, error, label, close }: { busy: boolean; error: string; label: string; close: () => void }) {
  return (
    <footer className="em-end">
      {error && <p role="alert">{error}</p>}
      <Button disabled={busy} onClick={close}>
        取消
      </Button>
      <Button disabled={busy} variant="primary" type="submit">
        {busy ? '保存中…' : label}
      </Button>
    </footer>
  );
}

type PickOption = { id: string; label: string };
export function ReferencePicker({
  name,
  label,
  initial = '',
  accountId = '',
}: {
  name: 'adId' | 'customerId' | 'orderId';
  label: string;
  initial?: string;
  accountId?: string;
}) {
  const [selected, setSelected] = useState<PickOption>({ id: initial, label: initial });
  const [q, setQuery] = useState('');
  const [rows, setRows] = useState<PickOption[]>([]);
  const [status, setStatus] = useState('');
  useEffect(() => {
    let active = true;
    if (!q.trim()) {
      setRows([]);
      setStatus('');
      return;
    }
    setStatus('正在查找…');
    const timer = setTimeout(() => {
      api<PickOption[]>('expenses/links', 'POST', { kind: name, q, adAccountId: accountId })
        .then((result) => {
          if (active) {
            setRows(result);
            setStatus(result.length ? '' : '没有匹配的记录');
          }
        })
        .catch((e) => {
          if (active) setStatus(failText(e));
        });
    }, 280);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [q, name, accountId]);
  return (
    <div className="em-ref">
      <input name={name} type="hidden" value={selected.id} />
      {selected.id ? (
        <div>
          {label}
          <Button onClick={() => setSelected({ id: '', label: '' })} aria-label={'清除' + label}>
            {selected.label} ×
          </Button>
        </div>
      ) : (
        <label>
          {label}
          <Input placeholder="按名称或编号查找" maxLength={90} value={q} onChange={(e) => setQuery(e.target.value)} />
        </label>
      )}
      {q && (
        <div className="em-suggestions">
          {status ? (
            <small role="status">{status}</small>
          ) : (
            rows.map((row) => (
              <button
                type="button"
                key={row.id + row.label}
                onClick={() => {
                  setSelected(row);
                  setQuery('');
                }}
              >
                {row.label}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export async function attachReceipt(id: string, version: number, file: File, requestId: string): Promise<SaveResult> {
  const form = new FormData();
  form.set('file', file);
  form.set('version', String(version));
  form.set('requestId', requestId);
  const response = await fetch('/api/expenses/' + encodeURIComponent(id) + '/receipts', { method: 'POST', body: form });
  const result = await response.json();
  if (!result.success) throw new Error(result.error || '凭证保存失败');
  return result.data;
}
