'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { api, dateTimeText } from '@/lib/client';
import { Button, Input } from '@/components/ui/bos';
import { expenseActions, expenseKinds, expenseLabel, expenseMoney } from '@/lib/expense';
import type { expenseDetail, reconcileExpense } from '@/services/expense-write-service';
import { attachReceipt, failText, FormEnd, useExpenseSave, type MoneyRow, type Save } from './shared';

type Preview = Extract<Awaited<ReturnType<typeof reconcileExpense>>, { token: string }>;
type Detail = Awaited<ReturnType<typeof expenseDetail>>;
type Props = { row: MoneyRow; done: Save; close: () => void };

export function Reconcile({ row, done, close }: Props) {
  const { run, busy, error } = useExpenseSave();
  const [preview, setPreview] = useState<Preview>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [from, setFrom] = useState(row.date),
    [to, setTo] = useState(row.date);
  const base = { expenseId: row.id, version: row.version, from, to };
  const ready =
    !!preview &&
    preview.from === from &&
    preview.to === to &&
    preview.selected.length === chosen.length &&
    preview.selected.every((f) => chosen.includes(f.id)) &&
    chosen.length > 0;
  function lookup(selected?: string[]) {
    void run(async () => {
      const next = await api<Preview>('expenses/reconcile', 'POST', { ...base, op: 'PREVIEW', factKeys: selected });
      setPreview(next);
      setChosen(next.selected.map((f) => f.id));
    });
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!ready || !preview) {
      lookup(chosen.length ? chosen : undefined);
      return;
    }
    const reason = new FormData(e.currentTarget).get('reason') || '';
    void run(async (requestId) => {
      await api('expenses/reconcile', 'POST', {
        ...base,
        op: 'CONFIRM',
        requestId,
        reason,
        token: preview.token,
        factKeys: chosen,
      });
      done(preview.remaining === '0.00' ? '暂估已核销，未重复计入费用' : '已部分核销，差额留在待核对');
    });
  }
  return (
    <form className="em-form em-editor" onSubmit={submit}>
      <div className="em-fields">
        <p>
          广告账户 {row.adAccountId}　{row.date}　待核对 {row.currency} {expenseMoney(row.estimate)}
        </p>
        <div className="em-grid">
          <label>
            从
            <Input
              type="date"
              value={from}
              required
              onChange={(e) => {
                setFrom(e.target.value);
                setPreview(undefined);
                setChosen([]);
              }}
            />
          </label>
          <label>
            到
            <Input
              type="date"
              value={to}
              required
              onChange={(e) => {
                setTo(e.target.value);
                setPreview(undefined);
                setChosen([]);
              }}
            />
          </label>
        </div>
        <Button onClick={() => lookup()} disabled={busy}>
          查找同账户、同币种的已核实消耗
        </Button>
        {preview && (
          <>
            {!preview.candidates.length && <p role="status">暂无可用消耗。请核对同步日期和已有核销。</p>}
            <div className="em-checks">
              {preview.candidates.map((f) => (
                <label key={f.id} className="em-check">
                  <input
                    type="checkbox"
                    checked={chosen.includes(f.id)}
                    onChange={(e) => setChosen(e.target.checked ? [...chosen, f.id] : chosen.filter((key) => key !== f.id))}
                  />
                  <span>
                    {f.date} · {f.adId}
                  </span>
                  <strong>
                    {f.currency} {expenseMoney(f.amount)}
                  </strong>
                </label>
              ))}
            </div>
            {ready && (
              <>
                <p className="em-note">
                  已选 {chosen.length} 笔，共 {row.currency} {expenseMoney(preview.total)}，核销后待核对{' '}
                  {expenseMoney(preview.remaining)}。平台原始消耗保持不变。
                </p>
                {preview.manual && (
                  <label>
                    请确认差额 {expenseMoney(preview.difference)}，并填写核销依据
                    <Input name="reason" required maxLength={255} />
                  </label>
                )}
              </>
            )}
          </>
        )}
      </div>
      <FormEnd close={close} busy={busy} error={error} label={ready ? '确认核销' : '预览核销结果'} />
    </form>
  );
}

type EditMode = 'ARCHIVE' | 'RESTORE' | 'UNMATCH' | 'REVERSE';
export function ChangeStatus({ row, op, done, close, today }: Props & { op: EditMode; today: string }) {
  const { run, busy, error } = useExpenseSave();
  return (
    <form
      className="em-form em-editor"
      onSubmit={(e) => {
        e.preventDefault();
        const values = Object.fromEntries(new FormData(e.currentTarget));
        void run(async (requestId) => {
          await api('expenses/' + row.id, 'PATCH', { requestId, version: row.version, op, ...values });
          done('已' + expenseActions[op]);
        });
      }}
    >
      <div className="em-fields">
        <p>
          {row.category}　{row.currency} {expenseMoney(row.amount)}
        </p>
        <p>
          {
            {
              ARCHIVE: '归档后不再参与费用汇总，原始记录和历史仍可查询。',
              RESTORE: '恢复后将按原有性质重新计入明细。',
              UNMATCH: '释放关联的消耗并恢复暂估，不会删除广告记录。',
              REVERSE: '以反向记录抵消这笔费用，原始金额仍会保留。',
            }[op]
          }
        </p>
        {op === 'REVERSE' && (
          <label>
            冲销日期
            <Input name="occurredOn" type="date" defaultValue={today < row.date ? row.date : today} min={row.date} />
          </label>
        )}
        <label>
          原因
          <Input required name="reason" maxLength={255} data-dialog-focus="" />
        </label>
      </div>
      <FormEnd close={close} busy={busy} error={error} label={'确认' + expenseActions[op]} />
    </form>
  );
}

