'use client';
import { useState, type FormEvent } from 'react';
import { Button, Input } from '@/components/ui/bos';
import { api } from '@/lib/client';
import { expenseCategories, expenseCurrencies, expenseKinds, expenseLabel, expenseMoney } from '@/lib/expense';
import type { ExpenseReport } from '@/services/expense-service';
import {
  FormEnd,
  ReferencePicker,
  attachReceipt,
  useExpenseSave,
  type MoneyRow,
  type Plan,
  type SaveResult,
  type Save,
} from './shared';

type EditorProps = { data: ExpenseReport; row?: MoneyRow; refund?: boolean; done: Save; close: () => void };
export function EntryForm({ data, row, refund, done, close }: EditorProps) {
  const { run, error, busy } = useExpenseSave();
  const [category, setCategory] = useState(row?.category || '');
  const [kind, setKind] = useState(refund ? 'REFUND' : row?.kind || 'EXPENSE');
  const [account, setAccount] = useState(row?.adAccountId || data.query.adAccountId);
  const [saved, setSaved] = useState<SaveResult>();
  const [currency, setCurrency] = useState(row?.currency || data.query.currency || data.defaults.currency);
  const edit = row && !refund;
  const payment = kind === 'TOPUP',
    estimate = kind === 'ESTIMATE' || (category === '投流' && kind === 'EXPENSE');
  const categories = [...new Set([...expenseCategories, ...data.categories])];
  const defaultDate = edit ? row.date : data.defaults.today;
  function choose(type: string) {
    setKind(type);
    if (type === 'ESTIMATE' || type === 'TOPUP') setCategory('投流');
    if (type === 'EXPENSE' && category === '投流') setCategory('');
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = new FormData(e.currentTarget);
    const file = body.get('receipt');
    body.delete('receipt');
    const values = {
      ...Object.fromEntries(body),
      currency,
      kind,
      category,
      ...(refund && row
        ? {
            refundOf: row.id,
            adAccountId: row.adAccountId,
            adId: row.adId,
            customerId: row.customerId,
            orderId: row.orderId,
            project: row.project,
            businessLine: row.businessLine,
          }
        : {}),
    };
    void run(async (requestId) => {
      const result =
        saved ||
        (await (edit
          ? api<SaveResult>('expenses/' + row.id, 'PATCH', { op: 'UPDATE', requestId, version: row.version, values })
          : api<SaveResult>('expenses', 'POST', { requestId, ...values })));
      if (file instanceof File && file.size) {
        setSaved(result);
        await attachReceipt(result.id, result.version, file, requestId + ':receipt');
      }
      const otherMonth = String(body.get('occurredOn') || defaultDate).slice(0, 7);
      done(
        (edit ? '费用已更新' : refund ? '退款已登记' : '已记一笔') +
          (otherMonth !== data.query.month ? '，记录在 ' + otherMonth + ' 月账中' : ''),
      );
    });
  }
  return (
    <form onSubmit={submit} className="em-form em-editor">
      <div className="em-fields">
        {saved && <p className="em-warning">费用已入账，凭证尚未确认。可重新选择文件后补传，无需再记一笔。</p>}
        <fieldset disabled={busy || !!saved}>
          {!refund && (
            <div className="em-chips" role="group" aria-label="收支性质">
              {['EXPENSE', 'ESTIMATE', 'TOPUP', 'REFUND'].map((type) => (
                <Button key={type} aria-pressed={kind === type} onClick={() => choose(type)}>
                  {expenseLabel(expenseKinds, type)}
                </Button>
              ))}
            </div>
          )}
          {refund && row && (
            <p>
              原记录 · {row.date}　{row.category}　{row.currency} {expenseMoney(row.amount)}。按原费用比例扣回获客分摊。
            </p>
          )}
          <div className="em-amount">
            <label>
              金额
              <Input
                name="amount"
                type="text"
                inputMode="decimal"
                placeholder="0.00"
                autoComplete="off"
                data-dialog-focus=""
                required
                pattern="[0-9]{1,12}([.][0-9]{1,2})?"
                defaultValue={edit ? row.amount.replace(/^-/, '') : ''}
              />
            </label>
            <label>
              币种
              <Input
                required
                list="em-currencies"
                value={currency}
                readOnly={!!refund}
                maxLength={3}
                pattern="[A-Za-z]{3}"
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
              />
            </label>
            <datalist id="em-currencies">
              {expenseCurrencies.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
          {!refund && kind !== 'ESTIMATE' && !payment && (
            <>
              <label>
                分类
                <Input
                  required
                  list="em-categories"
                  maxLength={64}
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  placeholder="选择或填写分类"
                />
              </label>
              <datalist id="em-categories">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
              <div className="em-chips em-presets">
                {categories.slice(0, 10).map((c) => (
                  <Button key={c} variant="ghost" aria-pressed={category === c} onClick={() => setCategory(c)}>
                    {c}
                  </Button>
                ))}
              </div>
            </>
          )}
          <div className="em-grid">
            <label>
              发生日期
              <Input type="date" name="occurredOn" min="2000-01-01" defaultValue={defaultDate} required />
            </label>
            {!refund && (
              <label>
                广告账户
                <select name="adAccountId" value={account} onChange={(e) => setAccount(e.target.value)}>
                  <option value="">未关联</option>
                  {data.accounts.map((a) => (
                    <option key={a.externalId} value={a.externalId}>
                      {a.name} · {a.externalId}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {payment && <p className="em-note">充值只记资金流，平台已核实消耗另计。</p>}
          {estimate && <p className="em-note">手记投流先进入待核对。绑定账户后，可按日期、原币与广告核销。</p>}
          <label>
            备注
            <Input name="note" maxLength={2000} placeholder="选填" defaultValue={edit ? row.note : ''} />
          </label>
          {!refund && (
            <details
              open={
                !!edit &&
                (!!row.project ||
                  !!row.adId ||
                  !!row.customerId ||
                  !!row.orderId ||
                  !!row.exchangeRate ||
                  !!row.businessLine ||
                  !!row.channel)
              }
            >
              <summary>项目、客户、分摊与汇率</summary>
              <div className="em-grid">
                <label>
                  业务线
                  <Input
                    name="businessLine"
                    list="em-lines"
                    maxLength={80}
                    defaultValue={row?.businessLine || data.query.businessLine}
                  />
                </label>
                <label>
                  项目
                  <Input name="project" list="em-projects" maxLength={100} defaultValue={row?.project || data.query.project} />
                </label>
                <ReferencePicker
                  key={account}
                  name="adId"
                  label="广告"
                  initial={account === row?.adAccountId ? row.adId : data.query.adId}
                  accountId={account}
                />
                <ReferencePicker name="customerId" label="客户" initial={row?.customerId || data.query.customerId} />
                <ReferencePicker name="orderId" label="订单" initial={row?.orderId || data.query.orderId} />
              </div>
              {!estimate && !payment && (
                <div className="em-grid">
                  <label>
                    获客分摊金额
                    <Input
                      name="allocated"
                      inputMode="decimal"
                      placeholder="0.00"
                      defaultValue={edit ? row.allocated.replace(/^-/, '') : ''}
                    />
                  </label>
                  <label>
                    分摊渠道
                    <select name="channel" defaultValue={row?.channel || ''}>
                      <option value="">未分配</option>
                      <option value="META">Meta</option>
                      <option value="EXHIBITION">展会</option>
                      <option value="WEBSITE">官网</option>
                      <option value="OTHER">其他</option>
                    </select>
                  </label>
                </div>
              )}
              <div className="em-grid">
                <label>
                  目标币种
                  <Input name="exchangeCurrency" list="em-currencies" maxLength={3} defaultValue={row?.exchangeCurrency} />
                </label>
                <label>
                  每 1 {currency} 折合
                  <Input name="exchangeRate" inputMode="decimal" defaultValue={row?.exchangeRate} />
                </label>
                <label>
                  汇率来源
                  <Input name="exchangeSource" maxLength={120} defaultValue={row?.exchangeSource} />
                </label>
                <label>
                  汇率日期（同发生日）
                  <Input name="exchangeOn" type="date" defaultValue={row?.exchangeOn} />
                </label>
              </div>
              <small>仅记录当时已确认的汇率，月账仍按原币分列。</small>
            </details>
          )}
        </fieldset>
        <label>
          凭证（选填，4 MB 以内）
          <Input type="file" name="receipt" accept="image/jpeg,image/png,application/pdf" required={!!saved} />
        </label>
      </div>
      <FormEnd
        close={close}
        busy={busy}
        error={error}
        label={saved ? '补传凭证' : edit ? '保存修改' : refund ? '确认退款' : '保存记录'}
      />
    </form>
  );
}

export function PlanForm({ data, row, done, close }: { data: ExpenseReport; row?: Plan; done: Save; close: () => void }) {
  const { run, busy, error } = useExpenseSave();
  const [kind, setKind] = useState(row?.kind || 'BUDGET');
  const budget = kind === 'BUDGET';
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.currentTarget));
    void run(async (requestId) => {
      await api('expenses/plans', 'POST', {
        requestId,
        ...values,
        kind,
        id: row?.id,
        version: row?.version,
        enabled: values.enabled === 'on',
      });
      done('已保存提醒，不会自动入账或扣款');
    });
  }
  return (
    <form className="em-form em-editor" onSubmit={submit}>
      <div className="em-fields">
        {!row && (
          <div className="em-chips">
            {[
              ['BUDGET', '月度预算'],
              ['SUBSCRIPTION', '固定费用'],
            ].map(([key, label]) => (
              <Button key={key} aria-pressed={kind === key} onClick={() => setKind(key)}>
                {label}
              </Button>
            ))}
          </div>
        )}
        <label>
          名称
          <Input name="title" required maxLength={100} defaultValue={row?.title} data-dialog-focus="" />
        </label>
        <div className="em-grid">
          <label>
            {budget ? '预算' : '月费'}
            <Input name="amount" inputMode="decimal" required defaultValue={row?.amount} />
          </label>
          <label>
            币种
            <Input
              name="currency"
              maxLength={3}
              required
              defaultValue={row?.currency || data.query.currency || data.defaults.currency}
            />
          </label>
          <label>
            业务线
            <Input
              name="businessLine"
              list="em-lines"
              placeholder={budget ? '全部' : '未分类'}
              defaultValue={row?.businessLine}
            />
          </label>
          <label>
            分类
            <Input
              name="category"
              list="em-categories"
              placeholder={budget ? '全部' : '软件订阅'}
              defaultValue={row?.category}
            />
          </label>
          <datalist id="em-categories">
            {expenseCategories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          <label>
            {budget ? '预算所属月任一天' : '首次续费日期'}
            <Input name="startsOn" type="date" min="2000-01-01" defaultValue={row?.startsOn || data.defaults.from} required />
          </label>
          {budget ? (
            <label>
              达到多少 % 提醒
              <Input name="threshold" type="number" min={1} max={100} defaultValue={row?.threshold || 80} />
            </label>
          ) : (
            <label>
              提前多少天提醒
              <Input name="reminderDays" type="number" min={0} max={31} defaultValue={row?.reminderDays ?? 7} />
            </label>
          )}
        </div>
        <label className="em-check">
          <input type="checkbox" name="enabled" defaultChecked={row?.enabled ?? true} />
          启用站内提醒
        </label>
        <p>{budget ? '按指定月份、业务线、分类和原币核对费用。' : '每月同日提醒，短月取月底，需手动确认后才入账。'}</p>
      </div>
      <FormEnd close={close} busy={busy} error={error} label="保存提醒" />
    </form>
  );
}

export function ConfirmPlan({ data, row, done, close }: { data: ExpenseReport; row: Plan; done: Save; close: () => void }) {
  const { run, busy, error } = useExpenseSave();
  return (
    <form
      className="em-form em-editor"
      onSubmit={(e) => {
        e.preventDefault();
        const occurredOn = new FormData(e.currentTarget).get('occurredOn');
        void run(async (requestId) => {
          await api('expenses/plans/confirm', 'POST', {
            planId: row.id,
            version: row.version,
            requestId,
            month: data.query.month,
            occurredOn,
          });
          done('已登记本月固定费用');
        });
      }}
    >
      <div className="em-fields">
        <p>
          {row.title}　{row.currency} {expenseMoney(row.amount)}
        </p>
        <p>仅在实际发生后登记，不会从账户扣款。</p>
        <label>
          发生日期
          <Input
            name="occurredOn"
            type="date"
            required
            min={data.defaults.from}
            max={data.defaults.to}
            defaultValue={row.due}
          />
        </label>
      </div>
      <FormEnd close={close} busy={busy} error={error} label="确认已支付" />
    </form>
  );
}
