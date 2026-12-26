import { ledgerReturn } from '@/lib/expense';
import Link from 'next/link';
import { adminWorkspacePage } from '@/services/workspace-page';
import { advertisingAccounts } from '@/services/meta-ad-history-service';
import { BOSShell } from '@/components/bos/BOSShell';
import { AdReconciliationPanel } from '@/components/bos/AdReconciliation';
import { AdHistoryPanel } from '@/components/bos/AdHistoryPanel';
import { AdFeedbackPanel } from '@/components/bos/AdFeedbackPanel';
import { AdAccounts } from '@/components/bos/AdAccounts';
import { Card, Header } from '@/components/ui/bos';
import { adDate, shiftAdDate } from '@/lib/ad-dates';
import { adAccountKey } from '@/lib/ad-account';

export const dynamic = 'force-dynamic';
const tabs = [['daily', '逐日对账'], ['history', '历史补拉'], ['feedback', '回传诊断']];

export default async function Page({ searchParams }: { searchParams: Promise<Record<string,string|undefined>> }) {
  const { user,boot } = await adminWorkspacePage();
  const q=await searchParams;
  const ledger=ledgerReturn(q);
  const active=tabs.find(([id])=>id===q.tab)?.[0]??'daily';
  const accounts=await advertisingAccounts(user);
  const account=q.accountId?accounts.find(a=>a.accountId===adAccountKey(q.accountId!)):accounts[0];
  const selected=account?.accountId||'';
  const max=account?.today?shiftAdDate(account.today,-1):'';
  const to=adDate.safeParse(q.to).success && q.to!<=max ? q.to! : max;
  const from=adDate.safeParse(q.from).success && q.from!<=to ? q.from! : to?shiftAdDate(to,active==='history'?-29:-6):'';
  return <BOSShell boot={boot}>
    <div className="identity-analytics">
      <Header title="广告归因对账" description="按账户当地日期核对平台记录、成交和回传。"
        actions={<>{ledger.href&&<Link className="bos-button" href={ledger.href}>返回记账</Link>}<Link className="bos-button" href={'/analytics/ads'+(selected?'?accountId='+encodeURIComponent(selected):'')}>返回广告效果</Link></>} />
      <nav className="bos-actions" aria-label="广告对账工具">
        {tabs.map(([id, label]) => <Link key={id} href={'/analytics/ads/reconcile?'+new URLSearchParams({...ledger.params,tab:id,accountId:selected,...(from&&to?{from,to}:{}),...(q.adId?{adId:q.adId}:{})})}
          className={'bos-button' + (active === id ? ' bos-button-primary' : '')}
          aria-current={active === id ? 'page' : undefined}>{label}</Link>)}
      </nav>
      {active==='feedback'?<AdFeedbackPanel timezone={boot.settings.timezone}/>:<>
        {!!accounts.length&&<AdAccounts ledger={ledger.params} accounts={accounts} active={selected} tab={active} zone={boot.settings.timezone}/>}
        {!account||!max?<Card><h2>{!account&&q.accountId?'该账户不在本工作区':'需要核验广告账户'}</h2>
          <p>先配置对应账户的独立读取权限并核实时区，历史数据仍保留。</p>
          <Link className="bos-button" href="/settings/integrations">查看接入设置</Link></Card>:
          active==='history'?<AdHistoryPanel key={selected+from+to} timezone={account.timezone} from={from} to={to} accountId={selected} maxDate={max} canSync={account.configured}/>:
          <AdReconciliationPanel ledger={ledger.params} key={selected+from+to} accountId={selected} from={from} to={to} adId={q.adId}/>}
      </>}
    </div>
  </BOSShell>;
}
