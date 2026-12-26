'use client';
export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="mu-status">
      <div>
        <h1>暂时无法打开木远 CRM</h1>
        <p>请检查网络或稍后重试。发送结果不明时，请先在收件箱核对。</p>
        <button onClick={reset}>重新加载</button>
      </div>
    </main>
  );
}
