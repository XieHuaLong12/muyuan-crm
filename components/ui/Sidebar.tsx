'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  CalendarCheck,
  FolderOpen,
  Inbox,
  Users,
  Megaphone,
  ChartNoAxesCombined,
  Wallet,
  Settings,
  PanelsTopLeft,
  PanelLeftClose,
  PanelLeftOpen,
  LogOut,
  KeyRound,
} from 'lucide-react';
import { PasswordDialog } from '@/components/password-dialog';
import { api } from '@/lib/client';
import { workspaceHome, workspaceNavigation, activeWorkspaceLink, type NavIcon, type NavSection } from '@/lib/role-workspace';
import { forgetPushSubscription } from '@/components/push-notifications';
import { BrandMark } from './brand';

export const navIcons: Record<NavIcon, typeof Users> = {
  today: CalendarCheck,
  messages: Inbox,
  customers: Users,
  library: FolderOpen,
  growth: Megaphone,
  analytics: ChartNoAxesCombined,
  expenses: Wallet,
  settings: Settings,
  tools: PanelsTopLeft,
};
export type NavBadges = Partial<Record<NonNullable<NavSection['badge']>, { count: number; urgent: boolean }>>;
const STORAGE_KEY = 'bos-sidebar-collapsed';
export async function signOut() {
  window.dispatchEvent(new Event('crm:signing-out'));
  await forgetPushSubscription().catch(() => {});
  await api('auth/logout', 'POST');
  window.dispatchEvent(new Event('crm:signed-out'));
  try {
    const k = sessionStorage.getItem('bos-assistant-actor');
    if (k) sessionStorage.removeItem(k);
    for (const key of Object.keys(sessionStorage)) if (/^(crm[:\-]|bos-assistant)/.test(key)) sessionStorage.removeItem(key);
  } catch {
    /* Storage unavailable. */
  }
  try {
    if (typeof BroadcastChannel === 'function') {
      const channel = new BroadcastChannel('muyuan-auth');
      channel.postMessage('logout');
      channel.close();
    }
  } catch {
    /* Broadcast unavailable. */
  }
  window.location.replace('/login');
}

export function Sidebar({ name, role, badges = {} }: { name: string; role: string; badges?: NavBadges }) {
  const path = usePathname();
  const [collapsed, setCollapsed] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(STORAGE_KEY) === '1');
    } catch {}
  }, []);
  function toggle() {
    try {
      window.localStorage.setItem(STORAGE_KEY, collapsed ? '0' : '1');
    } catch {}
    setCollapsed(!collapsed);
  }
  const [passwordOpen, setPasswordOpen] = useState(false);
  const active = activeWorkspaceLink(path, role),
    isAdmin = role === 'ADMIN';
  return (
    <aside className={'bos-sidebar bos-v2-sidebar' + (collapsed ? ' is-collapsed' : '')}>
      <div className="bos-sidebar-head">
        <Link href={workspaceHome(role)} className="bos-brand" aria-label="木远 CRM">
          <BrandMark />
          <span>木远 CRM</span>
        </Link>
        <button
          type="button"
          className="bos-sidebar-toggle"
          onClick={toggle}
          aria-expanded={!collapsed}
          aria-label={collapsed ? '展开侧边栏' : '折叠侧边栏'}
        >
          {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
        </button>
      </div>
      <div className="bos-nav-group">
        <nav id="bos-primary-nav" aria-label="销售工作区">
          {workspaceNavigation(role).map(({ href, label, icon, badge }) => {
            const Icon = navIcons[icon],
              live = badge ? badges[badge] : undefined;
            return (
              <Link
                href={href}
                key={href}
                prefetch={false}
                aria-current={active === href ? 'page' : undefined}
                aria-label={label}
                title={badge === 'messages' && live?.count ? `${label} · 全部可见账号未读 ${live.count}` : label}
                aria-description={badge === 'messages' && live?.count ? `全部可见账号未读 ${live.count}` : undefined}
              >
                <Icon size={18} strokeWidth={1.7} />
                <span>{label}</span>
                {!!live?.count && (
                  <b className={'bos-nav-badge' + (live.urgent ? ' is-urgent' : '')}>{live.count > 99 ? '99+' : live.count}</b>
                )}
              </Link>
            );
          })}
        </nav>
      </div>
      <div className="bos-sidebar-bottom">
        <Link
          href={isAdmin ? '/settings' : '/messages/replies'}
          className="mu-settings"
          aria-label={isAdmin ? '设置' : '常用回复'}
          aria-current={active === '/settings' ? 'page' : undefined}
          title={isAdmin ? '设置' : '常用回复'}
        >
          <Settings size={18} strokeWidth={1.7} />
          <span>{isAdmin ? '设置' : '常用回复'}</span>
        </Link>
        <div className="bos-account">
          <span className="bos-avatar">{name.slice(0, 1)}</span>
          <div>
            <strong>{name}</strong>
            <small>{isAdmin ? '管理员' : '销售顾问'}</small>
          </div>
          <button
            type="button"
            className="bos-icon-button"
            onClick={() => setPasswordOpen(true)}
            aria-label="修改密码"
            title="修改密码"
          >
            <KeyRound size={16} />
          </button>
          <button
            type="button"
            className="bos-icon-button"
            onClick={() => void signOut().catch((e) => setError(e.message))}
            aria-label="退出登录"
            title="退出登录"
          >
            <LogOut size={16} />
          </button>
        </div>
        {error && (
          <p className="bos-cost-error" role="alert">
            {error}
          </p>
        )}
      </div>
      {passwordOpen && <PasswordDialog onClose={() => setPasswordOpen(false)} />}
    </aside>
  );
}
