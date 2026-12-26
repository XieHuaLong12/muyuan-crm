'use client';
import { useState } from 'react';
import { Card, Button } from '@/components/ui/bos';
import { api, dateTimeText } from '@/lib/client';
import type { AdCreativeOverview } from '@/services/ad-creative-service';

export function AdCreative({ data, zone }: { data: AdCreativeOverview; zone: string }) {
  const [value, setValue] = useState(data);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  if (value.status === 'UNKNOWN')
    return (
      <Card>
        <h2>素材与投放地区</h2>
        <p>{value.reason}</p>
      </Card>
    );
  const { adId, accountId, preview } = value;
  async function refresh() {
    if (!window.confirm('读取该账户当前广告素材和投放地区？不会调整广告或预算。')) return;
    setBusy(true);
    setError('');
    try {
      setValue(await api<AdCreativeOverview>('analytics/ads/creative', 'POST', { accountId, adId }));
    } catch (e) {
      setError(e instanceof Error ? e.message : '暂时无法核对素材');
      setValue((prior) => (prior.status === 'KNOWN' ? { ...prior, preview: null, reason: '' } : prior));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <h2>素材与投放地区</h2>
      <p>
        账户 {accountId} · {value.campaign} / {value.adset} / {value.title} · 素材{' '}
        {value.creativeName || value.creativeId || '编号未知'}
      </p>
      {preview ? (
        <>
          <h3>{preview.title || '未返回标题'}</h3>
          <p>{preview.copy || '此素材没有可读取的文案。'}</p>
          <p>
            地区 {preview.regions.join('、') || '平台未返回'} · 表单 {preview.formId || '未返回'} · 读取于{' '}
            {dateTimeText(preview.syncedAt, zone)}
          </p>
          {preview.url ? (
            <a href={preview.url} target="_blank" rel="noreferrer noopener" referrerPolicy="no-referrer" className="bos-button">
              打开授权缩略图
            </a>
          ) : (
            <p>预览链接不可用，请在原广告账户核对。</p>
          )}
          <small>此处展示当前版本。历史询盘按当时记录的素材编号核对。</small>
        </>
      ) : (
        <p>{value.reason}</p>
      )}
      {error && <p role="alert">{error}</p>}
      {value.enabled && (
        <Button disabled={busy} onClick={refresh}>
          {busy ? '读取中…' : '按需核对当前素材'}
        </Button>
      )}
    </Card>
  );
}
