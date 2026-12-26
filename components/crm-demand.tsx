'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Check, Plus, RefreshCw } from 'lucide-react';
import { api } from '@/lib/client';
import type { DemandProfile } from '@/services/demand-profile-service';

type Edit = { field: string; value: string };
type Props = {
  id: string;
  conversation?: string;
  social?: boolean;
  requiresRoom: boolean;
  onAsk?: (text: string) => void;
  onChange: () => void;
};
const options: Record<string, string[]> = {
  mode: ['批发', '零售', '样品评估', '项目采购', '个人自用'],
  buyer: ['门店', '经销商', '项目方', '进口商', '品牌客户', '电商', '个人买家'],
};

/** A read is always free. Only a human selection can trigger extraction or insert text. */
export function CrmDemand({ id, conversation, social, requiresRoom, onAsk, onChange }: Props) {
  const [data, setData] = useState<DemandProfile>();
  const [editing, setEdit] = useState<Edit>();
  const [busy, setBusy] = useState('');
  const [error, fail] = useState('');
  const [retry, reload] = useState(0);
  const [copied, tell] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    let active = true;
    ++generation.current;
    setData(undefined);
    fail('');
    setEdit(undefined);
    setBusy('');
    tell(false);
    void api<DemandProfile>('insights/demand?customerId=' + encodeURIComponent(id))
      .then((d) => {
        if (active) setData(d);
      })
      .catch((e) => {
        if (active) fail(e.message);
      });
    return () => {
      active = false;
    };
  }, [id, conversation, retry]);
  async function run(action: string, edit?: Edit) {
    if (busy || !data) return;
    setBusy(action);
    fail('');
    const seq = ++generation.current;
    try {
      const next = await api<DemandProfile>(
        'insights/demand',
        action === 'scan' ? 'POST' : 'PATCH',
        action === 'scan'
          ? { customerId: id, conversationId: conversation, operationId: crypto.randomUUID() }
          : { customerId: id, revision: data.revision, action, ...edit },
      );
      if (seq !== generation.current) return;
      setData(next);
      setEdit(undefined);
      tell(false);
      onChange();
    } catch (e) {
      if (seq === generation.current) fail((e as Error).message);
    } finally {
      if (seq === generation.current) setBusy('');
    }
  }
  const canScan = !social && (!requiresRoom || !!conversation);
  return (
    <section className="crm-demand">
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" onClick={() => reload((n) => n + 1)}>
            重新读取
          </button>
        </p>
      )}
      {!data && !error && <p role="status">正在读取需求…</p>}
      {data && (
        <>
          <header className="v-line">
            <strong>
              已核实 {data.confirmed} / {data.fields.length} 项
            </strong>
            {data.total > data.confirmed && (
              <button type="button" disabled={!!busy || !!editing} onClick={() => void run('confirmAll')}>
                确认全部建议
              </button>
            )}
            {canScan && (
              <button type="button" disabled={!!busy || !!editing} onClick={() => void run('scan')}>
                <RefreshCw size={13} />
                {busy === 'scan' ? '提取中…' : data.aiConfigured ? 'AI 提取需求' : '按规则提取'}
              </button>
            )}
          </header>
          <p className="muted">
            {social
              ? '可根据当前社交会话手动核实，未读取 WhatsApp 消息。'
              : canScan
                ? '仅提取该会话的客户原话和已有询盘。已确认内容不被覆盖。'
                : '请先从概览选择业务号和会话，再提取消息。'}
          </p>
          {data.aiError && <p role="alert">AI 提取未完成（{data.aiError}），可核对规则识别结果。</p>}
          {data.fields.map((f) => (
            <div className="v-kv crm-demand-field" key={f.field}>
              <span>{f.label}</span>
              <div>
                {editing?.field === f.field ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run('set', editing);
                    }}
                  >
                    <input
                      aria-label={f.label}
                      autoFocus
                      list={options[f.field] ? 'choices-' + f.field : undefined}
                      value={editing.value}
                      maxLength={200}
                      placeholder={f.value ? '清空后保存移除该项' : f.label}
                      onChange={(e) => setEdit({ field: f.field, value: e.target.value })}
                    />
                    {options[f.field] && (
                      <datalist id={'choices-' + f.field}>
                        {options[f.field].map((t) => (
                          <option key={t} value={t} />
                        ))}
                      </datalist>
                    )}
                    <button disabled={!!busy || (!f.value && !editing.value.trim())}>保存</button>
                    <button type="button" disabled={!!busy} onClick={() => setEdit(undefined)}>
                      取消
                    </button>
                  </form>
                ) : (
                  <>
                    <div className="v-line">
                      <strong dir="auto">{f.value || '待补充'}</strong>
                      {f.status === 'SUGGESTED' && (
                        <button
                          disabled={!!busy || !!editing}
                          onClick={() => void run('confirm', { field: f.field, value: f.value })}
                        >
                          <Check size={13} />
                          确认
                        </button>
                      )}
                      <button
                        disabled={!!busy || !!editing}
                        aria-label={(f.value ? '更正' : '补充') + f.label}
                        onClick={() => setEdit({ field: f.field, value: f.value })}
                      >
                        {f.value ? (
                          '更正'
                        ) : (
                          <>
                            <Plus size={13} />
                            填写
                          </>
                        )}
                      </button>
                    </div>
                    {f.value && (
                      <small>
                        {f.source === 'HUMAN' ? '人工填写' : f.source === 'RULE' ? '规则识别' : 'AI 推断'} ·{' '}
                        {f.status === 'CONFIRMED' ? '人工已核实' : '待确认'}
                      </small>
                    )}
                  </>
                )}
                {f.evidence && <blockquote dir="auto">{f.evidence}</blockquote>}
              </div>
            </div>
          ))}
          {data.question && (
            <article className="v-plan">
              <strong>下一句可以问</strong>
              <p dir="auto">{data.question.text}</p>
              <p>{data.question.zh}</p>
              <button
                onClick={async () => {
                  if (onAsk) return onAsk(data.question!.text);
                  try {
                    await navigator.clipboard.writeText(data.question!.text);
                    tell(true);
                  } catch {
                    fail('无法访问剪贴板，请选中问题文字手动复制');
                  }
                }}
              >
                {onAsk ? '插入草稿' : copied ? '已复制' : '复制问题'}
              </button>
            </article>
          )}
          <article className="v-plan">
            <strong>{data.quote.ready ? '报价关键需求已核实' : '报价前还须确认 ' + data.quote.missing.join('、')}</strong>
            <p>价格、起订量和交期按产品资料另行核对。</p>
            <Link className="v-open" href={data.quote.href}>
              准备报价草稿 ↗
            </Link>
          </article>
        </>
      )}
    </section>
  );
}
