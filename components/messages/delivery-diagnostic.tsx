'use client';
import { useState } from 'react';
import { Check, CheckCheck, ChevronRight, CircleAlert, Clock3, Copy } from 'lucide-react';
import { Badge, Button } from '@/components/ui/bos';
import { Dialog } from '@/components/ui/dialog';
import type { DeliveryDiagnostic } from '@/lib/wa-delivery';
import { deliveryFailure, deliveryIds, deliveryTimeline } from './delivery-view';
import styles from './delivery-diagnostic.module.css';

function MessageId({ title, value }: { title: string; value: string }) {
  const [notice, setNotice] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setNotice('已复制');
    } catch {
      setNotice('请选中编号复制');
    }
  }
  return (
    <div className={styles.identifier}>
      <dt>{title}</dt>
      <dd>
        <code dir="ltr">{value}</code>
        <Button variant="ghost" aria-label={'复制' + title} onClick={copy}>
          <Copy size={14} aria-hidden />
          <span role="status">{notice || '复制'}</span>
        </Button>
      </dd>
    </div>
  );
}

function ReceiptDetails({ data, id, zone }: { data: DeliveryDiagnostic; id: string; zone: string }) {
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    timeZone: zone, dateStyle: 'medium', timeStyle: 'medium', hour12: false,
  });
  const failure = deliveryFailure(data);
  const confirmed = ['SENT', 'DELIVERED', 'READ'].includes(data.status);
  const last = data.lastReceiptAt && Date.parse(data.lastReceiptAt);
  return (
    <div className={styles.details}>
      <div className={styles.heading}>
        <Badge tone={confirmed ? 'green' : failure || data.overdue ? 'warning' : 'neutral'}>{data.label}</Badge>
        <small>{zone === 'Asia/Shanghai' ? '北京时间' : zone}</small>
      </div>
      {failure && <p className="mi-issue">{failure}</p>}
      {data.advice && <p>{data.advice}</p>}
      <ol aria-label="投递时间线">
        {deliveryTimeline(data).map(({ label, time }) => (
          <li key={label}>
            <span>{label}</span>
            <time dateTime={time}>{formatter.format(Date.parse(time))}</time>
          </li>
        ))}
      </ol>
      <p className={styles.received}>
        {typeof last === 'number' && Number.isFinite(last)
          ? '最近回执时间　' + formatter.format(last)
          : '暂无回执时间记录'}
      </p>
      <dl>
        {deliveryIds(data, id).map((item) => <MessageId key={item.title + item.value} {...item} />)}
      </dl>
    </div>
  );
}

export function DeliveryStatus({ data, id, zone }: { data: DeliveryDiagnostic; id: string; zone: string }) {
  const [open, setOpen] = useState(false);
  const failed = data.status === 'FAILED';
  const Icon = failed || data.overdue || data.status === 'UNKNOWN' ? CircleAlert
    : data.status === 'SENT' ? Check
    : data.status === 'DELIVERED' || data.status === 'READ' ? CheckCheck : Clock3;
  return (
    <>
      <Button
        variant="ghost"
        aria-haspopup="dialog"
        className={styles.trigger}
        onClick={() => setOpen(true)}
      >
        <span className={failed ? 'mi-issue' : data.overdue ? 'mi-alert' : data.status === 'READ' ? 'bos-chat-tick is-read' : ''}>
          <Icon size={15} aria-hidden />
          {data.label}
        </span>
        <span className={styles.link}>投递诊断 <ChevronRight size={13} aria-hidden /></span>
      </Button>
      {open && (
        <Dialog open onClose={() => setOpen(false)} title="WhatsApp 投递诊断" className="mi-dialog">
          <ReceiptDetails data={data} id={id} zone={zone} />
        </Dialog>
      )}
    </>
  );
}

export function DeliveryNotice({ data }: { data: DeliveryDiagnostic }) {
  const reason = deliveryFailure(data);
  if (!reason && !data.overdue) return null;
  return (
    <p role="status" className={styles.notice + (reason ? ' mi-issue' : ' mi-alert')}>
      {reason || data.advice || '回执超时，发送结果尚未确认，请勿重复发送。'}
    </p>
  );
}
