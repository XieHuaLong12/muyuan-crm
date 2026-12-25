'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { kinds, sendKinds, type Policy } from '@/lib/crm-policy';
import type { intakeOptions, reconcileIntake } from '@/services/crm-intake-service';
import { Dialog } from './ui/dialog';

type Config = {
  policy: Policy;
  at: string;
  preview?: { reply: { working: number }; contact: { working: number } };
};
export function WorkSettings() {
  const [open, set] = useState(false),
    [config, load] = useState<Config>(),
    [error, fail] = useState(''),
    [status, tell] = useState(''),
    [busy, wait] = useState(false);
  const read = () => {
    fail('');
    api<Config>('crm/policy')
      .then(load)
      .catch((e) => fail(e.message));
  };
  return (
    <>
      <button
        onClick={() => {
          set(true);
          load(undefined);
          tell('');
          read();
        }}
      >
        工作规则
      </button>
      {open && (
        <Dialog open onClose={() => set(false)} title="联系与回复规则">
          {error && (
            <p role="alert">
              {error}
              <button onClick={read}>重读配置</button>
            </p>
          )}
          {!config ? (
            '正在读取…'
          ) : (
            <form
              className="v-form"
              onChange={() => tell('')}
              onSubmit={async (e) => {
                e.preventDefault();
                wait(true);
                fail('');
                try {
                  const f = new FormData(e.currentTarget);
                  const v = (s: string) => String(f.get(s) || '').trim();
                  const policy = structuredClone(config.policy);
                  for (const k of sendKinds)
                    policy.messages[k] = { contact: f.has(k + '-c'), reply: f.has(k + '-r') };
                  for (const k of ['contact', 'reply'] as const)
                    policy[k] = {
                      zone: v(k + 'zone'),
                      days: f.getAll(k + 'days').map(Number),
                      levels: v(k + 'levels')
                        .split(/[,，]/)
                        .map(Number),
                      periods: v(k + 'times')
                        .split(/[,，]/)
                        .map((s) => s.trim().split('-') as [string, string]),
                    };
                  const preview = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'preview';
                  if (!preview && !confirm('确认应用至新消息及后续计时？历史联系凭据保留，系统不会发送消息。'))
                    return;
                  const result = await api<Config>('crm/policy', 'POST', { at: config.at, policy, preview });
                  if (!preview) {
                    read();
                    tell('已生效，历史消息保持原判定');
                    window.dispatchEvent(new Event('bos:assistant-changed'));
                  } else
                    tell(
                      '过去 24 小时内 · 首联累计 ' +
                        result.preview?.contact.working +
                        ' 分钟，回复累计 ' +
                        result.preview?.reply.working +
                        ' 分钟',
                    );
                } catch (e) {
                  fail((e as Error).message);
                } finally {
                  wait(false);
                }
              }}
            >
              <p>仅决定成功凭据的用途，不启用自动发送。时间段可跨夜，按开始日计算。</p>
              <table>
                <thead>
                  <tr>
                    <th>发送类型</th>
                    <th>算已联系</th>
                    <th>算已回复</th>
                  </tr>
                </thead>
                <tbody>
                  {sendKinds.map((k) => (
                    <tr key={k}>
                      <td>{kinds[k]}</td>
                      <td>
                        <input
                          name={k + '-c'}
                          type="checkbox"
                          defaultChecked={config.policy.messages[k]?.contact}
                        />
                      </td>
                      <td>
                        <input name={k + '-r'} type="checkbox" defaultChecked={config.policy.messages[k]?.reply} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {(['contact', 'reply'] as const).map((k) => {
                const r = config.policy[k];
                return (
                  <fieldset key={k}>
                    <legend>{k === 'contact' ? '首联' : '回复'}预警</legend>
                    <label>
                      时区
                      <input required name={k + 'zone'} defaultValue={r.zone} />
                    </label>
                    <div className="v-line">
                      {[1, 2, 3, 4, 5, 6, 0].map((i) => (
                        <label key={i}>
                          <input type="checkbox" value={i} name={k + 'days'} defaultChecked={r.days.includes(i)} />
                          {'日一二三四五六'[i]}
                        </label>
                      ))}
                    </div>
                    <label>
                      工作时段，多段用逗号分隔
                      <input
                        required
                        name={k + 'times'}
                        defaultValue={r.periods.map((v) => v.join('-')).join(',')}
                      />
                    </label>
                    <label>
                      预警等级，按分钟递增
                      <input required name={k + 'levels'} defaultValue={r.levels.join(',')} />
                    </label>
                  </fieldset>
                );
              })}
              <p role="status">{status}</p>
              <button disabled={busy} value="preview">
                预览计时
              </button>
              <button disabled={busy} className="primary" value="apply">
                保存工作规则
              </button>
            </form>
          )}
        </Dialog>
      )}
    </>
  );
}
export function ReconcilePanel({ apply }: { apply: (f: File) => void }) {
  const [reviewNotice, notify] = useState('');
  const [options, set] = useState<Awaited<ReturnType<typeof intakeOptions>>>(),
    [data, show] = useState<Awaited<ReturnType<typeof reconcileIntake>>>(),
    [error, fail] = useState(''),
    [busy, wait] = useState(false);
  useEffect(() => {
    api<Awaited<ReturnType<typeof intakeOptions>>>('crm/intake')
      .then(set)
      .catch((e) => fail(e.message));
  }, []);
  return (
    <details>
      <summary>平台 ID 对账、按日期补录及异常记录</summary>
      <form
        className="v-form"
        onChange={() => show(undefined)}
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget),
            text = String(f.get('external') || '').trim();
          wait(true);
          fail('');
          show(undefined);
          try {
            show(
              await api('crm/intake', 'POST', {
                formId: f.get('formId'),
                from: f.get('from') || undefined,
                to: f.get('to') || undefined,
                manual: text ? text.split(/[\s,，]+/) : undefined,
                complete: f.has('complete'),
              }),
            );
          } catch (e) {
            fail((e as Error).message);
          } finally {
            wait(false);
          }
        }}
      >
        <select required name="formId" aria-label="表单">
          <option value="">选择主页与表单</option>
          {options?.forms.map((v) => (
            <option key={v.formId} value={v.formId}>
              {v.pageId} / {v.name} · {v.formId}
            </option>
          ))}
        </select>
        <label>
          开始日期，留空读取可用历史
          <input type="date" name="from" />
        </label>
        <label>
          结束日期
          <input name="to" type="date" />
        </label>
        <textarea name="external" placeholder="可粘贴同范围平台原始 ID（空格或逗号分隔）。留空将只读查询 Meta。" />
        <label>
          <input type="checkbox" name="complete" />
          已核实人工清单的范围及完整性
        </label>
        <button disabled={busy || !options?.forms.length}>{busy ? '正在核对…' : '只读核对并预览漏单'}</button>
        {options && !options.forms.length && <p>尚无同步表单，请先在广告接入页面检查配置。</p>}
        {error && <p role="alert">{error}</p>}
        {data && (
          <>
            <p>
              {data.origin} · {data.asOf}　记录 {data.platform}，已接收 {data.received}，重复 {data.duplicates}
              ，事件已处理 {data.processed}，待核 {data.pending}，失败 {data.failed.length}
            </p>
            {data.error ? (
              <p role="alert">无法完整核对 · {data.error}</p>
            ) : (
              <p>
                缺失 {data.missing?.length} 条　{data.missing?.join(' ')}
                <br />
                仅本地 {data.extra?.length} 条　{data.extra?.join(' ')}
              </p>
            )}
            {data.failed.map((v) => (
              <p key={v.leadgenId}>
                {v.leadgenId} · 尝试 {v.attempts} 次 · {v.error}
              </p>
            ))}
            {data.batches.map((v, i) => (
              <button type="button" key={i} onClick={() => apply(new File([v], 'Meta-补录-' + (i + 1) + '.csv'))}>
                载入第 {i + 1} 批，继续字段预检
              </button>
            ))}
          </>
        )}
      </form>
      <h4>待人工核对 · 最近 100 项</h4>
      <p>请先核实原记录并在档案中更正。处理结论只记入审计，不改客户资料或发送凭据。</p>
      {reviewNotice && <p role="status">{reviewNotice}</p>}
      {options?.review.map((v) => (
        <form
          className="v-form"
          key={v.id}
          onSubmit={async (e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            wait(true);
            try {
              await api('crm/intake', 'PATCH', {
                id: v.id,
                version: v.updatedAt,
                decision: data.get('decision'),
                note: data.get('note'),
              });
              set((current) => current && { ...current, review: current.review.filter((r) => r.id !== v.id) });
              notify('处理结论已保存');
            } catch (err) {
              notify((err as Error).message);
            } finally {
              wait(false);
            }
          }}
        >
          <p>
            {String(v.createdAt).slice(0, 10)}　{v.reason} · {JSON.stringify(v.payload)}
          </p>
          <select name="decision" aria-label="处理结论">
            <option value="RESOLVED">已核实并处理</option>
            <option value="DISMISSED">无需处理</option>
          </select>
          <input
            name="note"
            aria-label="处理说明"
            placeholder="核对依据或已更正的档案编号"
            required
            minLength={2}
            maxLength={400}
          />
          <button disabled={busy}>记录结论</button>
        </form>
      ))}
    </details>
  );
}
