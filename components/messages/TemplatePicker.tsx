'use client';
import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '@/lib/client';
import { Dialog } from '@/components/ui/dialog';
import { templateHoles } from '@/lib/inbox-guard';
import { FIRST_TOUCH_PRODUCT_LINES } from '@/lib/constants';
import { type TemplateList, type Thread, requestId } from './types';
import { explain } from './RoomTypes';

export type WaOutcome = { message: { id: string; status: string; conversationId?: string | null }; error?: string };
export function waResult(result: WaOutcome) {
  const messages: Record<string, string> = {
    PENDING: '提交处理中，等待平台回执',
    ENQUEUED: '平台已受理，等待发送回执',
    SENT: '发送已确认',
    DELIVERED: '已送达',
    READ: '对方已读',
    FAILED: '消息未被接受，请核对后再试',
    UNKNOWN: '发送结果待核实，请勿重复提交',
  };
  return result.error || messages[result.message.status] || '平台状态尚待核对';
}
export function TemplatePicker({
  thread: t,
  close,
  changed,
}: {
  thread: Thread;
  close: () => void;
  changed: (msg: string) => void;
}) {
  const { customer, sending, activeRoom } = t;
  const [data, setData] = useState<TemplateList>(),
    [id, choose] = useState(''),
    [values, fill] = useState<string[]>([]);
  const [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [refresh, reload] = useState(0),
    [bound] = useState(t.messages.at(-1)?.id || null);
  const valid = sending.templates && sending.configured && !sending.optedOut && !!sending.businessKey;
  const [sendingVersion] = useState(sending.businessVersion);
  const [revision] = useState(sending.revision);
  const [attempt, newAttempt] = useState(requestId);
  const stale =
    bound !== (t.messages.at(-1)?.id || null) || sendingVersion !== sending.businessVersion || revision !== sending.revision;
  const select = (list: TemplateList, next: string) => {
    choose(next);
    fill(list.fills[next]?.map((v) => v.value) || []);
    newAttempt(requestId());
  };
  useEffect(() => {
    let live = true;
    if (!valid || !sending.businessKey) return;
    const query = new URLSearchParams({ customerId: customer.id, businessKey: sending.businessKey });
    if (activeRoom) query.set('conversationId', activeRoom);
    if (refresh) query.set('refresh', '1');
    fail('');
    setData(undefined);
    api<TemplateList>('whatsapp/templates?' + query)
      .then((list) => {
        if (!live) return;
        setData(list);
        select(list, list.suggestion?.templateId || list.templates[0]?.id || '');
      })
      .catch((e) => {
        if (live) fail(explain(e));
      });
    return () => {
      live = false;
    };
  }, [activeRoom, customer.id, refresh, sending.businessKey, valid]);
  const template = data?.templates.find((v) => v.id === id);
  const preview = template?.body.replace(/\{\{\s*(\d+)\s*\}\}/g, (all, n) => values[Number(n) - 1]?.trim() || all) || '';
  async function send() {
    if (
      !valid ||
      !template ||
      busy ||
      stale ||
      !confirm('将使用 ' + sending.alias + ' 向 ' + customer.name + ' 发送已审核模板。请核对客户和内容后再确认。')
    )
      return;
    wait(true);
    fail('');
    try {
      const response = await api<WaOutcome>('whatsapp/templates', 'POST', {
        customerId: customer.id,
        conversationId: activeRoom,
        businessKey: sending.businessKey,
        businessVersion: sendingVersion,
        revision,
        basedOnMessageId: bound,
        requestId: attempt,
        templateId: id,
        params: values.map((v) => v.trim()),
        expectedText: preview,
      });
      changed(waResult(response));
      close();
    } catch (e) {
      fail(explain(e));
    } finally {
      wait(false);
    }
  }
  return (
    <Dialog open onClose={close} title="WhatsApp · 已审核模板" className="mi-dialog">
      <div className="mi-form">
        <p>
          {sending.alias || '未选业务号'} → {customer.name} ·{' '}
          {sending.recipient || customer.whatsapp || customer.phone || '号码待核实'}
        </p>
        {!valid ? (
          <p className="mi-alert">
            {sending.optedOut ? '客户已退订' : sending.reason || '当前通道未接入审核模板，不能自动切换号码。'}
          </p>
        ) : (
          <>
            {!data && !error && <p>正在查询本业务号的已审核模板…</p>}
            <button disabled={busy} onClick={() => reload((v) => v + 1)}>
              <RefreshCw size={14} />
              重新读取审核状态
            </button>
            {data?.outreach && (
              <p>
                破冰分配 · {data.outreach.scriptCode}
                {data.outreach.templateId ? '' : ' · 暂无对应模板'}
              </p>
            )}
            {data && !data.templates.length && <p>该号码没有可用的已审核文本模板。</p>}
            {data && template && (
              <>
                <select aria-label="选择审核模板" value={id} onChange={(e) => select(data, e.target.value)}>
                  {data.templates.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} · {v.language} · {v.category}
                    </option>
                  ))}
                </select>
                {values.map((v, i) => {
                  const source = data.fills[id]?.[i];
                  return (
                    <label key={i}>
                      {source?.label || '变量 ' + (i + 1)}
                      <input
                        value={v}
                        list={source?.source === 'productLine' ? 'mi-lines' : undefined}
                        onChange={(e) => {
                          fill((a) => a.map((s, j) => (i === j ? e.target.value : s)));
                          newAttempt(requestId());
                        }}
                      />
                      <small>{source?.note}</small>
                    </label>
                  );
                })}
                <datalist id="mi-lines">
                  {FIRST_TOUCH_PRODUCT_LINES.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </datalist>
                <strong>将发送内容</strong>
                <p className="mi-original" dir="auto">
                  {preview}
                </p>
                <p>成交条款和客户信息需逐项核实。平台受理后仍需等待发送回执。</p>
                {stale && <p className="mi-alert">会话或业务号已变化，请重新打开模板。</p>}
                <button
                  disabled={busy || stale || !preview || templateHoles(preview) || values.some((v) => !v.trim())}
                  className="mi-primary"
                  onClick={send}
                >
                  {busy ? '正在提交…' : '核对并发送模板'}
                </button>
              </>
            )}
          </>
        )}
        {error && (
          <div className="mi-alert" role="alert">
            {error}
          </div>
        )}
      </div>
    </Dialog>
  );
}
