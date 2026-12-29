import Link from 'next/link';
import { BOSShell } from '@/components/bos/BOSShell';
import { Header } from '@/components/ui/bos';
import { WaBusinessManager } from '@/components/wa-business-manager';
import { WhatsAppConnect } from '@/components/whatsapp-connect';
import { adminWorkspacePage } from '@/services/workspace-page';
import { gupshupIntegrationStatus } from '@/services/gupshup-integration-service';
import { maskAccount, waBusinesses, waProjection } from '@/services/wa-business-service';
import './numbers.css';

export const dynamic = 'force-dynamic';
const label = (value: string) =>
  (
    ({
      LIVE_INBOUND_VERIFIED: '已核验入站',
      LIVE_INBOUND_VERIFIED_WITH_ERROR: '已核验入站，最近回调异常',
      NOT_CONNECTED: '未连接',
      CONFIGURED_UNVERIFIED: '已配置，待核验入站',
      PENDING: '待处理',
      READ: '已读',
      DELIVERED: '已送达',
      FAILED: '失败',
      SENT: '已发出',
      ENQUEUED: '已排队',
      SUCCESS: '成功',
      UNKNOWN: '待核对',
    }) as Record<string, string>
  )[value] || value;

export default async function Page() {
  const { user, boot } = await adminWorkspacePage();
  const [state, businesses] = await Promise.all([gupshupIntegrationStatus({}, user), waBusinesses(user)]);
  const date = (d: Date | null) =>
    d
      ? new Intl.DateTimeFormat('zh-CN', { timeZone: boot.settings.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(
          d,
        )
      : '—';
  const checks = {
    应用: state.appName,
    业务号码: state.sourceNumber ? maskAccount(state.sourceNumber) : null,
    回调: state.webhookStatus,
    最近入站: date(state.lastIncoming),
    最近出站: date(state.lastOutgoing),
    出站状态: state.lastOutgoingStatus,
    最近回调: date(state.lastWebhook),
    错误: state.lastError ? '最近一次同步存在错误，请在链路检查中核对' : null,
    失败消息: state.failedMessages,
    待匹配: state.unmatchedMessages,
    营销同意未知: state.unknownConsentCustomers,
    模板同步: state.templateStatus,
  };
  return (
    <BOSShell boot={boot}>
      <div className="wa-setup">
        <Header title="WhatsApp 业务号" description="连接现有号码、设置业务身份并核对入站与发送能力。" />
        <WaBusinessManager initial={waProjection(businesses)} timezone={boot.settings.timezone} />
        <WhatsAppConnect isolated={process.env.CRM_BLOCK_EXTERNAL === '1'} />
        <section className="wa-business">
          <header>
            <strong>Gupshup 实时通道</strong>
            <span>{label(state.status)}</span>
          </header>
          <p>只有收到经校验的真实入站才能确认接收。导入历史记录不打开实时窗口，营销同意未知时不得召回。</p>
          <dl>
            {Object.entries(checks).map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value == null ? '—' : label(String(value))}</dd>
              </div>
            ))}
          </dl>
          <footer>
            <Link href="/messages?platform=WHATSAPP">查看会话</Link>
            <Link href="/admin/integration-debug">投递诊断与接入链路检查</Link>
            <Link href="/admin/integration-debug/templates" prefetch={false}>旧版模板变量核查</Link>
            <Link href="/communication/whatsapp-sync">历史同步</Link>
            <Link href="/settings/channels">渠道与账号</Link>
          </footer>
        </section>
      </div>
    </BOSShell>
  );
}
