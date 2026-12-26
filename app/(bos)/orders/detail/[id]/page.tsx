import { notFound } from 'next/navigation';
import { BOSShell } from '@/components/bos/BOSShell';
import { OrderDetail } from '@/components/bos/OrderDetail';
import { SalesReturn } from '@/components/sales-history';
import { HttpError } from '@/lib/auth';
import { workspacePage } from '@/services/workspace-page';
import { orderDetail } from '@/services/order-service';
export const dynamic = 'force-dynamic';
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { user, boot } = await workspacePage();
  const { id } = await params;
  const admin = user.role === 'ADMIN';
  const data = await orderDetail(user, id).catch((e) => {
    if (e instanceof HttpError && e.status === 404) notFound();
    throw e;
  });
  return (
    <BOSShell boot={boot}>
      <div className="sales-page sales-order">
        <SalesReturn actor={user.id} admin={admin} customerId={data.customer.id} orderId={id} />
        <OrderDetail timezone={boot.settings.timezone} admin={admin} data={data} />
      </div>
    </BOSShell>
  );
}
