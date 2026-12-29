import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { Button, Card, Badge, Table } from '@/components/ui/bos';
import { type Actor, requireUser } from '@/lib/auth';
import { deliveryReview, reconcileDelivery } from '@/services/wa-delivery-review';

async function apply(form:FormData){
  'use server';
  await reconcileDelivery(await requireUser(true),form.get('id'));
  revalidatePath('/admin/integration-debug');
}

export async function DeliveryReview({user,q,timezone}:{user:Actor;q?:string;timezone:string}){
  const {list,proof}=await deliveryReview(user,q);
  const stamp=(s:string|null)=>s?new Intl.DateTimeFormat('zh-CN',{timeZone:timezone,
    month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date(s)):'—';
  const first=list[0],d=first?.d;
  return <Card style={{marginBlock:16,overflowWrap:'anywhere'}}>
    <h2>WhatsApp 投递诊断</h2>
    {!q?<>
      <p>近 7 天的最近 100 条异常记录 · 超过 15 分钟未获得发送确认会提醒核查。系统不会自动重发。</p>
      <p>发送失败 {list.filter(r=>r.d.status==='FAILED').length}　回执超时 {list.filter(r=>r.d.overdue).length}　其他待核对 {list.filter(r=>!r.d.overdue&&r.d.status!=='FAILED').length}</p>
      {list.length>0?<Table caption="需要核对的消息" headings={['客户','提交时间','状态','失败原因','核对']}>
        {list.map(r=><tr key={r.id}><td>{r.customer}</td><td>{stamp(r.d.submittedAt)}</td><td><Badge tone="warning">{r.d.label}</Badge></td>
          <td>{[r.d.failureCode,r.d.failureReason].filter(Boolean).join(' · ')||'—'}</td>
          <td><Link href={'/admin/integration-debug?q='+encodeURIComponent(r.id)}>查看回执</Link></td></tr>)}
      </Table>:<p>没有待核对的异常消息。</p>}</>:<>
      <Link href="/admin/integration-debug">返回异常列表</Link>
      {!d?<p>请使用单条消息的 CRM 编号或平台编号查询投递详情。</p>:<>
        <h3>{first.customer} · {first.source==='gupshup'?'Gupshup':'WhatsApp Cloud'}　<Badge tone={['SENT','READ','DELIVERED'].includes(d.status)?'green':'warning'}>{d.label}</Badge></h3>
        {d.failureReason&&<p role="status">{d.failureCode&&'错误码 '+d.failureCode+' · '}{d.failureReason}</p>}
        {d.advice&&<p>{d.advice}</p>}
        <p>提交 {stamp(d.submittedAt)}　已发 {stamp(d.sentAt)}　送达 {stamp(d.deliveredAt)}　已读 {stamp(d.readAt)}　失败 {stamp(d.failedAt)}</p>
        <p>CRM 编号　<code>{first.id}</code></p>
        <p>平台编号　<code>{d.providerMessageId||'—'}</code></p>
        <p>WhatsApp 编号　<code>{d.waMessageId||'—'}</code></p>
        {proof?<><p>本地回执 {proof.receiptCount} 条 · 提交后 7 天内匹配的原始回调 {proof.rawCount} 条</p>
          {proof.conflict||proof.limited?<p>回执冲突或超出查询范围，暂不自动更新。</p>:proof.canApply?
          <form action={apply}><input type="hidden" name="id" value={first.id}/><Button type="submit" variant="primary">用已核验的本地回执更新记录</Button> 不会再次发送客户消息</form>
          :(!proof.receiptCount&&!proof.rawCount&&d.overdue)?<p>本地没有匹配的回执。请凭上方平台编号向 Gupshup 查询投递记录。</p>:null}
        </>:<p>当前渠道或消息缺少核对所需的平台编号或应用信息。</p>}
        <Link href={'/messages?customer='+encodeURIComponent(first.customerId)+(first.conversationId?'&conversation='+encodeURIComponent(first.conversationId):'')}>查看客户会话 ↗</Link>
      </>}
    </>}
  </Card>;
}
