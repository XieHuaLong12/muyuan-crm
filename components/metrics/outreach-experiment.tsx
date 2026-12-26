'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Button, Card, Table } from '@/components/ui/bos';
import { Dialog } from '@/components/ui/dialog';
import { dateTimeText } from '@/lib/client';
import { buyerGroups } from '@/lib/analytics-buyer';
import { CHANNELS, MATCH_TYPES } from '@/lib/outreach';
import type { Experiment, ExposureDetail } from '@/services/outreach-experiment-service';
import { percent } from './common';

const measures = {
  effectiveWholesale: ['有效批发', (p: ExposureDetail) => p.buyer === 'WHOLESALE' && p.qualified],
  qualified: ['有效询盘', (p: ExposureDetail) => p.qualified],
  wholesale: ['批发', (p: ExposureDetail) => p.buyer === 'WHOLESALE'],
  personal: ['个人', (p: ExposureDetail) => p.buyer === 'PERSONAL'],
  retail: ['零售', (p: ExposureDetail) => p.buyer === 'RETAIL'],
  unknownBuyer: ['身份未核实', (p: ExposureDetail) => p.buyer === 'UNKNOWN'],
  replied: ['24 h 回复', (p: ExposureDetail) => p.reply24],
  quoted: ['正式报价', (p: ExposureDetail) => p.quoted],
  ordered: ['已下单', (p: ExposureDetail) => p.ordered],
} as const;
const keys = Object.keys(measures) as (keyof typeof measures)[];
type Popup = { title: string; people?: ExposureDetail[]; failed?: boolean };
export function OutreachExperiment({ data, tz, change }: { data: Experiment; tz: string; change: (days: string) => void }) {
  const [popup, show] = useState<Popup>();
  const [limit, setLimit] = useState(40);
  const close = () => {
    show(undefined);
    setLimit(40);
  };
  const count = (label: string, people: ExposureDetail[], text?: string) => (
    <button type="button" className="mr-button" disabled={!people.length} onClick={() => show({ title: label, people })}>
      {text ?? people.length}
    </button>
  );
  const total = data.total;
  return (
    <section className="mr-page mr-experiment">
      <Card>
        <div className="mr-heading">
          <h2>新客首联实验</h2>
          <div className="mr-flex">
            <label>
              观察窗　
              <select className="bos-input" value={data.days} onChange={(e) => change(e.target.value)}>
                {[7, 30, 60].map((d) => (
                  <option key={d} value={d}>
                    {d} 天
                  </option>
                ))}
              </select>
            </label>
            <Link href="/outreach/review">人工复核 ↗</Link>
          </div>
        </div>
        <div className="mr-flex">
          {count('首联客户', data.people, '首联 ' + total.people + ' 人')}
          {count(
            '成熟样本',
            data.people.filter((p) => p.state === 'MATURE'),
            '成熟 ' + total.mature + ' 人',
          )}
          {count(
            '观察中',
            data.people.filter((p) => p.state === 'PENDING'),
            '观察中 ' + total.pending + ' 人',
          )}
          {count(
            '不可判定',
            data.people.filter((p) => p.state === 'UNKNOWN'),
            '不可判定 ' + total.unknown + ' 人',
          )}
          {count(
            '识别改写',
            data.people.filter((p) => ['LIGHT', 'HEAVY'].includes(p.match)),
            '改写 ' + total.changed + ' 人',
          )}
          {count(
            '人工复核',
            data.people.filter((p) => p.reviewed),
            '已人工复核 ' + total.reviewed + ' 人',
          )}
          <button
            className="mr-button"
            disabled={!data.attempts.length}
            onClick={() => show({ title: '首联前失败记录', failed: true })}
          >
            首联前失败 {data.attempts.length} 次
          </button>
        </div>
        {data.rows.length > 0 ? (
          <Table
            caption="首联版本同期对比"
            headings={['分配版本', '成熟 / 首联', '观察中', '不可判定', ...keys.map((k) => measures[k][0])]}
          >
            {data.rows.map((row) => {
              const people = data.people.filter((p) => p.versionId === row.id),
                mature = people.filter((p) => p.state === 'MATURE');
              return (
                <tr key={row.id}>
                  <td>
                    {count(row.version, people, row.version)}
                    <small>{row.mature < data.minimum ? '样本不足' : '达到样本门槛'}</small>
                  </td>
                  <td>{count(row.version + ' · 成熟客户', mature, row.mature + ' / ' + row.people)}</td>
                  <td>
                    {count(
                      row.version + ' · 观察中',
                      people.filter((p) => p.state === 'PENDING'),
                    )}
                  </td>
                  <td>
                    {count(
                      row.version + ' · 不可判定',
                      people.filter((p) => p.state === 'UNKNOWN'),
                    )}
                  </td>
                  {keys.map((k) => (
                    <td key={k}>
                      {count(
                        row.version + ' · ' + measures[k][0],
                        mature.filter(measures[k][1]),
                        row[k].denominator ? percent(row[k].rate) : '—',
                      )}
                      <small>
                        {row[k].numerator} / {row[k].denominator}
                      </small>
                    </td>
                  ))}
                </tr>
              );
            })}
          </Table>
        ) : (
          <p>所选范围还没有可见的新客首联。分配后产生真实触达时才记录曝光。</p>
        )}
        {data.rows.length > 0 && (
          <p className="mr-caution">
            {data.reasons.length ? data.reasons.join('。') + '。' : '已达到基本样本门槛，仍需人工核对客源差异。'}
            不自动选出胜者或调整投放。
          </p>
        )}
        <details>
          <summary>比较口径与限制</summary>
          <p>
            按首次破冰时间选新客。每位客户只进最初的固定版本。分母为发出后已满 {data.days}{' '}
            天、有可比记录的客户。未成熟、分组不明、历史快照缺失、严重改写及身份冲突单列。
          </p>
          <p>
            优先看有效批发与有效询盘占比，使用当前有效规则和人工核实的采购方式。报价和非取消订单仅计触达后 {data.days}{' '}
            天内的实际结果。24 小时内同一会话的真人回复是早期信号。未能核实的买家身份不计批发。
          </p>
          <p>
            观察中和不可判定不进入分母。首联前失败限记录分配后、首次成功前的失败发送，不推断实际文案。老数据只有当前客户属性时不参与实验。
          </p>
        </details>
      </Card>
      {popup && (
        <Dialog
          open
          title={popup.title + ' · ' + (popup.people?.length ?? data.attempts.length)}
          onClose={close}
          className="v-drill"
        >
          <div className="mr-page mr-exp-detail">
            {popup.people?.slice(0, limit).map((p) => (
              <div key={p.customerId}>
                <div className="mr-heading">
                  <Link href={'/customers/' + encodeURIComponent(p.customerId)}>{p.name} ↗</Link>
                  <b>{p.basis}</b>
                </div>
                <p>
                  {dateTimeText(p.at, tz)} · {CHANNELS[p.channel as keyof typeof CHANNELS] || p.channel} ·{' '}
                  {p.language || '未知语言'} · {p.grade || '未评级'}
                </p>
                <p>
                  分配 {p.version}
                  {p.assignedAt && '（' + dateTimeText(p.assignedAt, tz) + '）'} · 首次识别 {p.initial} · 当前 {p.observed} ·{' '}
                  {MATCH_TYPES[p.match as keyof typeof MATCH_TYPES] || '待判定'}
                  {p.reviewed && ' · 人工已复核'}
                </p>
                <p>
                  {p.basis.startsWith('历史') && '参考资料 · '}
                  {p.country || '国家待核实'} · {p.product || '产品待核实'} · {p.ad ? '广告 ' + p.ad : '无可见广告依据'}
                </p>
                <p>
                  {buyerGroups[p.buyer]} · {p.qualified ? '有效' : '未认定有效'}
                  {p.state === 'MATURE' &&
                    ' · ' +
                      [p.reply24 ? '24 h 内回复' : '24 h 内未见回复', p.quoted ? '已发正式报价' : '', p.ordered ? '已下单' : '']
                        .filter(Boolean)
                        .join(' · ')}
                </p>
                <div className="mr-flex">
                  <Link href={'/messages?customer=' + encodeURIComponent(p.customerId)}>打开会话 ↗</Link>
                  <Link
                    href={
                      '/outreach/review?tab=' +
                      (p.basis.includes('回复') ? 'replies' : 'touches') +
                      '&customerId=' +
                      encodeURIComponent(p.customerId)
                    }
                  >
                    待复核记录 ↗
                  </Link>
                </div>
              </div>
            ))}
            {popup.failed &&
              data.attempts.slice(0, limit).map((f) => (
                <div key={f.id}>
                  <Link href={'/messages?customer=' + encodeURIComponent(f.customerId)}>{f.name} ↗</Link>
                  <p>
                    {dateTimeText(f.at, tz)} · {f.template ? '模板' : '普通消息'}失败 · 分配 {f.assigned} · 未计曝光
                  </p>
                </div>
              ))}
            {(popup.people?.length ?? data.attempts.length) > limit && (
              <Button onClick={() => setLimit(limit + 40)}>继续查看</Button>
            )}
          </div>
        </Dialog>
      )}
    </section>
  );
}
