/** Shell, search, deep links, install shortcuts and the phone bar share this registry.
 * Never rely on hiding a route here for authorization. Each loader and service still checks its scope. */
export const workspaceHome = (role: string) => (role === 'ADMIN' ? '/command-center' : role === 'SALES' ? '/workbench' : '/sales');
export type NavIcon = 'today' | 'messages' | 'customers' | 'library' | 'growth' | 'analytics' | 'expenses' | 'settings' | 'tools';
export type NavTab = { href: string; label: string; match?: readonly string[]; hidden?: boolean; parentHref?: string; admin?: boolean };
export type NavSection = {
  href: string;
  label: string;
  icon: NavIcon;
  tabs?: readonly NavTab[];
  badge?: 'today' | 'pool' | 'messages';
  keepPeriod?: boolean;
  admin?: boolean;
  secondary?: boolean;
};
const pages: readonly NavSection[] = [
  {
    href: '/workbench',
    label: '今日',
    icon: 'today',
    badge: 'today',
    tabs: [
      { href: '/workbench', label: '今日工作台', match: ['/workbench', '/today'] },
      { href: '/sales', label: '跟进队列' },
      { href: '/tasks', label: '全部待办' },
      { href: '/workbench/review', label: '复盘', hidden: true },
      { href: '/workbench/history', label: '复盘历史', hidden: true },
    ],
  },
  {
    href: '/messages',
    label: '收件箱',
    icon: 'messages',
    badge: 'messages',
    tabs: [
      { href: '/messages', label: '全部会话', match: ['/messages', '/communication', '/whatsapp'] },
      { href: '/messages/replies', label: '常用回复' },
      { href: '/outreach/library', label: '破冰话术库' },
    ],
  },
  {
    href: '/customers',
    label: '客户',
    icon: 'customers',
    tabs: [
      { href: '/customers', label: '新客户', match: ['/customers', '/customer-directory'] },
      { href: '/customers/legacy', label: '旧客户' },
      { href: '/crm', label: '销售看板' },
      { href: '/orders', label: '订单', hidden: true },
    ],
  },
  {
    href: '/products/materials',
    label: '资料库',
    icon: 'library',
    tabs: [
      { href: '/products/materials', label: '资料文件' },
      { href: '/products', label: '产品库' },
      { href: '/products/quotes', label: '报价列表' },
      { href: '/products/quotes/new', label: '新建报价', hidden: true, parentHref: '/products/quotes' },
      { href: '/products/quotes/settings', label: '报价设置', hidden: true, parentHref: '/products/quotes', admin: true },
      { href: '/products/freight', label: '运费库', hidden: true, parentHref: '/products/quotes' },
    ],
  },
  {
    href: '/growth/intake',
    label: '获客',
    icon: 'growth',
    admin: true,
    tabs: [
      { href: '/growth/intake', label: '进线核对', match: ['/growth'] },
      { href: '/communication/whatsapp-sync', label: '历史同步', hidden: true },
    ],
  },
  {
    href: '/command-center',
    label: '分析',
    icon: 'analytics',
    keepPeriod: true,
    tabs: [
      { href: '/command-center', label: '经营总览', admin: true },
      { href: '/command-center/customers', label: '客户', admin: true },
      { href: '/analytics/ads', label: '广告', admin: true },
      {
        href: '/command-center/messages',
        label: '消息与时段',
        match: ['/command-center/messages', '/analytics/conversations'],
        admin: true,
      },
      { href: '/analytics/social', label: '社交互动', admin: true },
      { href: '/outreach', label: '话术' },
      { href: '/outreach/templates', label: '破冰模板分析' },
      { href: '/analytics/loss-reasons', label: '流失', admin: true },
      { href: '/analytics/data-quality', label: '数据质量', admin: true },
      { href: '/outreach/review', label: '人工复核', hidden: true, parentHref: '/outreach' },
      { href: '/analytics/ads/reconcile', label: '广告对账', admin: true, hidden: true, parentHref: '/analytics/ads' },
    ],
  },
  { href: '/expenses', label: '记账', icon: 'expenses', admin: true },
  {
    href: '/settings',
    label: '设置',
    icon: 'settings',
    secondary: true,
    admin: true,
    tabs: [
      { href: '/settings', label: '偏好与规则' },
      { href: '/settings/channels', label: '渠道与账号' },
      { href: '/settings/integrations', label: '表单与集成' },
      { href: '/settings/integrations/whatsapp', label: 'WhatsApp 业务号' },
      { href: '/settings/ai', label: 'AI 连接' },
      { href: '/admin/integration-debug', label: '接入诊断', hidden: true },
    ],
  },
  {
    href: '/workbench',
    label: '工具',
    icon: 'tools',
    secondary: true,
    tabs: [
      { href: '/ideas', label: '想法墙' },
      { href: '/assistant', label: '智能助手' },
      { href: '/sales/performance', label: '我的业绩' },
      { href: '/team', label: '团队', admin: true },
      { href: '/targets', label: '目标', admin: true },
      { href: '/products/margin', label: '利润', admin: true },
      { href: '/communication/history', label: '历史沟通', admin: true },
    ],
  },
];

