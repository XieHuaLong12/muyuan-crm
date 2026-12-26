import Link from 'next/link';
export default function NotFound() {
  return (
    <main className="mu-status">
      <div>
        <h1>木远 CRM</h1>
        <p>页面不存在、已停用或当前账号无权查看。</p>
        <Link href="/workbench">返回今日</Link>
      </div>
    </main>
  );
}
