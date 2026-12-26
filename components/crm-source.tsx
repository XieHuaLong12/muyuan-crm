'use client';
import { useState } from 'react';
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import { api } from '@/lib/client';
import { manualChannels, type SourceRecord } from '@/lib/crm-source';
import { Dialog } from './ui/dialog';

const fields = ['utmSource', 'utmMedium', 'utmCampaign', 'utmContent', 'utmTerm'] as const;
type Props = { id: string; tz: string; original?: SourceRecord; onChange: () => void };
export function ManualSource({ id, tz, original, onChange }: Props) {
  const [key, open] = useState('');
  const [channel, choose] = useState<string>(original?.channel || 'EXHIBITION');
  const [error, fail] = useState('');
  const [busy, pending] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          open(crypto.randomUUID());
          choose(original?.channel || 'EXHIBITION');
          fail('');
        }}
      >
        {original ? '更正标记' : '登记手工来源'}
      </button>
      {key && (
        <Dialog
          open
          onClose={() => {
            if (!busy) open('');
          }}
          title={original ? '更正手工来源' : '登记手工来源'}
        >
          <form
            className="v-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy) return;
              const fd = new FormData(e.currentTarget);
              const value = (name: string) => String(fd.get(name) || '');
              pending(true);
              fail('');
              try {
                const date = fromZonedTime(value('occurredAt'), tz);
                if (!Number.isFinite(+date) || formatInTimeZone(date, tz, "yyyy-MM-dd'T'HH:mm") !== value('occurredAt'))
                  throw Error('请核对当地日期与时间');
                await api('crm/sources', 'POST', {
                  requestId: key,
                  customerId: id,
                  channel,
                  description: value('description'),
                  occurredAt: date.toISOString(),
                  ...Object.fromEntries(fields.map((k) => [k, value(k)])),
                  ...(original
                    ? { correction: { leadKey: original.leadKey, revision: original.revision, reason: value('reason') } }
                    : {}),
                });
                open('');
                onChange();
              } catch (e) {
                fail((e as Error).message);
              } finally {
                pending(false);
              }
            }}
          >
            <p>仅保留人工证据，不分摊广告成本，不更改交易归因。</p>
            <label>
              渠道
              <select value={channel} onChange={(e) => choose(e.target.value)}>
                {Object.entries(manualChannels).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              进线时间 · {tz}
              <input
                type="datetime-local"
                name="occurredAt"
                required
                defaultValue={formatInTimeZone(original?.occurredAt || new Date(), tz, "yyyy-MM-dd'T'HH:mm")}
              />
            </label>
            <label>
              来源依据
              <textarea name="description" maxLength={500} minLength={2} required defaultValue={original?.description} />
            </label>
            {channel === 'UTM' &&
              fields.map((key, i) => (
                <label key={key}>
                  {'utm_' + key.slice(3).toLowerCase()}
                  {i < 2 ? ' *' : ''}
                  <input name={key} maxLength={160} required={i < 2} defaultValue={original?.[key]} />
                </label>
              ))}
            {original && (
              <label>
                更正原因
                <textarea name="reason" minLength={2} maxLength={400} required />
              </label>
            )}
            {error && <p role="alert">{error}</p>}
            <button className="primary" disabled={busy}>
              {busy ? '保存中…' : '保存人工标记'}
            </button>
          </form>
        </Dialog>
      )}
    </>
  );
}