function permitted(role: string) {
  const allowed = (entry: { admin?: boolean }) => !entry.admin || role === 'ADMIN';
  return pages.filter(allowed).map((section) => {
    const tabs = section.tabs?.filter(allowed);
    return { ...section, tabs, href: section.icon === 'analytics' && role !== 'ADMIN' ? '/outreach' : section.href };
  });
}
export const workspaceNavigation = (role: string) => permitted(role).filter((section) => !section.secondary);
export function phoneNavigation(role: string) {
  const sections = workspaceNavigation(role);
  const bar = sections
    .filter((item) => ['today', 'messages', 'customers', 'analytics'].includes(item.icon))
    .map((section) => ({ label: section.label, section }));
  return { bar, more: sections.filter((item) => !bar.some((b) => b.section === item)) };
}
export function activeWorkspace(path: string, role: string) {
  const pathname = path.split(/[?#]/)[0];
  if (
    role !== 'ADMIN' &&
    /^\/(?:products\/(?:new|margin|quotes\/settings|[^/]+\/edit)|communication\/(?:history|whatsapp-sync))(?:\/|$)/.test(
      pathname,
    )
  )
    return null;
  let best: { section: NavSection; tab: NavTab | null; length: number } | null = null;
  for (const section of permitted(role)) {
    for (const tab of section.tabs ?? [section]) {
      for (const prefix of ('match' in tab && tab.match) || [tab.href]) {
        if ((pathname === prefix || pathname.startsWith(prefix + '/')) && prefix.length > (best?.length ?? -1))
          best = { section, tab: section.tabs ? tab : null, length: prefix.length };
      }
    }
  }
  return best && { section: best.section, tab: best.tab };
}
export const activeWorkspaceLink = (path: string, role: string) => {
  const section = activeWorkspace(path, role)?.section;
  return section?.icon === 'tools' ? undefined : section?.href;
};
export function creationActions(role: string) {
  return [
    { href: '/customers?new=1', label: '新增客户' },
    { href: '/messages/replies?new=1', label: '新建常用回复' },
    { href: '/products/quotes/new', label: '新建报价' },
    ...(role === 'ADMIN' ? [{ href: '/expenses?new=1', label: '记一笔' }] : []),
  ];
}
const commandAliases: Record<string, string[]> = {
  '/products/materials': ['资料文件', '产品资料', '产品图片', '图片', '文件'],
  '/products/quotes': ['报价单', '报价单列表'],
};
export function workspaceCommands(role: string, aiManagement = false, query = '') {
  const unique = new Map<string, string>();
  for (const section of permitted(role)) {
    if (section.icon === 'tools') continue;
    unique.set(section.href, section.label);
    for (const tab of section.tabs ?? []) {
      if (tab.href === '/settings/ai' && !aiManagement) continue;
      const label = section.icon === 'analytics' && tab.href !== '/command-center' && !tab.label.endsWith('分析') ? tab.label + '分析' : tab.label;
      unique.set(tab.href, tab.href === section.href && section.icon !== 'analytics' ? section.label : label);
    }
  }
  unique.set('/customers?board=1', '客户看板');
  unique.set('/customers?work=star', '星标客户');
  unique.set('/messages?filter=awaiting', '待回复会话');
  for (const action of creationActions(role)) unique.set(action.href, action.label);
  return [...unique]
    .filter(([href, label]) => !query || [label, ...(commandAliases[href] ?? [])].some(name => name.toLowerCase().includes(query)))
    .map(([href, label]) => ({ href, label }));
}
export function inboxHref(customerId: string, conversationId?: string | null) {
  const query = new URLSearchParams({ customer: customerId });
  if (conversationId) query.set('conversation', conversationId);
  return '/messages?' + query.toString();
}
export const socialHref = (threadId: string) => '/messages?social=' + encodeURIComponent(threadId);