function changeDescription(change: Detail['changes'][number]) {
  const before = (change.before || {}) as Record<string, string>;
  const after = (change.after as { row?: Record<string, string> } | null)?.row || {};
  const labels: Record<string, string> = {
    amount: '金额',
    currency: '币种',
    category: '分类',
    status: '状态',
    businessLine: '业务线',
    project: '项目',
    allocated: '分摊',
    channel: '分摊渠道',
    adAccountId: '账户',
    adId: '广告',
    customerId: '客户',
    orderId: '订单',
    note: '备注',
    occurredOn: '发生日',
    exchangeCurrency: '换算币种',
    exchangeRate: '汇率',
    exchangeOn: '汇率日期',
    exchangeSource: '汇率来源',
  };
  return Object.keys(labels)
    .filter((k) => before[k] !== after[k] && (before[k] || after[k]))
    .map((k) => labels[k] + ' ' + (before[k] || '—') + ' → ' + (after[k] || '—'))
    .join(' · ');
}
export function ExpenseDetail({ row, done, close, timezone }: Props & { timezone: string }) {
  const [detail, setDetail] = useState<Detail>(),
    [warning, setWarning] = useState('');
  const [attempt, setAttempt] = useState(0);
  const { run, busy, error } = useExpenseSave();
  useEffect(() => {
    let active = true;
    setWarning('');
    api<Detail>('expenses/' + row.id)
      .then((value) => {
        if (active) setDetail(value);
      })
      .catch((e) => {
        if (active) setWarning(failText(e));
      });
    return () => {
      active = false;
    };
  }, [row.id, attempt]);
  if (warning)
    return (
      <p role="alert">
        {warning} <Button onClick={() => setAttempt((n) => n + 1)}>重试</Button>
      </p>
    );
  if (!detail) return <p role="status">正在读取凭证和历史…</p>;
  const actor = (id: string) => detail.operators.find((a) => a.id === id)?.name || '历史用户';
  return (
    <div className="em-form">
      <p>
        {row.date}　{expenseLabel(expenseKinds, row.kind)}　{row.category}　
        <strong>
          {row.currency} {expenseMoney(row.amount)}
        </strong>
      </p>
      <p>
        记录人 {actor(detail.actorId)} · 版本 {detail.version}
      </p>
      {row.note && <p>{row.note}</p>}
      <p>
        {[row.project, row.businessLine, row.adAccountId && '账户 ' + row.adAccountId, row.adId && '广告 ' + row.adId]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <p>
        {row.customerId && <a href={'/customers/' + encodeURIComponent(row.customerId)}>客户档案</a>}　
        {row.orderId && <a href={'/orders/detail/' + encodeURIComponent(row.orderId)}>订单</a>}
      </p>
      {row.converted && (
        <p>
          发生日换算 {row.exchangeCurrency} {expenseMoney(row.converted)} · 汇率 {row.exchangeRate} · {row.exchangeOn} ·{' '}
          {row.exchangeSource}
        </p>
      )}
      {row.channel && (
        <p>
          获客分摊 · {row.channel}　{row.currency} {expenseMoney(row.allocated)}
        </p>
      )}
      {detail.linked.map((l) => (
        <p key={l.id}>
          {expenseLabel(expenseKinds, l.kind)}　{String(l.occurredOn).slice(0, 10)} · {String(l.amount)} · {actor(l.actorId)}
        </p>
      ))}
      {detail.matches.map((m) => (
        <p key={m.id}>
          {m.releasedAt ? '已撤销核销' : '核销'} · {String(m.metricDate).slice(0, 10)} · 广告 {m.adId} · {m.currency}{' '}
          {String(m.amount)}
        </p>
      ))}
      <h3>凭证</h3>
      {detail.receipts.length ? (
        detail.receipts.map((f) => (
          <a key={f.id} download href={`/api/expenses/${row.id}/receipts/${f.id}`}>
            {f.filename} · {Math.ceil(f.size / 1024)} KB
          </a>
        ))
      ) : (
        <p>暂无凭证</p>
      )}
      {row.status !== 'ARCHIVED' && (
        <form
          className="em-form"
          onSubmit={(e) => {
            e.preventDefault();
            const file = new FormData(e.currentTarget).get('file');
            if (!(file instanceof File)) return;
            void run(async (req) => {
              await attachReceipt(row.id, detail.version, file, req);
              done('已保存私有凭证');
            });
          }}
        >
          <label>
            补传凭证（4 MB 以内）
            <Input type="file" name="file" required accept="image/png,image/jpeg,application/pdf" />
          </label>
          <FormEnd busy={busy} error={error} close={close} label="上传凭证" />
        </form>
      )}
      <h3>操作记录</h3>
      {detail.changes.map((c) => (
        <div key={c.id} className="em-audit">
          <p>
            {dateTimeText(String(c.createdAt), timezone)} · {actor(c.actorId)} · {expenseLabel(expenseActions, c.operation)}
          </p>
          {c.reason && <p>{c.reason}</p>}
          {c.before && <small>{changeDescription(c)}</small>}
        </div>
      ))}
    </div>
  );
}
