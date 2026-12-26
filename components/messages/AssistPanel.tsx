'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, ArrowDownLeft, Check, RefreshCw, X } from 'lucide-react';
import { api } from '@/lib/client';
import { Dialog } from '@/components/ui/dialog';
import type { AssistMode, AssistResult, MessageScope, SceneHealth } from '@/lib/inbox-context';
import { compareTerms } from '@/lib/inbox-guard';
import { formatDateTime, requestId } from './types';
import { explain } from './RoomTypes';
import type { PrivateController } from './usePrivateRoom';
import { Difference } from './MessageLog';

type Inputs = { actorId: string; scope: MessageScope; zone: string; admin: boolean; controller: PrivateController };
type Health = { states: SceneHealth[]; primaryConfigured: boolean; blocked: boolean; managed: boolean; personal: boolean };
export function ServiceStatus({ zone, admin, onClose }: { zone: string; admin: boolean; onClose: () => void }) {
  const [data, show] = useState<Health>(),
    [error, fail] = useState(''),
    [refresh, again] = useState(0);
  useEffect(() => {
    let live = true;
    fail('');
    api<Health>('inbox/assist')
      .then((d) => {
        if (live) show(d);
      })
      .catch((e) => {
        if (live) fail(explain(e));
      });
    return () => {
      live = false;
    };
  }, [refresh]);
  return (
    <Dialog open title="翻译与模型状态" className="mi-dialog" onClose={onClose}>
      <div className="mi-form">
        <p>根据发布设置、凭证和预算判断可调用性。打开此页不会请求外部模型。</p>
        {data ? (
          <>
            <p>
              {data.managed ? '已发布配置' : '兼容配置'} · {data.personal ? '本人的调用记录' : '团队调用记录'}
            </p>
            <p>
              独立翻译服务{data.primaryConfigured ? '已设置' : '未设置'}，入站先查询已有译文和词库。
              {data.blocked ? '隔离环境不使用在线服务。' : ''}
            </p>
            {data.states.map((s) => (
              <section className="mi-service" key={s.scene}>
                <strong>{s.label}</strong>
                <span>{s.configured ? s.provider + ' · ' + s.model : '未配凭证'}</span>
                <p>
                  {s.enabled ? '已启用' : '未启用'} · {s.available ? '可发起请求' : s.reason}
                </p>
                <small>
                  最近成功　
                  {s.success
                    ? formatDateTime(s.success.at, zone) + ' · ' + s.success.provider + ' ' + s.success.model
                    : '暂无记录'}
                </small>
                <small>
                  最近失败　
                  {s.failure
                    ? formatDateTime(s.failure.at, zone) +
                      ' · ' +
                      s.failure.provider +
                      ' ' +
                      s.failure.model +
                      ' · ' +
                      s.failure.reason
                    : '暂无记录'}
                </small>
              </section>
            ))}
          </>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : (
          <p>正在核对…</p>
        )}
        <div className="mi-flex">
          <button onClick={() => again((r) => r + 1)}>重新读取</button>
          {admin && <Link href="/settings/ai">模型设置</Link>}
        </div>
      </div>
    </Dialog>
  );
}
const modes = { suggest: '推荐回复', polish: '优化我写的话', translate: '译成客户语言', back: '中文回译', summary: '会话交接' };
const toneLabels = { main: '主建议', short: '简短', question: '追问', quote: '推进报价' };
export type AssistSelection = {
  mode: AssistMode;
  source: string;
  start: number;
  end: number;
  stamp: string;
  counter: number;
  requestId: string;
};
export function AssistPanel({
  actorId,
  scope,
  controller: p,
  selection,
  close,
  onInserted,
  locate,
  changed,
  onHealth,
}: Inputs & {
  selection: AssistSelection;
  close: () => void;
  onInserted: () => void;
  locate: (id: string) => Promise<void>;
  changed: () => void;
  onHealth: () => void;
}) {
  const [result, display] = useState<AssistResult>(),
    [busy, wait] = useState(false),
    [error, fail] = useState('');
  const [tone, selectTone] = useState<keyof typeof toneLabels>('main'),
    [back, backtranslate] = useState('');
  const [ack, verify] = useState(''),
    [selected, pick] = useState<number[]>([]),
    [saved, done] = useState(false);
  const calls = useRef(0),
    started = useRef(false),
    mounted = useRef(false);
  const { mode, start, end, source, stamp, counter } = selection;
  const input = source.slice(start, end),
    language = p.info?.preference.language || p.info?.preference.suggested;
  const expired = p.info?.snapshot !== stamp || !p.readyToSend;
  const changedText = p.edits.current !== counter;
  const [initialLanguage] = useState(language);
  const obsolete = expired || initialLanguage !== language || (changedText && mode !== 'summary');
  const insertDisabled = obsolete || p.stale || p.conflict || !!p.saveError;
  // 两次请求之间，用户可能已换语言、切换会话或修改草稿。
  const canInsert = useRef(false);
  useLayoutEffect(() => {
    canInsert.current = !insertDisabled;
    return () => {
      canInsert.current = false;
    };
  }, [insertDisabled]);
  function checkDraft() {
    if (!canInsert.current || counter !== p.edits.current || stamp !== p.current.current)
      throw new Error('草稿或会话状态已变化，未替换输入框内容。');
  }
  async function apply(out: AssistResult, text: string) {
    checkDraft();
    const replace = mode === 'suggest' ? text : source.slice(0, start) + text + source.slice(end);
    if (replace.length > (scope.platform === 'SOCIAL' ? (scope.audience === 'PUBLIC' ? 1000 : 2000) : 4096))
      throw new Error('内容过长，请精简原稿。');
    await p.call({ op: 'insert', snapshot: stamp, requestId: out.requestId });
    checkDraft();
    p.update({ ...p.value.current, text: replace, kind: 'draft', original: source || out.meaningZh }, true);
    onInserted();
  }
  async function generate(next = tone, reverse = false, initial = false) {
    if (busy || expired) return;
    const seq = ++calls.current;
    wait(true);
    fail('');
    verify('');
    selectTone(next);
    try {
      const out = await api<AssistResult>('inbox/assist', 'POST', {
        actorId,
        scope,
        snapshot: stamp,
        requestId: initial ? selection.requestId : requestId(),
        mode: reverse ? 'back' : mode,
        language,
        tone: next,
        text: reverse ? result?.draft : input,
        previous: !reverse && mode === 'suggest' ? result?.draft : undefined,
      });
      if (!mounted.current || seq !== calls.current) return;
      if (out.snapshot !== stamp || out.snapshot !== p.current.current) throw new Error('会话有新消息，这份结果已过期。');
      if (reverse) backtranslate(out.draft);
      else {
        display(out);
        backtranslate('');
        if (mode === 'translate' && !compareTerms(input, out.draft).changed) await apply(out, out.draft);
      }
    } catch (e) {
      if (mounted.current && seq === calls.current) fail(explain(e));
    } finally {
      if (mounted.current && seq === calls.current) wait(false);
    }
  }
  useEffect(() => {
    mounted.current = true;
    if (!started.current) {
      started.current = true;
      void generate('main', false, true);
    }
    return () => {
      mounted.current = false;
    };
    // One initial request per explicit user selection. Subsequent model calls are all manual.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function insert(text: string) {
    if (!result || busy || obsolete) return;
    wait(true);
    fail('');
    try {
      await apply(result, text);
    } catch (e) {
      fail(explain(e));
    } finally {
      wait(false);
    }
  }
  async function confirm() {
    if (!result || !selected.length || busy || expired || saved) return;
    wait(true);
    fail('');
    try {
      await api('inbox/assist', 'PATCH', {
        actorId,
        scope,
        snapshot: stamp,
        requestId: result.requestId,
        summary: result.summary,
        selected,
        proof: result.proof,
        confirmed: true,
      });
      done(true);
      changed();
    } catch (e) {
      fail(explain(e));
    } finally {
      wait(false);
    }
  }
  const sources = (ids: string[]) =>
    ids.map((id, i) => (
      <button key={id + i} onClick={() => void locate(id).catch((e) => fail(explain(e)))}>
        原消息 {i + 1}
      </button>
    ));
  function insertButton(text: string) {
    const risk = !!input && compareTerms(input, text).changed;
    return (
      <>
        <Difference source={input} text={text} />
        {risk && (
          <label className="mi-check">
            <input type="checkbox" checked={ack === text} onChange={(e) => verify(e.target.checked ? text : '')} />
            已核对金额、数量、尺寸、币种与条款差异
          </label>
        )}
        <button
          className="mi-primary"
          disabled={busy || insertDisabled || (risk && ack !== text)}
          onClick={() => void insert(text)}
        >
          <ArrowDownLeft size={14} />
          {mode === 'polish' ? '用这条' : source ? '替换并保留原稿' : '填入草稿'}
        </button>
      </>
    );
  }
  return (
    <section className="mi-tool-panel" aria-label={modes[mode]}>
      <header>
        <strong>{mode === 'suggest' && !p.info?.latest ? '根据表单准备首联' : modes[mode]}</strong>
        <small>{result ? [result.provider, result.model].join(' · ') : language}</small>
        <button aria-label="关闭建议" onClick={close}>
          <X size={16} />
        </button>
      </header>
      {mode === 'suggest' && (
        <div className="mi-wrap">
          {(Object.keys(toneLabels) as (keyof typeof toneLabels)[]).map((k) => (
            <button key={k} disabled={busy || obsolete} onClick={() => void generate(k)} aria-pressed={tone === k}>
              {toneLabels[k]}
            </button>
          ))}
        </div>
      )}
      {mode !== 'summary' && input && (
        <div className="mi-original">
          <small>原稿</small>
          <p dir="auto">{input}</p>
        </div>
      )}
      {busy && <p role="status">{mode === 'translate' ? '正在翻译…' : '正在请求' + modes[mode] + '…'}</p>}
      {obsolete && (
        <p className="mi-alert">
          <AlertTriangle size={14} />
          会话、语言或原稿已更新。本次建议已过期，请重新生成。
        </p>
      )}
      {error && (
        <div role="alert" className="mi-alert">
          {error} <button onClick={onHealth}>检查服务</button>
        </div>
      )}
      {result && mode === 'summary' && (
        <>
          {result.summary.map((s, i) => (
            <div className="mi-version" key={s.label}>
              <label className="mi-check">
                <input
                  type="checkbox"
                  disabled={saved || expired}
                  checked={selected.includes(i)}
                  onChange={(e) => pick((v) => (e.target.checked ? [...v, i] : v.filter((x) => x !== i)))}
                />
                <strong>{s.label}</strong> {s.text}
              </label>
              <div className="mi-wrap">{sources(s.sourceMessageIds)}</div>
            </div>
          ))}
          {scope.audience === 'DM' && (
            <button className="mi-primary" disabled={expired || saved || busy || !selected.length} onClick={confirm}>
              <Check size={14} />
              {saved ? '已保存到跟进记录' : '确认写入选中的 ' + selected.length + ' 条'}
            </button>
          )}
        </>
      )}
      {result &&
        mode === 'polish' &&
        result.versions.map((v) => (
          <div key={v.text} className="mi-version mi-polish">
            <small>{v.label}</small>
            <p dir="auto">{v.text}</p>
            <p className="mi-meaning" lang="zh-CN">
              中文意思　{v.meaningZh}
            </p>
            {insertButton(v.text)}
          </div>
        ))}
      {result && mode === 'back' && (
        <p className="mi-meaning" lang="zh-CN">
          {result.draft}
        </p>
      )}
      {result && (mode === 'suggest' || (mode === 'translate' && !busy)) && (
        <>
          <div className="mi-version">
            <small>将发送内容 · {language}</small>
            <p dir="auto">{result.draft}</p>
            {result.meaningZh && <p className="mi-meaning">{result.meaningZh}</p>}
            {result.reason && <p>建议依据　{result.reason}</p>}
            {back && <p>中文回译　{back}</p>}
            {mode === 'translate' && (
              <button disabled={busy || obsolete} onClick={() => void generate(tone, true)}>
                按需中文回译
              </button>
            )}
            {mode === 'suggest' && (
              <details open>
                <summary>来源与下一步</summary>
                <div className="mi-wrap">
                  {sources(result.sourceMessageIds)}
                  {result.sourceRecordIds.map((id) => (
                    <small key={id}>资料记录 {id.slice(-8)}</small>
                  ))}
                </div>
                <p>待确认　{result.missingFacts.join('、') || '请人工复核'}</p>
                <p>风险　{result.riskFlags.join('、') || '未列出，仍需人工核实'}</p>
                <p>下一步　{result.nextAction}</p>
              </details>
            )}
            {insertButton(result.draft)}
          </div>
        </>
      )}
      {!saved && !busy && !obsolete && (
        <button onClick={() => void generate()}>
          <RefreshCw size={14} />
          {result ? '换一版' : '重新请求'}
        </button>
      )}
    </section>
  );
}
