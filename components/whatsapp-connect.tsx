'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Link2, RefreshCw, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/client';

type ConnectionStatus = {
  authorizedNumber?:string; additional?:boolean;
  configured: boolean;
  missing: string[];
  appId: string;
  configurationId: string;
  graphVersion: string;
  webhookUrl: string;
  connection: null | {
    status: string;
    connectionMode: string;
    businessId: string;
    wabaId: string;
    phoneNumberId: string;
    displayPhoneNumber: string;
    verifiedName: string;
    tokenExpiresAt: string | null;
    subscribedAt: string | null;
    connectedAt: string | null;
    lastVerifiedAt: string | null;
    lastError: string;
  };
};

type EmbeddedSession = {
  wabaId: string;
  phoneNumberId?: string;
  businessId?: string;
};

type FacebookSdk = {
  init: (options: { appId: string; cookie: boolean; xfbml: boolean; version: string }) => void;
  login: (
    callback: (response: { authResponse?: { code?: string } }) => void,
    options: Record<string, unknown>
  ) => void;
};

declare global {
  interface Window {
    FB?: FacebookSdk;
    fbAsyncInit?: () => void;
  }
}

function parseMetaMessage(data: unknown) {
  if (typeof data === 'string') {
    try {
      return JSON.parse(data) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return data && typeof data === 'object' ? data as Record<string, unknown> : null;
}

export function WhatsAppConnect({isolated=false}:{isolated?:boolean}) {
  const [status, setStatus] = useState<ConnectionStatus>();
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [sdkReady, setSdkReady] = useState(false);
  const [requested,request]=useState(false);
  const running=useRef(false);
  const sessionRef = useRef<EmbeddedSession | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await api<ConnectionStatus>('whatsapp/connect'));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (!requested||isolated||!status?.configured || !status.appId) return;
    const init = () => {
      if (!window.FB) return;
      window.FB.init({ appId: status.appId, cookie: false, xfbml: false, version: status.graphVersion });
      setSdkReady(true);
    };
    if (window.FB) {
      init();
      return;
    }
    window.fbAsyncInit = init;
    if (!document.getElementById('facebook-jssdk')) {
      const script = document.createElement('script');
      script.id = 'facebook-jssdk';
      script.async = true;
      script.defer = true;
      script.crossOrigin = 'anonymous';
      script.src = 'https://connect.facebook.net/en_US/sdk.js';
      script.onerror=()=>{script.remove();request(false);setError('官方登录组件加载失败，请检查网络后重试。');};
      document.body.appendChild(script);
    }
    return ()=>{if(window.fbAsyncInit===init)delete window.fbAsyncInit;};
  }, [status,requested,isolated]);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (!running.current || !['https://www.facebook.com', 'https://web.facebook.com', 'https://business.facebook.com'].includes(event.origin)) return;
      const data = parseMetaMessage(event.data);
      if (!data || data.type !== 'WA_EMBEDDED_SIGNUP') return;
      const eventName = typeof data.event === 'string' ? data.event : '';
      const payload = data.data && typeof data.data === 'object' ? data.data as Record<string, unknown> : {};
      if (eventName === 'FINISH' || eventName === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
        const wabaId = String(payload.waba_id ?? '');
        const phoneNumberId = String(payload.phone_number_id ?? '');
        const businessId = String(payload.business_id ?? '');
        if (wabaId) {
          sessionRef.current = { wabaId, phoneNumberId: phoneNumberId || undefined, businessId: businessId || undefined };
          setInfo('Meta 已确认 WhatsApp Business 账号，正在完成 CRM 连接…');
        }
      } else if (eventName === 'CANCEL' || eventName === 'CANCEL_WHATSAPP_BUSINESS_APP_ONBOARDING') {
        setInfo('你取消了 WhatsApp 连接，没有修改现有号码。');
      } else if (eventName === 'ERROR') {
        setError('Meta 未批准本次连接，请在官方后台核对权限。');
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);

  const waitForSession = async () => {
    for (let i = 0; i < 24; i++) {
      if (sessionRef.current) return sessionRef.current;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return null;
  };

  const connect = () => {
    if (isolated||running.current||!status?.configured || !window.FB || !sdkReady) return;
    running.current=true;
    sessionRef.current = null;
    setBusy(true);
    setError('');
    setInfo('正在打开 Meta 官方 WhatsApp 共存授权…');
    try{window.FB.login(async (response) => {
      if(!running.current)return;
      try {
        const code = response.authResponse?.code;
        if (!code) {
          setInfo('授权未完成，没有修改现有 WhatsApp。');
          return;
        }
        const session = await waitForSession();
        if (!session) throw new Error('Meta 已返回授权码，但没有返回 WABA ID。请确认使用的是 WhatsApp Business App Coexistence 配置。');
        const next = await api<ConnectionStatus>('whatsapp/connect', 'POST', {
          code,
          wabaId: session.wabaId,
          phoneNumberId: session.phoneNumberId,
          businessId: session.businessId,
        });
        setStatus(next);
        setInfo((next.authorizedNumber||'WhatsApp')+' 已连接，Webhook 已订阅。收发能力仍需测试。');
        window.dispatchEvent(new Event('crm:wa-business'));
      } catch (e) {
        setError((e as Error).message);
      } finally {
        running.current=false;sessionRef.current=null;
        setBusy(false);
      }
    }, {
      config_id: status.configurationId,
      response_type: 'code',
      override_default_response_type: true,
      extras: {
        setup: {},
        featureType: 'whatsapp_business_app_onboarding',
        version: 'v4',
        sessionInfoVersion: '3',
      },
    });}catch{running.current=false;setBusy(false);setError('无法打开授权，请检查浏览器弹窗和登录配置。');}
  };

  const connection = status?.connection;
  const connected = connection?.status === 'CONNECTED';
  return <section className="wa-business">
    <div className="wa-connect-head">
      <div>
        <h3>WhatsApp Business 连接</h3>
        <p className="muted">使用 Meta 官方共存授权。号码是否支持共存、历史可见范围与收发权限以实际授权和联测为准。</p>
      </div>
      <span>{connected ? '主连接已登记' : '主连接未启用'}</span>
    </div>

    {isolated&&<p>隔离环境不加载官方登录组件，也不会改变线上授权。</p>}
    {error&&<p role="alert">{error}</p>}
    {!status ? error?<button onClick={()=>void refresh()}>重试</button>:<p>正在检查配置…</p> : <>
      {!status.configured && <div className="notice">
        服务端尚未配置 <strong>{status.missing.join('、')}</strong>
      </div>}

      <div className="target-grid">
        <div className="target-item"><div className="between"><strong>Webhook</strong><ShieldCheck size={18}/></div><small>{status.webhookUrl}</small></div>
        <div className="target-item"><div className="between"><strong>连接模式</strong><Link2 size={18}/></div><small>WhatsApp Business App + Cloud API 共存</small></div>
        {connected && <>
          <div className="target-item"><strong>{connection.displayPhoneNumber?'•••• '+connection.displayPhoneNumber.slice(-4):'已连接号码'}</strong><small>{connection.verifiedName || 'WhatsApp Business'}</small></div>
          <div className="target-item"><strong>Phone Number ID</strong><small>{'•••• '+connection.phoneNumberId.slice(-4)}</small></div>
          <div className="target-item"><strong>WABA ID</strong><small>{'•••• '+connection.wabaId.slice(-4)}</small></div>
          <div className="target-item"><div className="between"><strong>Webhook 订阅</strong><CheckCircle2 size={18}/></div><small>{connection.subscribedAt ? '已完成' : '等待确认'}</small></div>
        </>}
      </div>

      {connection?.lastError&&<p role="alert">上次连接未完成，请核对权限后重试。</p>}
      {info && <p className="muted">{info}</p>}

      <div className="actions">
        {!sdkReady?<button className="primary" disabled={isolated||!status.configured||requested} onClick={()=>{setError('');request(true);}}>
          {requested?'正在加载…':'加载官方登录组件'}</button>:<button className="primary" disabled={isolated||!status.configured || busy} onClick={connect}>
          {busy ? <RefreshCw size={17}/> : <Link2 size={17}/>}{connected ? '添加或重新授权业务号' : '连接现有 WhatsApp'}
        </button>}
        <button disabled={busy} onClick={()=>void refresh()}><RefreshCw size={17}/>刷新状态</button>
      </div>
      <p className="muted">请在官方界面核对企业、WABA 与具体号码。连接完成后仍需分别核验入站、回执、消息和模板。</p>
    </>}
  </section>;
}
