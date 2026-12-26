'use client';
import { useEffect,useState,useRef } from 'react';
import Link from 'next/link';
import { usePathname,useRouter } from 'next/navigation';
import { Search,Star,ChartPie,ListChecks,LayoutDashboard,TrendingUp,Users,Package,CheckSquare,Settings,PanelLeftClose,PanelLeftOpen,LogOut,CalendarCheck,CalendarDays,UserRoundCog,KeyRound,Megaphone,Armchair,MessageCircle,MessageSquareQuote } from 'lucide-react';
import { PasswordDialog } from '@/components/password-dialog';
import { api } from '@/lib/client';
import { workspaceHome,workspaceNavigation,activeWorkspaceLink,type NavIcon,type NavSection } from '@/lib/role-workspace';
import { forgetPushSubscription } from '@/components/push-notifications';

/** One icon per section, shared by the sidebar and the phone's bottom bar (components/ui/MobileNav.tsx). */
export const navIcons:Record<NavIcon,typeof Users>={workbench:CalendarDays,scripts:MessageSquareQuote,dashboard:LayoutDashboard,customers:Users,messages:MessageCircle,tasks:CheckSquare,orders:Package,growth:Megaphone,team:UserRoundCog,settings:Settings,today:CalendarCheck,products:Armchair,performance:TrendingUp};
/** Live counts shown next to a sidebar entry (today's work for sales, the assignment pool for admins). */
export type NavBadges=Partial<Record<NonNullable<NavSection['badge']>,{count:number;urgent:boolean}>>;
const STORAGE_KEY='bos-sidebar-collapsed';
/** Signs this browser out; the phone stops receiving this account's push notifications first. */
export async function signOut(){await forgetPushSubscription().catch(()=>{});await api('auth/logout','POST');try{sessionStorage.removeItem('crm-search-once');sessionStorage.removeItem('crm:customer-list-url');const k=sessionStorage.getItem('bos-assistant-actor');if(k)sessionStorage.removeItem(k);sessionStorage.removeItem('bos-assistant-actor');}catch{/* 私密模式 */}}

