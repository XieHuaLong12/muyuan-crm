'use client';
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, RefreshCw, Send } from 'lucide-react';
import { api } from '@/lib/client';
import { Dialog } from '@/components/ui/dialog';
import { mattressInputError, mattressKind } from '@/lib/wa-template';
import { templateHoles } from '@/lib/inbox-guard';
import { FIRST_TOUCH_PRODUCT_LINES } from '@/lib/constants';
import { type TemplateList, type Thread, requestId } from './types';
import { explain } from './RoomTypes';
import { TemplateFoldPreview } from './TemplateFoldPreview';
import { marketingLineLimit } from './template-fold';
import styles from './TemplateFoldPreview.module.css';

export type WaOutcome = {
  message: { id: string; status: string; conversationId?: string | null };
  error?: string;
};
export function waResult(result: WaOutcome) {
  if (result.error) return result.error;
  const status = result.message.status;
  // 投递状态随消息刷新，避免发送区一直停留在提交时的状态。
  if (['ENQUEUED', 'SENT', 'DELIVERED', 'READ'].includes(status)) return '';
  if (status === 'FAILED') return '消息未被接受，请核对后再试';
  if (status === 'PENDING' || status === 'UNKNOWN') return '发送结果待核实，请勿重复提交';
  return '平台状态尚待核对';
}
export function TemplatePicker({
  thread: t,
  close,
  changed,
  onUseDraft,
  disabled = false,
}: {
  thread: Thread;
  close: () => void;
  changed: (msg: string) => void;
  onUseDraft?: (text: string) => void;
  disabled?: boolean;
}) {
  const { customer, sending, activeRoom } = t;
  const [data, setData] = useState<TemplateList>();
  const [id, choose] = useState('');
  const [values, fill] = useState<string[]>([]);
  const [expanded, expand] = useState(false);
  const [fieldOrder, setFieldOrder] = useState<number[]>([]);
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const inFlight = useRef(false);
  const [refresh, reload] = useState(0);
  const [imageState, setImage] = useState<'pending' | 'loaded' | 'error'>('pending');
  const [bound] = useState(t.messages.at(-1)?.id || null);
  const valid = sending.templates && sending.configured && !sending.optedOut && !!sending.businessKey;
  const [sendingVersion] = useState(sending.businessVersion);
  const [revision] = useState(sending.revision);
  const [attempt, newAttempt] = useState(requestId);
  const identity = JSON.stringify([customer.id, activeRoom, sending.businessKey, sending.recipient]);
  const [original] = useState(identity);
  const stale =
    original !== identity ||
    bound !== (t.messages.at(-1)?.id || null) ||
    sendingVersion !== sending.businessVersion ||
    revision !== sending.revision;

  const select = (list: TemplateList, next: string, previous?: { id: string; values: string[] }) => {
    const fields = list.fills[next] ?? [];
    const from = previous && list.fills[previous.id];
    // Carry corrections between the two approved variants only if both snapshots
    // describe the same five suggestions. Never reuse another customer's draft.
    const pair =
      previous &&
      [previous.id, next].every(
        (key) => mattressKind(list.templates.find((t) => t.id === key)?.name ?? '') === 'business',
      );
    const compatible =
      pair &&
      fields.length === 5 &&
      fields.every((f, i) => !!f.source && f.source === from?.[i]?.source && f.value === from[i].value);
    const inputs = compatible ? previous.values : fields.map((f) => f.value);
    choose(next);
    fill(inputs);
    // Keep missing fields at the top, without reordering them as the salesperson types.
    setFieldOrder(
      inputs.map((_, i) => i).sort((a, b) => Number(!!inputs[a].trim()) - Number(!!inputs[b].trim())),
    );
    expand(inputs.some((v) => !v.trim()));
    setImage('pending');
    fail('');
    newAttempt(requestId());
  };

  useEffect(() => {
    let live = true;
    if (!valid || !sending.businessKey || stale) return;
    const query = new URLSearchParams({ customerId: customer.id, businessKey: sending.businessKey });
    if (activeRoom) query.set('conversationId', activeRoom);
    if (refresh) query.set('refresh', '1');
    fail('');
    setData(undefined);
    api<TemplateList>('whatsapp/templates?' + query)
      .then((list) => {
        if (!live) return;
        setData(list);
        select(list, list.suggestion?.templateId || '');
      })
      .catch((e) => {
        if (live) fail(explain(e));
      });
    return () => {
      live = false;
    };
  }, [activeRoom, customer.id, refresh, sending.businessKey, valid, stale]);

  const template = data?.templates.find((v) => v.id === id);
  const fields = data?.fills[id] ?? [];
  const previewKey = data?.previews?.[id];
  const params = values.map((v) => v.trim());
  const preview =
    template?.body.replace(/\{\{\s*(\d+)\s*\}\}/g, (all, n) => params[Number(n) - 1] || all) || '';
  const missing = params.filter((v) => !v).length;
  const edited = params.filter((v, i) => v && v !== fields[i]?.value).length;
  const inputError = template ? mattressInputError(template.name, params) : '';
  const foldLimit = template && marketingLineLimit(template.category, template.imageUrl);
  const previewValid =
    !inputError &&
    !!template &&
    !!previewKey &&
    !!preview &&
    !templateHoles(preview) &&
    params.length === template.variables &&
    !missing;
  const ready =
    previewValid &&
    !disabled &&
    valid &&
    !busy &&
    !stale &&
    template.imageUrl !== null &&
    (!template.imageUrl || imageState === 'loaded');

  function edit(index: number, value: string) {
    fill((current) => current.map((s, i) => (index === i ? value : s)));
    fail('');
    newAttempt(requestId());
  }

  async function send() {
    if (!ready || inFlight.current) return;
    inFlight.current = true;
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
        params,
        previewKey,
        expectedText: preview,
      });
      changed(waResult(response));
      close();
    } catch (e) {
      fail(explain(e));
    } finally {
      inFlight.current = false;
      wait(false);
    }
  }

  return (
    <Dialog
      open
      onClose={() => {
        if (!inFlight.current) close();
      }}
      title="WhatsApp · 已审核模板"
      className="mi-dialog mi-template"
    >
      <div className="mi-form">
        <div className="mi-template-party">
          <span>
            {sending.alias || '未选业务号'} → <strong>{customer.name}</strong> ·{' '}
            {data?.recipient || sending.recipient || '号码待核实'}
          </span>
          {valid && !disabled && !stale && (
            <button
              type="button"
              aria-label="重新读取审核状态和客户资料"
              title="重新读取审核状态和客户资料"
              disabled={busy || (!data && !error)}
              onClick={() => reload((v) => v + 1)}
            >
              <RefreshCw size={15} />
            </button>
          )}
        </div>
        {valid && disabled && <p className="mi-alert">连接或发送权限暂不可用，请稍后核对。</p>}
        {!valid ? (
          <p className="mi-alert">
            {sending.optedOut ? '客户已退订' : sending.reason || '当前通道未接入审核模板，不能自动切换号码。'}
          </p>
        ) : stale ? (
          <p className="mi-alert">会话或业务号已变化，请重新打开模板。</p>
        ) : (
          <>
            {!data && !error && <p role="status">正在读取已审核模板和客户资料…</p>}
            {data && !data.templates.length && <p>该业务号暂无可用的已审核模板。</p>}
            {data && data.templates.length > 0 && (
              <div>
                <select
                  aria-label="选择审核模板"
                  disabled={busy}
                  value={id}
                  onChange={(e) => select(data, e.target.value, { id, values })}
                >
                  {!id && <option value="">请选择适合该客户的模板</option>}
                  {data.templates.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} · {v.imageUrl === undefined ? '文字' : v.imageUrl ? '图文' : '图文待配图'} ·{' '}
                      {mattressKind(v.name) && v.category === 'MARKETING'
                        ? '营销'
                        : [v.language, v.category].filter(Boolean).join(' · ')}
                    </option>
                  ))}
                </select>
                {data.outreach && (
                  <small>
                    破冰分配 · {data.outreach.scriptCode}
                    {data.outreach.templateId
                      ? data.outreach.templateId === id
                        ? ' · 已匹配'
                        : ' · 当前另选模板'
                      : ' · 暂无匹配模板'}
                  </small>
                )}
              </div>
            )}
            {data && template && (
              <>
                <div className="mi-template-preview" dir="auto">
                  {template.imageUrl && (
                    // The public asset displayed here must be exactly the one sent to the provider.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      key={id}
                      src={template.imageUrl}
                      alt="随模板发送的产品图"
                      referrerPolicy="no-referrer"
                      onLoad={() => setImage('loaded')}
                      onError={() => setImage('error')}
                    />
                  )}
                  {template.body.split(/(\{\{\s*\d+\s*\}\})/g).map((part, i) => {
                    if (i % 2 === 0) return part;
                    const index = Number(part.replace(/\D/g, '')) - 1;
                    return (
                      <mark key={i} className={params[index] ? '' : 'is-empty'} title={fields[index]?.label}>
                        {params[index] || '待填' + (fields[index]?.label || index + 1)}
                      </mark>
                    );
                  })}
                </div>
                {previewValid && foldLimit && (
                  <TemplateFoldPreview key={id} text={preview} limit={foldLimit} />
                )}
                {template.imageUrl === null && (
                  <p className="mi-alert">尚未配置正式配图，请联系管理员或选择文字版。</p>
                )}
                {template.imageUrl && imageState === 'error' && (
                  <p className="mi-alert">配图无法预览，请检查图片或选择文字版。</p>
                )}
                {!previewKey && <p className="mi-alert">预览已失效，请重新读取或刷新页面。</p>}
                {!!values.length && (
                  <details open={expanded} onToggle={(e) => expand(e.currentTarget.open)}>
                    <summary>
                      <span>
                        {missing
                          ? '还需填写 ' + missing + ' 项'
                          : edited
                            ? '已填齐 · 手动调整 ' + edited + ' 项'
                            : '已自动填入 ' + values.length + ' 项'}
                      </span>
                      <span>
                        {expanded ? '收起' : '查看与修改'} <ChevronDown size={15} />
                      </span>
                    </summary>
                    <div className="mi-template-fields">
                      {fieldOrder.map((i) => {
                        const v = values[i];
                        const field = fields[i];
                        const label = field?.source ? field.label : '变量 ' + (i + 1);
                        return (
                          <label key={i}>
                            {label}
                            {field?.source === 'platform' ? (
                              <select
                                aria-label={label}
                                value={v}
                                disabled={busy}
                                onChange={(e) => edit(i, e.target.value)}
                              >
                                <option value="">请选择来源渠道</option>
                                <option>Facebook</option>
                                <option>Instagram</option>
                              </select>
                            ) : (
                              <input
                                aria-label={label}
                                value={v}
                                disabled={busy}
                                maxLength={1000}
                                placeholder={'请填写' + label}
                                list={field?.source === 'productLine' ? 'mi-lines' : undefined}
                                onChange={(e) => edit(i, e.target.value)}
                              />
                            )}
                            <small>
                              {v.trim() && v.trim() !== field?.value
                                ? '本次手动填写'
                                : field?.source
                                  ? field.note
                                  : field?.context || '请核实后填写'}
                            </small>
                          </label>
                        );
                      })}
                    </div>
                    <datalist id="mi-lines">
                      {FIRST_TOUCH_PRODUCT_LINES.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </datalist>
                  </details>
                )}
                <div className={onUseDraft ? 'mi-template-actions ' + styles.actions : 'mi-template-actions'}>
                  <small>{inputError || (missing ? '补齐资料后可发送' : onUseDraft ? '推荐普通回复，仅填入文字' : '请核对收件人和预览内容')}</small>
                  {onUseDraft && (
                    <button
                      type="button"
                      disabled={!ready}
                      className="mi-primary"
                      title="只将文字填入回复框，不会发送或附带配图"
                      onClick={() => {
                        if (ready && !inFlight.current) onUseDraft(preview);
                      }}
                    >
                      填入普通回复
                    </button>
                  )}
                  <button type="button" disabled={!ready} className={onUseDraft ? undefined : 'mi-primary'} onClick={send}>
                    <Send size={15} />
                    {busy ? '正在提交…' : '发送模板'}
                  </button>
                </div>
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
