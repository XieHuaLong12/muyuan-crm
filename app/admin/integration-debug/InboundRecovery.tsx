'use client';

import { useActionState } from 'react';
import Link from 'next/link';
import { Badge, Button, Card } from '@/components/ui/bos';
import type { inboundPreview } from '@/services/wa-inbound-history';

type Result = { restored: number; skipped: number } | { error: string };

export function InboundRecovery({ preview, recoverAction }: {
  preview: Pick<Awaited<ReturnType<typeof inboundPreview>>, 'total' | 'temporary' | 'unsupported' | 'restored' | 'available' | 'proof'>;
  recoverAction: (previous: Result | null, form: FormData) => Promise<Result>;
}) {
  const [result, action, pending] = useActionState(recoverAction, null);
  const { total, temporary, unsupported, restored, available, proof } = preview;
  return (
    <Card style={{ marginBlock: 16 }}>
      <h2>WhatsApp 入站消息核对</h2>
      <p role="status">
        {pending ? '正在备份并恢复本批消息…' : result && (
          'error' in result ? result.error : `本次已恢复 ${result.restored} 条，跳过 ${result.skipped} 条。`
        )}
      </p>
      <p>当前占位消息 <Badge tone={total ? 'warning' : 'green'}>{total} 条</Badge>　该渠道累计已恢复 {restored} 条</p>
      {total > 0 && <p>正文暂不可用（131060）{temporary} 条　其他占位消息 {unsupported} 条</p>}
      {available > 0 ? (
        <form action={action}>
          <input type="hidden" name="proof" value={proof}/>
          <p>本批已核实 {available} 条。系统会先备份原记录，再用同一条消息的回调内容补全正文。</p>
          <Button type="submit" variant="primary" disabled={pending}>
            备份并恢复 {available} 条，不发送客户消息
          </Button>
        </form>
      ) : <p>{total ? '当前没有可核实的完整正文，已保留占位消息。' : '当前没有待恢复的占位消息。'}</p>}
      <p><Link href="/admin/integration-debug">返回接入链路检查</Link></p>
    </Card>
  );
}
