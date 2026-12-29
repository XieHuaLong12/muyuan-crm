import Link from 'next/link';
import { BOSShell } from '@/components/bos/BOSShell';
import { Header, Card, Table, Badge } from '@/components/ui/bos';
import { adminWorkspacePage } from '@/services/workspace-page';
import { templateReview } from '@/services/wa-template-review';
import { reviewStart } from '@/lib/wa-template-review';

export const dynamic = 'force-dynamic';
const beijing = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'medium', hour12: false,
});

export default async function Page() {
  const { user, boot } = await adminWorkspacePage();
  const r = await templateReview(user);
  return <BOSShell boot={boot}>
    <Header title="旧版模板变量核查" description="仅管理员可见 · 01 和 02 英文床垫模板 · 北京时间" />
    <Card>
      <h2>需核对正文的历史记录 · {r.customers} 位客户，{r.rows.length} 条消息</h2>
      <p>按客户去重　已送达或已读 {r.reached}　送达待确认 {r.unverified}　全部失败 {r.failedOnly}</p>
      <p>从 {beijing.format(reviewStart)} 起筛查可能受影响的旧版发送，已排除新版按编号提交的记录。仅统计当前可见的 CRM 记录。</p>
      <p>旧版只保存预览。回执能证明消息是否送达，实际话术需到 WhatsApp 核对渠道、国家、产品和首单数量。请勿重复发送。</p>
      {r.rows.length > 0 && <Table caption="模板与 CRM 投递记录" headings={['提交时间','客户','模板','CRM 回执','诊断']}>
        {r.rows.map(row => <tr key={row.id}>
          <td>{beijing.format(row.at)}</td><td>{row.customer || '未命名客户'}</td><td>{row.template}</td>
          <td><Badge tone={['READ','DELIVERED'].includes(row.status) ? 'green' : 'warning'}>
            {row.label}{row.code && ' · ' + row.code}
          </Badge></td>
          <td><Link prefetch={false} href={'/admin/integration-debug?q=' + encodeURIComponent(row.id)}>查看回执</Link></td>
        </tr>)}
      </Table>}
      <p><Link href="/settings/integrations/whatsapp">返回 WhatsApp 业务号</Link></p>
    </Card>
  </BOSShell>;
}
