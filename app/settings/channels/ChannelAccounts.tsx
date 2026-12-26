'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronRight,
  ExternalLink,
  MessagesSquare,
  Plus,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { Badge, Button, Card, Header, Input, EmptyState } from '@/components/ui/bos';
import { api } from '@/lib/client';
import {
  type SocialAccount,
  type SocialAdminData,
  type SocialAdminResult,
  type SocialPurpose,
  socialPlatforms,
  socialPurposes,
} from '@/lib/social-admin';
import { type SocialPlatform, socialStates } from '@/lib/social-contract';
import { Connection, MemberAccess, SyncHistory } from './ChannelPanels';

type Tab = 'status' | 'access' | 'sync';
const subscribeHydration = () => () => undefined;
const tabs = { status: '连接状态', access: '权限与成员', sync: '同步与核对' } as const;
type Request = Record<string, unknown>;
type Confirmation = { title: string; description: string; payload: Request; danger?: boolean };
export type PanelProps = {
  data: SocialAdminData;
  account: SocialAccount;
  date: (value: string | null) => string;
  run: (payload: Request) => void;
  confirm: (confirmation: Confirmation) => void;
  connect: () => void;
  changeTab: (tab: Tab) => void;
};
function State({ account }: { account: SocialAccount }) {
  return (
    <Badge
      tone={
        account.gapSince
          ? 'warning'
          : account.state === 'ACTIVE'
            ? 'green'
            : account.state === 'READ_ONLY'
              ? 'neutral'
              : 'warning'
      }
    >
      {account.gapSince && !['REVOKED', 'REAUTH'].includes(account.state) ? '有缺口' : socialStates[account.state]}
    </Badge>
  );
}
function Mark({ platform }: { platform: SocialPlatform }) {
  return (
    <span className="ch-mark" data-platform={platform} aria-hidden>
      {platform === 'FACEBOOK' ? 'FB' : 'IG'}
    </span>
  );
}
function Dialog({
  title,
  close,
  children,
  busy,
  error,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  busy: boolean;
  error: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="ch-dialog"
      aria-labelledby="channel-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header className="ch-line">
        <h2 id="channel-dialog-title">{title}</h2>
        <Button aria-label="关闭" disabled={busy} onClick={close}>
          <X size={17} />
        </Button>
      </header>
      <fieldset disabled={busy}>{children}</fieldset>
      {error && (
        <div className="ch-notice ch-warn" role="alert">
          {error}
        </div>
      )}
      {busy && <p role="status">正在核对，请稍候…</p>}
    </dialog>
  );
}
function Configuration({ data }: { data: SocialAdminData }) {
  return (
    <div className="ch-configuration">
      <div className="ch-inline">
        <ShieldCheck size={17} />
        <strong>服务端连接</strong>
        <span>Graph API {data.apiVersion}</span>
      </div>
      <p>
        {!data.graph
          ? '外部连接已关闭。开启前，请由服务器管理员核实应用及测试资产。'
          : data.canConnect
            ? '官方授权入口已配置，绑定后仍需逐个核验。'
            : '请先在服务器补齐授权配置。'}
      </p>
      {!!data.missing.length && (
        <p>
          待配置 <code>{data.missing.join('、')}</code>
        </p>
      )}
      <p>
        事件回调 <code>{data.callback || '/api/meta/webhook'}</code>
      </p>
      <p>
        撤权回调 <code>{(data.callback || '/api/meta/webhook') + '/deauthorize'}</code>
      </p>
      <p>平台外发{data.send ? '须经账号级授权及逐次确认' : '已关闭'}。请勿在此填写密码、令牌或登录 Cookie。</p>
    </div>
  );
}
function ConnectForm({
  data,
  start,
  run,
  date,
  close,
}: {
  data: SocialAdminData;
  start: SocialPlatform;
  run: (body: Request) => void;
  date: PanelProps['date'];
  close: () => void;
}) {
  const [platform, setPlatform] = useState(start);
  const [purposes, setPurposes] = useState<SocialPurpose[]>(['MESSAGES', 'COMMENTS']);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [restart, setRestart] = useState(false);
  const auth = !restart && data.authorization;
  const choices = Object.entries(selected).map(([id, brand]) => ({ id, brand: brand.trim() }));
  if (auth)
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run({ action: 'BIND', authorizationId: auth.id, selections: choices });
        }}
      >
        <p>
          选择有权管理的账号，填写对应的品牌或业务线。确认后保持停用，逐项核对再启用。已有账号重新绑定时会轮换凭据并暂停外发。
        </p>
        <p>本次选择有效至 {date(auth.expiresAt)}</p>
        <div className="ch-choice-list">
          {auth.assets.map((item) => (
            <section key={item.id}>
              <label className="ch-check">
                <input
                  type="checkbox"
                  checked={item.id in selected}
                  onChange={(e) => {
                    const next = { ...selected };
                    if (e.target.checked) next[item.id] = '';
                    else delete next[item.id];
                    setSelected(next);
                  }}
                />
                <span>
                  <strong>{item.name}</strong> · {item.maskedId}
                  <small>
                    {socialPlatforms[item.platform]} · 所属主页 {item.page} · {item.tasks.join(' / ') || '未核实主页任务'}
                  </small>
                </span>
              </label>
              {item.id in selected && (
                <Input
                  required
                  maxLength={64}
                  placeholder="填写该账号的业务身份"
                  aria-label={item.name + ' 的业务身份'}
                  value={selected[item.id]}
                  onChange={(e) => setSelected({ ...selected, [item.id]: e.target.value })}
                />
              )}
            </section>
          ))}
        </div>
        <footer className="ch-line">
          <Button onClick={() => setRestart(true)}>重新选择平台</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!data.canConnect || !choices.length || choices.some((c) => !c.brand)}
          >
            绑定所选账号（{choices.length}）
          </Button>
        </footer>
      </form>
    );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        run({ action: 'BEGIN', platform, purposes });
      }}
    >
      <div className="ch-steps">
        <strong>选择平台</strong>
        <ChevronRight size={14} />
        官方授权
        <ChevronRight size={14} />
        绑定账号
        <ChevronRight size={14} />
        核验并启用
      </div>
      <div className="ch-platforms">
        {(Object.keys(socialPlatforms) as SocialPlatform[]).map((p) => (
          <Button key={p} aria-pressed={platform === p} onClick={() => setPlatform(p)}>
            <Mark platform={p} />
            {socialPlatforms[p]}
            {platform === p && <Check size={17} />}
          </Button>
        ))}
      </div>
      <p>
        {platform === 'FACEBOOK'
          ? '通过 Facebook Login 连接企业主页，私信与评论分开核验。'
          : '使用 Facebook Login 连接已关联主页的 Instagram 专业账号。个人账号不在接入范围。'}
      </p>
      <h3>选择本次需要的权限</h3>
      <div className="ch-purposes">
        {(Object.keys(socialPurposes) as SocialPurpose[]).map((p) => (
          <label key={p} className="ch-check">
            <input
              type="checkbox"
              checked={purposes.includes(p)}
              onChange={(e) => setPurposes(e.target.checked ? [...purposes, p] : purposes.filter((other) => other !== p))}
            />
            {socialPurposes[p]}
          </label>
        ))}
      </div>
      <Configuration data={data} />
      <footer className="ch-line">
        <Link href="/settings/integrations/whatsapp">
          管理 WhatsApp 业务号 <ArrowUpRight size={14} />
        </Link>
        <div className="ch-inline">
          <Button onClick={close}>取消</Button>
          <Button type="submit" variant="primary" disabled={!data.canConnect || !purposes.length}>
            前往 Meta 授权 <ExternalLink size={15} />
          </Button>
        </div>
      </footer>
    </form>
  );
}
export function ChannelAccounts({
  initial,
  zone,
  accountId,
  section,
  authorizationFailed,
}: {
  initial: SocialAdminData;
  zone: string;
  accountId?: string;
  section?: string;
  authorizationFailed: boolean;
}) {
  // Disable all settings forms in the server HTML. A native form submission before hydration could put input in the URL.
  const ready = useSyncExternalStore(
    subscribeHydration,
    () => true,
    () => false,
  );
  const [data, setData] = useState(initial);
  const [active, setActive] = useState(accountId || initial.accounts[0]?.id || '');
  const [tab, setTab] = useState<Tab>(section === 'access' || section === 'sync' ? section : 'status');
  const [connect, setConnect] = useState<SocialPlatform | null>(initial.authorization?.assets[0]?.platform || null);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [error, setError] = useState(authorizationFailed ? '授权未完成或已过期，请核对后台配置后重试。' : '');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const lock = useRef(false);
  const fmt = new Intl.DateTimeFormat('zh-CN', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const date = (value: string | null) => (value ? fmt.format(new Date(value)) : '—');
  const current = data.accounts.find((a) => a.id === active);
  const needle = query.trim().toLocaleLowerCase();
  const accounts = data.accounts.filter((a) =>
    [a.name, a.brand, a.external, socialPlatforms[a.platform]].some((v) => v.toLocaleLowerCase().includes(needle)),
  );
  const issues = data.accounts.filter(
    (a) => a.gapSince || !['ACTIVE', 'READ_ONLY'].includes(a.state) || a.unresolved.length,
  ).length;
  function select(id: string, next: Tab) {
    setActive(id);
    setTab(next);
    setMessage('');
    setError('');
    const args = new URLSearchParams({ assetId: id, tab: next });
    window.history.replaceState(null, '', '/settings/channels?' + args);
  }
  function close() {
    setConnect(null);
    setConfirm(null);
    setError('');
  }
  async function perform(payload?: Request) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    let submitted = false;
    try {
      if (payload) {
        const result = await api<SocialAdminResult>('inbox/social/accounts', 'POST', payload);
        if (result.loginUrl) {
          const url = new URL(result.loginUrl);
          if (url.origin !== 'https://www.facebook.com') throw new Error('未识别的授权地址');
          window.location.assign(url.href);
          return;
        }
        submitted = true;
        close();
        setMessage(result.message);
      }
      const fresh = await api<SocialAdminData>('inbox/social/accounts');
      setData(fresh);
      if (!active || payload?.action === 'BIND') {
        const added = fresh.accounts.find(
          (a) => !data.accounts.some((previous) => previous.id === a.id && previous.version === a.version),
        );
        setActive(added?.id || fresh.accounts[0]?.id || '');
        setTab('status');
      }
      if (!payload) setMessage('已刷新本地接入记录');
    } catch (err) {
      setError(
        submitted
          ? '操作已保存，读取最新状态失败。请刷新核对。'
          : err instanceof Error
            ? err.message
            : '操作未完成，请刷新后重试',
      );
      if (payload && !submitted) {
        try {
          setData(await api<SocialAdminData>('inbox/social/accounts'));
        } catch {
          /* keep the original failure */
        }
      }
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  const props: PanelProps | null = current
    ? {
        data,
        account: current,
        date,
        run: (body) => void perform({ ...body, assetId: current.id, version: current.version }),
        confirm: (next) => {
          setError('');
          setConfirm({ ...next, payload: { ...next.payload, assetId: current.id, version: current.version, confirmed: true } });
        },
        connect: () => {
          setError('');
          setConnect(current.platform);
        },
        changeTab: (next) => select(current.id, next),
      }
    : null;
  return (
    <div className="channel-accounts" aria-busy={busy}>
      <Header
        title="渠道与账号"
        description="按业务身份管理接收范围、成员权限和同步记录。"
        actions={
          <>
            <Button disabled={!ready || busy} onClick={() => void perform()}>
              <RefreshCw size={15} />
              刷新记录
            </Button>
            <Button
              disabled={!ready || busy}
              variant="primary"
              onClick={() => {
                setError('');
                setConnect('FACEBOOK');
              }}
            >
              <Plus size={16} />
              接入账号
            </Button>
          </>
        }
      />
      {(busy || message || error) && !confirm && !connect && (
        <div className={'ch-notice ' + (error ? 'ch-warn' : '')} role={error ? 'alert' : 'status'}>
          {error ? <AlertCircle size={17} /> : null}
          {error || message || '正在核对，请稍候…'}
        </div>
      )}
      <fieldset disabled={!ready || busy} className="ch-layout">
        <Card className="ch-accounts">
          <div className="ch-line">
            <h2>
              社交账号 <span>{data.accounts.length}</span>
            </h2>
            {!!issues && <Badge tone="warning">{issues} 个需核对</Badge>}
          </div>
          {!!data.accounts.length && (
            <Input
              className={data.accounts.length > 8 ? 'ch-search ch-many' : 'ch-search'}
              type="search"
              aria-label="搜索渠道账号"
              placeholder="搜索品牌、账号或尾号"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          {!!data.accounts.length && (
            <select
              aria-label="当前社交账号"
              className="ch-mobile-select"
              value={active}
              onChange={(e) => select(e.target.value, tab)}
            >
              {!accounts.some((a) => a.id === active) && (
                <option value="" disabled>
                  {accounts.length ? '选择账号' : '无匹配项'}
                </option>
              )}
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.platform === 'FACEBOOK' ? 'FB' : 'IG'} · {a.name} · {a.external} · {a.brand} ·{' '}
                  {a.gapSince ? '有缺口' : socialStates[a.state]}
                </option>
              ))}
            </select>
          )}
          <div className="ch-list">
            {accounts.map((a) => (
              <button
                key={a.id}
                className="ch-account"
                type="button"
                aria-current={a.id === active ? 'true' : undefined}
                onClick={() => select(a.id, tab)}
              >
                <Mark platform={a.platform} />
                <span>
                  <strong>{a.name}</strong>
                  <small>
                    {a.brand} · {a.external}
                  </small>
                </span>
                <State account={a} />
              </button>
            ))}
            {!accounts.length && <p>{data.accounts.length ? '没有符合条件的账号。' : '尚未绑定主页或专业账号。'}</p>}
          </div>
          <Link className="ch-wa" href="/settings/integrations/whatsapp">
            <MessagesSquare size={17} />
            WhatsApp 业务号码
            <ChevronRight size={15} />
          </Link>
        </Card>
        <Card className="ch-detail">
          {current && props ? (
            <div key={current.id + '-' + current.version}>
              <div className="ch-heading">
                <Mark platform={current.platform} />
                <div>
                  <h2>{current.name}</h2>
                  <p>
                    {socialPlatforms[current.platform]} · {current.external} · {current.brand}
                  </p>
                </div>
                <State account={current} />
              </div>
              <nav className="ch-tabs" aria-label="账号管理">
                {(Object.keys(tabs) as Tab[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    aria-current={tab === t ? 'page' : undefined}
                    onClick={() => select(current.id, t)}
                  >
                    {tabs[t]}
                    {t === 'sync' && current.unresolved.length > 0 ? ' (' + current.unresolved.length + ')' : ''}
                  </button>
                ))}
              </nav>
              {tab === 'status' ? (
                <Connection {...props} />
              ) : tab === 'access' ? (
                <MemberAccess {...props} />
              ) : (
                <SyncHistory {...props} />
              )}
            </div>
          ) : (
            <section className="ch-empty">
              <EmptyState
                title={active ? '此账号不在当前授权范围' : '连接第一个社交账号'}
                description={
                  active
                    ? '从列表重新选择账号，或检查当前工作空间。'
                    : '官方授权后，请选择有权管理的主页或专业账号，核对对应业务身份。'
                }
                action={
                  <Button
                    onClick={() => {
                      setError('');
                      setConnect('FACEBOOK');
                    }}
                    variant="primary"
                  >
                    选择接入平台
                  </Button>
                }
              />
              <Configuration data={data} />
            </section>
          )}
          {current && <p className="ch-timezone">显示时区 {zone}</p>}
        </Card>
      </fieldset>
      {connect && (
        <Dialog title={data.authorization ? '选择账号与业务身份' : '接入社交账号'} close={close} busy={busy} error={error}>
          <ConnectForm data={data} start={connect} run={(body) => void perform(body)} date={date} close={close} />
        </Dialog>
      )}
      {confirm && current && (
        <Dialog title={confirm.title} close={close} busy={busy} error={error}>
          <strong>
            {current.brand} · {current.name} · {current.external}
          </strong>
          <p>{confirm.description}</p>
          <footer className="ch-actions">
            <Button onClick={close}>取消</Button>
            <Button
              variant="primary"
              className={confirm.danger ? 'ch-danger' : ''}
              onClick={() => void perform(confirm.payload)}
            >
              确认{confirm.title}
            </Button>
          </footer>
        </Dialog>
      )}
    </div>
  );
}