export function Sidebar({name,role,badges={}}:{name:string;role:string;badges?:NavBadges}){
 const path=usePathname();const router=useRouter();const [collapsed,setCollapsed]=useState(false);const [error,setError]=useState('');
 useEffect(()=>{try{setCollapsed(window.localStorage.getItem(STORAGE_KEY)==='1');}catch{/* Storage can be unavailable. */}},[]);
 function toggle(){setCollapsed(value=>{const next=!value;try{window.localStorage.setItem(STORAGE_KEY,next?'1':'0');}catch{}return next;});}
 const [passwordOpen,setPasswordOpen]=useState(false);
 async function logout(){try{await signOut();router.push('/login');}catch(e){setError((e as Error).message);}}
 const active=activeWorkspaceLink(path,role),isAdmin=role==='ADMIN';
 const hot=[{href:'/workbench',label:'今日工作台',icon:CalendarDays},{href:'/customers',label:'客户管理',icon:Users},...(isAdmin?[{href:'/analytics/ads',label:'广告分析',icon:TrendingUp},{href:'/command-center/customers',label:'客户分析',icon:ChartPie}]:[]),{href:'/messages',label:'聊天中心',icon:MessageCircle}];
 const v3=hot.some(v=>v.href===path)||path==='/customers/legacy';
 const links=[{href:'/sales',label:'跟进队列',icon:ListChecks},{href:'/ideas',label:'想法墙',icon:MessageSquareQuote},{href:'/customers?board=1',label:'销售看板',icon:LayoutDashboard},{href:'/customers?work=star',label:'星标客户',icon:Star},{href:'/customers/legacy',label:'旧客户',icon:Users}];
 const other=workspaceNavigation(role).filter(item=>!v3||!hot.some(v=>v.href===item.href));
 const dialog=useRef<HTMLDialogElement>(null);
 const [input,setInput]=useState('');
 useEffect(()=>{
  if(!v3)return;
  function keyboard(e:KeyboardEvent){
    if(e.isComposing||e.defaultPrevented||document.querySelector('dialog[open],[role=dialog]')||(e.target as HTMLElement).closest('input,textarea,select,[contenteditable=true]'))return;
    if(((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k')||e.key==='/'){e.preventDefault();dialog.current?.showModal();}
  }
  window.addEventListener('keydown',keyboard);
  return ()=>window.removeEventListener('keydown',keyboard);
 },[v3]);
 const destinations=[...hot,...links,...other.map(v=>({...v,icon:navIcons[v.icon]}))];
 // Phones use the bottom bar instead (MobileNav); this sidebar is hidden there by app/mobile-shell.css.
 return <aside className={`bos-sidebar bos-v2-sidebar${collapsed?' is-collapsed':''}`}>
  <div className="bos-sidebar-head"><Link href={workspaceHome(role)} className="bos-brand"><span className="bos-brand-mark">{v3?'M':'L'}</span><span>{v3?'木远 CRM':'LVANJU'}<small>{isAdmin?'管理工作空间':'销售工作空间'}</small></span></Link><button type="button" className="bos-sidebar-toggle" onClick={toggle} aria-expanded={!collapsed} aria-label={collapsed?'展开侧边栏':'折叠侧边栏'}>{collapsed?<PanelLeftOpen size={16}/>:<PanelLeftClose size={16}/>}</button></div>
  <div className="bos-nav-group">
  {v3&&<><button type="button" className="v-jump" aria-label="搜索或执行" onClick={()=>dialog.current?.showModal()}><Search size={15}/><span>搜索或执行</span><kbd>⌘ K</kbd></button>
   <dialog className="v-dialog" ref={dialog} onClose={()=>setInput('')} aria-label="搜索或执行">
    <input placeholder="查找页面或输入客户关键词" value={input} onChange={e=>setInput(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){dialog.current?.querySelector<HTMLElement>('a,button')?.click();}}}/>
    {destinations.filter(x=>x.label.includes(input.trim())).map(({label,href,icon:Icon})=><Link key={href} href={href} onClick={()=>dialog.current?.close()}><Icon size={16}/>{label}</Link>)}
    {!!input.trim()&&<button onClick={()=>{sessionStorage.setItem('crm-search-once',input.trim());dialog.current?.close();if(path==='/customers')window.dispatchEvent(new Event('crm-search'));else router.push('/customers');}}>在客户中搜索</button>}
   </dialog>
   {[hot,links].map((group,i)=><div key={i} className="v-nav"><small>{i?'常用视图':'工作区'}</small><nav>{group.map(({href,label,icon:Icon})=><Link key={href} href={href} title={label} aria-current={path===href?'page':undefined}><Icon size={16}/><span>{label}</span>{href==='/messages'&&!!badges.messages?.count&&<b>{badges.messages.count}</b>}</Link>)}</nav></div>)}</>}
  <span>{isAdmin?'团队经营与管理':'我的销售工作'}</span><nav id="bos-primary-nav" aria-label={isAdmin?'管理员导航':'销售导航'}>{other.map(({href,label,icon,badge})=>{const Icon=navIcons[icon];const live=badge?badges[badge]:undefined;return <Link href={href} key={href} aria-current={(!v3&&active===href)?'page':undefined} title={collapsed?label:undefined}><Icon size={18} strokeWidth={1.7}/><span>{label}</span>{!!live?.count&&<b className={`bos-nav-badge${live.urgent?' is-urgent':''}`} aria-label={`${live.count} 项`}>{live.count}</b>}</Link>;})}</nav></div>
  <div className="bos-sidebar-bottom"><div className="bos-account"><span className="bos-avatar">{name.slice(0,1)}</span><div><strong>{name}</strong><small>{role==='ADMIN'?'管理员':'销售顾问'}</small></div><button type="button" className="bos-icon-button" onClick={()=>setPasswordOpen(true)} aria-label="修改密码" title="修改密码"><KeyRound size={16}/></button><button type="button" className="bos-icon-button" onClick={logout} aria-label="退出登录"><LogOut size={16}/></button></div>{error&&<p className="bos-cost-error" role="alert">{error}</p>}</div>
 {passwordOpen&&<PasswordDialog onClose={()=>setPasswordOpen(false)}/>}</aside>;
}
