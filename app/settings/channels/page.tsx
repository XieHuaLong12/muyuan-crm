import { BOSShell } from '@/components/bos/BOSShell';
import { adminWorkspacePage } from '@/services/workspace-page';
import { socialAdmin } from '@/services/social-accounts-service';
import { ChannelAccounts } from './ChannelAccounts';
import './channels.css';

export const dynamic = 'force-dynamic';
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ assetId?: string; tab?: string; authorization?: string }>;
}) {
  const { user, boot } = await adminWorkspacePage();
  const [data, query] = await Promise.all([socialAdmin(user), searchParams]);
  return (
    <BOSShell boot={boot}>
      <ChannelAccounts
        initial={data}
        zone={boot.settings.timezone}
        accountId={query.assetId}
        section={query.tab}
        authorizationFailed={query.authorization === 'failed'}
      />
    </BOSShell>
  );
}
