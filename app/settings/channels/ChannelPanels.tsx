'use client';

import Link from 'next/link';
import { useState } from 'react';
import { AlertCircle, ArrowUpRight, CheckCircle2, CircleDashed, History, ShieldCheck } from 'lucide-react';
import { Badge, Button, Input, Table } from '@/components/ui/bos';
import { accessLevels, channelActions, type SocialAccount } from '@/lib/social-admin';
import type { PanelProps } from './ChannelAccounts';

function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="ch-facts">
      {rows.map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Evidence({ account: a, confirm, date }: Pick<PanelProps, 'account' | 'confirm' | 'date'>) {
  return (
    <details className="ch-fold">
      <summary>应用审核与发布记录</summary>
      <Facts
        rows={[
          ['工作空间', '当前工作空间 · system'],
          ['登录方式', 'Facebook Login'],
          ['应用', a.app],
          ['授权主体', a.principal],
          ['关联主页', a.page],
          ['版本', a.apiVersion],
          ['访问级别', accessLevels[a.level as keyof typeof accessLevels] || '待核实'],
          ['应用发布', a.review ? (a.review.published ? '登记为已发布' : '登记为开发中') : '待核实'],
          ['人工核对时间', date(a.review?.time || null)],
          ['审核记录编号', a.review?.reference || '未登记'],
        ]}
      />
      {a.state !== 'REVOKED' && (
        <form
          className="ch-review"
          onSubmit={(e) => {
            e.preventDefault();
            const values = Object.fromEntries(new FormData(e.currentTarget));
            const level = String(values.level),
              published = values.published === 'on',
              reference = String(values.reference);
            confirm({
              title: '登记审核依据',
              description:
                '记录 ' +
                accessLevels[level as keyof typeof accessLevels] +
                ' 与审核编号 ' +
                reference +
                '。此登记不会启用任何收发权限，也不会替代获准外部身份的逐项测试。',
              payload: { action: 'REVIEW', level, published, reference },
            });
          }}
        >
          <label>
            后台访问级别
            <select name="level" required defaultValue={a.review ? a.level : ''}>
              <option value="">请选择</option>
              <option value="DEVELOPER">开发者测试</option>
              <option value="STANDARD">标准访问</option>
              <option value="ADVANCED">高级访问</option>
            </select>
          </label>
          <label>
            脱敏审核编号
            <Input
              name="reference"
              placeholder="仅填审核记录编号"
              required
              minLength={3}
              maxLength={48}
              pattern="[a-zA-Z0-9_.\-]+"
              defaultValue={a.review?.reference || ''}
            />
          </label>
          <label className="ch-check">
            <input name="published" type="checkbox" defaultChecked={a.review?.published} />
            后台已发布
          </label>
          <Button type="submit">登记依据</Button>
        </form>
      )}
      <p>开发者自测、应用审核与外部身份验收分开核对。编号仅用于追溯，请勿填写密钥。</p>
    </details>
  );
}
export function Connection({ account: a, data, date, run, confirm, connect, changeTab }: PanelProps) {
  const revoked = a.state === 'REVOKED',
    expired = a.state === 'REAUTH';
  const audit = data.graph && !revoked && !expired;
  const reason = !data.graph
    ? '服务器已关闭外部连接，可查看本地记录和管理成员。'
    : expired || revoked
      ? '请通过官方授权重新连接，再核对账号和订阅。'
      : !a.eligible
        ? '请核对身份、读取权限和订阅后启用接收。'
        : !a.enabled
          ? '启用接收后，请用获准的测试身份核对实际投递。'
          : !a.callbackAt
            ? '待接收并核对真实回调，暂不能开启外发。'
            : !data.send
              ? '服务器外发已关闭。'
              : a.gapSince
                ? '请先在「同步与核对」中核查数据缺口。'
                : '发件仍须按账号权限、目标和时限逐条核实。';
  const canEnable = audit && data.send && a.eligible && !!a.callbackAt && !a.gapSince;
  return (
    <section className="ch-panel">
      {(a.gapSince || a.reason || !data.graph) && (
        <div className={'ch-notice ' + (a.gapSince || expired ? 'ch-warn' : '')}>
          {a.gapSince || expired ? <AlertCircle size={17} /> : <ShieldCheck size={17} />}
          <div>
            {a.reason || reason}
            {a.gapSince && (
              <p>
                自 {date(a.gapSince)} 起存在待核对缺口。
                <button type="button" onClick={() => changeTab('sync')}>
                  查看同步记录
                </button>
              </p>
            )}
          </div>
        </div>
      )}
      <Facts
        rows={[
          ['最近成功同步', date(a.lastSyncAt)],
          ['最近事件回调', date(a.callbackAt)],
          ['最近核验', date(a.checkedAt)],
          ['凭据到期', a.expiresAt ? date(a.expiresAt) : '未提供'],
        ]}
      />
      <div className="ch-line">
        <h3>接入核验</h3>
        <Button onClick={connect}>{revoked || expired ? '重新授权' : '补充授权'}</Button>
      </div>
      <div className="ch-checks">
        {a.checks.map((c) => (
          <div key={c.label}>
            {c.state === '已核对' ? <CheckCircle2 size={16} className="ch-ok" /> : <CircleDashed size={16} />}
            <span>{c.label}</span>
            <small>{c.state}</small>
          </div>
        ))}
      </div>
      <p>
        订阅字段 <code>{a.subscriptions.join('、') || '尚未核对'}</code>
      </p>
      <div className="ch-inline">
        <Button disabled={!audit} onClick={() => run({ action: 'PROBE' })}>
          核对权限与订阅
        </Button>
        <Button
          disabled={!audit}
          onClick={() =>
            confirm({
              title: '更新订阅',
              description: '向 Meta 申请本账号可用的回调字段，并保留已核实的现有订阅。发现原订阅无法核对时将停止变更。',
              payload: { action: 'SUBSCRIBE' },
            })
          }
        >
          补齐订阅
        </Button>
        {!a.enabled ? (
          <Button
            disabled={!audit || !a.eligible}
            variant="primary"
            onClick={() =>
              confirm({
                title: '启用接收',
                description: '从该账号开始接收已获授权的回调。外发保持关闭，销售成员还需单独授权。',
                payload: { action: 'ACTIVATE' },
              })
            }
          >
            启用接收
          </Button>
        ) : (
          <Button
            disabled={!a.writeEnabled && !canEnable}
            onClick={() =>
              confirm({
                title: a.writeEnabled ? '关闭外发' : '开启人工外发',
                danger: !a.writeEnabled,
                description: a.writeEnabled
                  ? '关闭后，该账号将只接收消息与评论。'
                  : '请确认已获准在此账号进行对应操作。开启后，有权成员可在二次确认后发件或管理评论。',
                payload: { action: 'WRITE', enabled: !a.writeEnabled },
              })
            }
          >
            {a.writeEnabled ? '关闭外发' : '开启人工外发'}
          </Button>
        )}
      </div>
      <p>{reason}</p>
      {a.restrictions.map((item) => (
        <div className="ch-notice ch-warn" key={item.action}>
          <AlertCircle size={16} />
          <span>
            {channelActions[item.action] || item.action} · {item.reason}
            {item.until && ' · ' + date(item.until) + ' 后再试'}
          </span>
        </div>
      ))}
      <Evidence account={a} date={date} confirm={confirm} />
      <div className="ch-line">
        <p>
          授权版本 {a.version} · {a.apiVersion}
        </p>
        {!revoked && (
          <Button
            className="ch-remove"
            onClick={() =>
              confirm({
                title: '断开账号',
                danger: true,
                payload: { action: 'REVOKE' },
                description:
                  '立即停止本账号收发，撤销成员访问并清理本地凭据、草稿和译文。业务记录保留。平台上的应用授权需到 Meta 另行移除。',
              })
            }
          >
            断开账号
          </Button>
        )}
      </div>
    </section>
  );
}

function MemberRow({
  userId,
  name,
  a,
  confirm,
}: {
  userId: string;
  name: string;
  a: SocialAccount;
  confirm: PanelProps['confirm'];
}) {
  const grant = a.members.find((m) => m.userId === userId);
  const initial = grant ? (grant.canWrite ? 'WRITE' : 'READ') : 'NONE';
  const [access, setAccess] = useState(initial);
  const [visitors, setVisitors] = useState(grant?.canReviewVisitors || false);
  const changed = access !== initial || visitors !== !!grant?.canReviewVisitors;
  return (
    <div className="ch-member">
      <strong>{name}</strong>
      <select
        aria-label={name + ' 的账号权限'}
        value={access}
        onChange={(e) => {
          setAccess(e.target.value);
          if (e.target.value === 'NONE') setVisitors(false);
        }}
      >
        <option value="NONE">不可访问</option>
        <option value="READ">只读</option>
        <option value="WRITE">查看与处理</option>
      </select>
      <label className="ch-check">
        <input
          type="checkbox"
          disabled={access === 'NONE'}
          checked={visitors}
          onChange={(e) => setVisitors(e.target.checked)}
        />
        包含未关联访客
      </label>
      <Button
        disabled={!changed}
        onClick={() =>
          confirm({
            title: '更新成员权限',
            danger: access === 'NONE',
            payload: { action: 'GRANT', userId, access, visitors },
            description:
              access === 'NONE'
                ? '将撤销 ' + name + ' 对本账号的访问权限并清除该成员的账号草稿。'
                : name +
                  ' 将获得' +
                  (access === 'READ' ? '只读' : '查看与处理') +
                  '权限，限制在其负责的客户' +
                  (visitors ? '和本账号未关联访客' : '') +
                  '范围内。平台外发仍受账号状态约束。',
          })
        }
      >
        保存
      </Button>
    </div>
  );
}
export function MemberAccess({ account: a, data, confirm, date }: PanelProps) {
  return (
    <section className="ch-panel">
      <h3>账号权限与实际记录</h3>
      <p>
        主页任务 <code>{a.tasks.join('、') || '未核实'}</code>
      </p>
      <p>
        {data.isolated
          ? '隔离验收只核对本地权限与测试入站记录。真实账号尚未联调。'
          : '权限记录和实际投递分别核对。此处时间只反映本地接收或平台回执，仍需外部测试身份验收。'}
      </p>
      <div className="ch-permissions">
        <Table caption="账号动作、权限与回调记录" headings={['操作', '授权范围', '最近记录']}>
          {a.permissionsByAction.map((c) => (
            <tr key={c.label}>
              <td>
                <strong>{c.label}</strong>
              </td>
              <td>
                {c.missing.length ? (
                  <code>缺少 {c.missing.join('、')}</code>
                ) : (
                  <Badge tone="neutral">{c.restriction || (data.isolated ? '本地可读' : '范围已包含')}</Badge>
                )}
              </td>
              <td>{c.evidence ? date(c.evidence) : '无记录'}</td>
            </tr>
          ))}
        </Table>
      </div>
      <details className="ch-fold">
        <summary>逐项查看所需权限</summary>
        <ul>
          {a.required.map((p) => (
            <li key={p}>
              <code>{p}</code>
              <Badge tone={a.permissions.includes(p) ? 'green' : 'warning'}>
                {a.permissions.includes(p) ? (data.isolated ? '本地范围' : '已授予') : '缺少'}
              </Badge>
            </li>
          ))}
        </ul>
      </details>
      <h3>
        销售成员 <span>{a.members.length} 人获授权</span>
      </h3>
      <p>默认不可访问。成员只能查看本人负责的客户，未关联访客需单独允许。只读成员无法发件或变更关联。</p>
      {a.state === 'REVOKED' ? (
        <p>账号已断开，需重新授权后分配成员。</p>
      ) : !data.members.length ? (
        <p>尚无可分配的销售成员。</p>
      ) : (
        data.members.map((m) => <MemberRow key={m.id} a={a} userId={m.id} name={m.name} confirm={confirm} />)
      )}
    </section>
  );
}
const issueStates: Record<string, string> = {
  PENDING: '排队中',
  FAILED: '解析失败',
  REVIEW: '待核实',
  RETRY: '可重放',
  IGNORED: '未识别',
};
export function SyncHistory({ account: a, data, run, confirm, date }: PanelProps) {
  const canRead = data.graph && a.enabled && !['REVOKED', 'REAUTH', 'PENDING'].includes(a.state);
  return (
    <section className="ch-panel">
      <Facts
        rows={[
          ['最近成功同步', date(a.lastSyncAt)],
          ['缺口起点', a.gapSince ? date(a.gapSince) : '无已知缺口'],
        ]}
      />
      <h3>可读取的历史</h3>
      <p>仅拉取平台允许的范围。补拉记录会去重，无法读取的时段仍保留缺口。无新消息本身不代表断连。</p>
      {a.cursors.map((c) => (
        <div className="ch-history" key={c.kind}>
          <div>
            <strong>{c.kind === 'DM' ? '私信会话' : '帖子与评论'}</strong>
            <small>
              {c.reason}
              {c.time && ' · ' + date(c.time)}
            </small>
          </div>
          <Button disabled={!canRead} onClick={() => run({ action: 'HISTORY', kind: c.kind, restart: !!c.time && !c.more })}>
            <History size={15} />
            {c.more ? '继续补拉' : c.time ? '重新核对' : '读取历史'}
          </Button>
        </div>
      ))}
      {!canRead && <p>需要有效授权、已启用的接收权限及外部连接。</p>}
      {a.gapSince && (
        <form
          className="ch-gap"
          onSubmit={(e) => {
            e.preventDefault();
            confirm({
              title: '结束同步缺口',
              description: '请先在原平台核对该时段。确认后保留缺口历史，统计仍会排除不完整样本。',
              payload: { action: 'RESOLVE_GAP', reason: String(new FormData(e.currentTarget).get('reason')) },
            });
          }}
        >
          <label>
            人工核对记录
            <Input required name="reason" minLength={3} maxLength={400} placeholder="填写已核对的时间段、依据及仍缺少的范围" />
          </label>
          <Button type="submit" disabled={!a.eligible || !canRead}>
            结束缺口
          </Button>
        </form>
      )}
      {!!a.gaps.length && (
        <details className="ch-fold">
          <summary>已关闭的同步缺口（{a.gaps.length}）</summary>
          {a.gaps.map((g) => (
            <p key={g.from}>
              {date(g.from)} 至 {date(g.to)}
            </p>
          ))}
        </details>
      )}
      <div className="ch-line">
        <h3>回调事件</h3>
        <Button
          disabled={a.state === 'REVOKED' || !a.issues.some((x) => ['PENDING', 'RETRY', 'FAILED'].includes(x.status))}
          onClick={() => run({ action: 'REPLAY' })}
        >
          重放可恢复事件
        </Button>
      </div>
      {a.issues.length ? (
        <>
          <p>显示最近 10 条异常或排队记录。重放仅处理本地保留的可恢复事件。</p>
          {a.issues.map((x) => (
            <div className="ch-event" key={x.id}>
              <Badge tone="warning">{issueStates[x.status] || x.status}</Badge>
              <div>
                <strong>{x.kind}</strong> · {date(x.time)}
                <p>{x.reason || '等待处理'}</p>
              </div>
            </div>
          ))}
        </>
      ) : (
        <p>没有待核对的事件。</p>
      )}
      <h3>发送结果待核实</h3>
      {!a.unresolved.length ? (
        <p>当前没有待核实的发件。</p>
      ) : (
        a.unresolved.map((x) => (
          <form
            key={x.id}
            className="ch-reconcile"
            onSubmit={(e) => {
              e.preventDefault();
              confirm({
                title: '核对平台回执',
                description: '将核实该账号、收件目标、文案与时间。只有唯一匹配的平台记录才能更新本地结果，不会重新发送。',
                payload: {
                  action: 'RECONCILE',
                  operationId: x.id,
                  externalId: String(new FormData(e.currentTarget).get('externalId')),
                },
              });
            }}
          >
            <div className="ch-line">
              <strong>
                {channelActions[x.kind] || x.kind} · {date(x.time)}
              </strong>
              <Link href={x.href}>
                查看会话 <ArrowUpRight size={14} />
              </Link>
            </div>
            <p>{x.reason || '处理中，请勿重复发送。'}</p>
            <div className="ch-inline">
              <Input aria-label="原平台回执 ID" required name="externalId" maxLength={512} placeholder="原平台消息或回复 ID" />
              <Button type="submit" disabled={!canRead}>
                核对回执
              </Button>
            </div>
          </form>
        ))
      )}
    </section>
  );
}
