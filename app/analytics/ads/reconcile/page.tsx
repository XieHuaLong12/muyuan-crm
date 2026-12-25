import Link from 'next/link';
import { adminWorkspacePage } from '@/services/workspace-page';
import { adHistoryAccount } from '@/services/meta-ad-history-service';
import { BOSShell } from '@/components/bos/BOSShell';
import { AdReconciliationPanel } from '@/components/bos/AdReconciliation';
import { AdHistoryPanel } from '@/components/bos/AdHistoryPanel';
import { AdFeedbackPanel } from '@/components/bos/AdFeedbackPanel';
import { Card, Header } from '@/components/ui/bos';
import { HttpError } from '@/lib/auth';
import { shiftAdDate } from '@/lib/ad-dates';

export const dynamic = 'force-dynamic';
const tabs = [['daily', '逐日对账'], ['history', '历史补拉'], ['feedback', '回传诊断']];

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { boot } = await adminWorkspacePage();
  const { tab } = await searchParams;
  const active = tabs.find(([id]) => id === tab)?.[0] ?? 'daily';
  const account = await adHistoryAccount().catch(error => {
    if (error instanceof HttpError) return { error: error.message };
    throw error;
  });

  return <BOSShell boot={boot}>
    <div className="identity-analytics">
      <Header title="广告归因对账" description="按广告核对平台记录、CRM 成交和转化回传。"
        actions={<Link className="bos-button" href="/analytics/ads">返回广告效果</Link>} />
      <nav className="bos-actions" aria-label="广告对账工具">
        {tabs.map(([id, label]) => <Link key={id} href={'/analytics/ads/reconcile?tab=' + id}
          className={'bos-button' + (active === id ? ' bos-button-primary' : '')}
          aria-current={active === id ? 'page' : undefined}>{label}</Link>)}
      </nav>
      {active === 'feedback' ? <AdFeedbackPanel timezone={boot.settings.timezone}/> :
        'error' in account ? <Card><h2>需要同步广告账户</h2><p>{account.error}</p>
          <Link className="bos-button" href="/settings">前往设置</Link></Card> :
        active === 'history' ? <AdHistoryPanel timezone={account.timezone} to={shiftAdDate(account.today, -1)}
          from={shiftAdDate(account.today, -30)}/> :
        <AdReconciliationPanel from={shiftAdDate(account.today, -7)} to={shiftAdDate(account.today, -1)}/>}
    </div>
  </BOSShell>;
}
