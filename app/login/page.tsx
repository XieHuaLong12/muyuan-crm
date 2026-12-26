'use client';
import { workspaceReturn } from '@/lib/workspace-return';
import { workspaceHome } from '@/lib/role-workspace';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { ArrowRight } from 'lucide-react';
import { BrandMark } from '@/components/ui/brand';

export default function Login() {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  return (
    <main className="mu-login">
      <form
        method="post"
        action="/api/auth/login"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ready || busy) return;
          setBusy(true);
          setError('');
          try {
            const user = await api<{ role: string }>('auth/login', 'POST', Object.fromEntries(new FormData(e.currentTarget)));
            try {
              if (typeof BroadcastChannel === 'function') {
                const channel = new BroadcastChannel('muyuan-auth');
                channel.postMessage('login');
                channel.close();
              }
            } catch { /* Storage restrictions must not cancel a successful login. */ }
            const next = new URL(location.href).searchParams.get('next') || '';
            const destination = workspaceReturn(next) || workspaceHome(user.role);
            window.location.replace(destination);
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <h1>
          <BrandMark />
          木远 CRM
        </h1>
        <p>登录后查看今日询盘、待回复消息和跟进计划。</p>
        <label>
          邮箱
          <input name="email" type="email" required autoComplete="username" />
        </label>
        <label>
          密码
          <input name="password" type="password" required autoComplete="current-password" />
        </label>
        {error && <p role="alert">{error}</p>}
        <noscript>浏览器需要启用 JavaScript 才能安全登录。</noscript>
        <button type="submit" disabled={!ready || busy}>
          {busy ? '正在登录…' : '进入工作台'}
          <ArrowRight size={17} />
        </button>
      </form>
    </main>
  );
}
