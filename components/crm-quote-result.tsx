'use client';
import { useState } from 'react';
import { api } from '@/lib/client';
import type { QuoteResult } from '@/services/crm-quote-result-service';
import { Dialog } from './ui/dialog';

export function QuoteDecision({ quoteId, outcome, onSaved }: { quoteId: string; outcome: QuoteResult; onSaved: () => void }) {
  const [selected, select] = useState<QuoteResult['actions'][number]>();
  const [reason, setReason] = useState('');
  const [busy, pending] = useState(false);
  const [error, fail] = useState('');
  return (
    <>
      <strong>{outcome.label}</strong>
      {outcome.actions.map((a) => (
        <button
          type="button"
          className="bos-button"
          key={a.action}
          onClick={() => {
            select(a);
            setReason('');
            fail('');
          }}
        >
          {a.action === 'RESTORED' ? a.label : '登记' + a.label}
        </button>
      ))}
      {outcome.history.length > 0 && (
        <details>
          <summary>决定记录 · {outcome.history.length}</summary>
          {outcome.history.map((e) => (
            <p key={e.id}>
              {new Date(e.at).toLocaleString('zh-CN')} · {e.label} · {e.reason}
            </p>
          ))}
        </details>
      )}
      {selected && (
        <Dialog
          open
          title={'报价状态 · ' + selected.label}
          onClose={() => {
            if (!busy) select(undefined);
          }}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy) return;
              pending(true);
              fail('');
              try {
                await api('crm/quote-result', 'POST', { quoteId, revision: outcome.revision, action: selected.action, reason });
                select(undefined);
                onSaved();
              } catch (e) {
                fail((e as Error).message);
              } finally {
                pending(false);
              }
            }}
          >
            <p>记录客户的决定和依据。原报价与发送记录保留，成交需另行登记。</p>
            <label>
              依据或更正原因
              <textarea
                rows={4}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                required
                minLength={2}
                maxLength={500}
              />
            </label>
            {error && <p role="alert">{error}</p>}
            <div className="form-actions">
              <button type="button" disabled={busy} onClick={() => select(undefined)}>
                取消
              </button>
              <button type="submit" className="primary" disabled={busy || reason.trim().length < 2}>
                {busy ? '正在保存…' : '确认登记'}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
