'use client';
import Link from 'next/link';
import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  BookOpen,
  Ellipsis,
  FolderOpen,
  Languages,
  Maximize2,
  Minimize2,
  Paperclip,
  Send,
  Sparkles,
  Undo2,
  Wand2,
  X,
} from 'lucide-react';
import { api } from '@/lib/client';
import { fileSize } from '@/lib/sales-materials';
import { audienceLabel, emptyDraft, type AssistMode, type MessageScope, type PrivateRoom } from '@/lib/inbox-context';
import { templateHoles, unsafePublicText } from '@/lib/inbox-guard';
import { Dialog } from '@/components/ui/dialog';
import { ComposerHandle, useComposerSize } from './Composer';
import { MaterialsPanel } from './Materials';
import { QuickRepliesPanel, type QuickRepliesHandle } from './QuickReplies';
import { type Channel, type CenterProps, explain, type DisplayMessage } from './RoomTypes';
import { type PrivateController } from './usePrivateRoom';
import { type AssistSelection, AssistPanel, ServiceStatus } from './AssistPanel';
import { Difference } from './MessageLog';
import { OutreachBar, OutreachProfile, useOutreach } from './OutreachPanel';
import { TemplatePicker, waResult, type WaOutcome } from './TemplatePicker';
import { submitSocial } from './SocialControls';
import { requestId } from './types';
import { waWindowOpen } from './wa-reply';

const accept =
  'image/jpeg,image/png,image/webp,image/gif,video/mp4,audio/mpeg,audio/ogg,audio/mp4,audio/aac,audio/amr,application/pdf,text/plain,application/zip,.docx,.xlsx';
type Panel = 'replies' | 'materials' | 'templates' | 'more' | 'experiment' | 'health' | '';
type SendSnapshot = { stamp: string; edit: number };
type Props = CenterProps & {
  scope: MessageScope;
  channel: Channel;
  controller: PrivateController;
  container: RefObject<HTMLElement | null>;
  changed: () => void;
  locate: (id: string) => Promise<void>;
  onSummary: (fn: () => void) => void;
  onHealth: (fn: () => void) => void;
  retry?: { m: DisplayMessage; at: number };
  request?: { text: string; at: number };
  blocked: string;
  canTemplate: boolean;
  customerId?: string | null;
};
export function RoomComposer({
  channel,
  scope,
  controller: p,
  changed,
  locate,
  container,
  actorId,
  admin,
  timezone,
  blocked,
  canTemplate,
  customerId,
  onSummary,
  onHealth,
  retry,
  request,
}: Props) {
  const { draft, info } = p;
  const { text, original, kind } = draft;
  const wa = channel.type === 'wa' ? channel.thread : null,
    social = channel.type === 'social' ? channel.thread : null;
  const [panel, open] = useState<Panel>(''),
    [assist, show] = useState<AssistSelection>(),
    [translation, setTranslation] = useState<AssistSelection>(),
    [review, confirmSend] = useState<SendSnapshot>(),
    [busy, wait] = useState(''),
    [error, fail] = useState(''),
    [notice, tell] = useState(''),
    [closeSlash, disableSlash] = useState(false);
  const replies = useRef<QuickRepliesHandle>(null),
    file = useRef<HTMLInputElement>(null),
    sending = useRef(false),
    composing = useRef(false);
  const attempts = useRef(new Map<string, string>()),
    mounted = useRef(true);
  const composer = useComposerSize(text, container);
  const { outreach, reloadOutreach } = useOutreach(wa?.customer.id || '', !!wa && panel === 'experiment');
  const direct = scope.audience === 'DM',
    isPublic = scope.audience === 'PUBLIC',
    limit = wa ? 4096 : isPublic ? 1000 : 2000;
  const slash = /^\/([^\n]*)$/.exec(text);
  const repliesOpen = panel === 'replies' || (!closeSlash && !!slash);
  const invalid = templateHoles(text)
    ? '请替换文案中的所有变量'
    : isPublic
      ? unsafePublicText(text)
      : /内部(?:价|报价|成本|备注)|采购底价|supplier cost|internal (?:price|cost|notes?)/i.test(text)
        ? '内容包含内部资料，请核对后删除'
        : '';
  const fileRows = draft.attachments.map((id) => p.files.find((f) => f.id === id));
  const missingFiles = fileRows.some((f) => !f);
  const choosingText = assist?.mode === 'translate' || assist?.mode === 'polish';
  const canSubmit =
    !!info &&
    p.readyToSend &&
    !blocked &&
    !invalid &&
    !choosingText &&
    !busy &&
    !p.stale &&
    !p.conflict &&
    !p.saveError &&
    !missingFiles &&
    (!!text.trim() || !!draft.attachments.length) &&
    text.length <= limit;
  const context = info?.snapshot,
    edits = p.edits.current;
  const applied = translation?.counter === edits && translation.stamp === context ? translation : undefined;
  const onClose = () => {
    open('');
    show(undefined);
    disableSlash(true);
  };
  function switchPanel(next: Panel) {
    onClose();
    if (panel !== next) open(next);
    fail('');
    tell('');
  }
  function begin(mode: AssistMode) {
    if (!info || !p.readyToSend || sending.current || busy) return;
    const node = composer.input.current;
    const selected = !!node && node.selectionStart !== node.selectionEnd && (mode === 'polish' || mode === 'translate');
    const start = selected ? node.selectionStart : 0,
      end = selected ? node.selectionEnd : text.length;
    if (['translate', 'polish'].includes(mode) && !text.slice(start, end).trim()) {
      fail('请在输入框写一句话或选中要处理的部分。');
      composer.input.current?.focus();
      return;
    }
    onClose();
    fail('');
    tell('');
    show({ mode, source: text, start, end, stamp: info.snapshot, counter: p.edits.current, requestId: requestId() });
  }
  function revisitTranslation(previous: AssistSelection, mode: 'translate' | 'back') {
    onClose();
    fail('');
    tell('');
    // 换一版使用原始选区，回译只读取刚填入的译文。
    const end = text.length - (previous.source.length - previous.end);
    show({
      ...previous,
      ...(mode === 'back' ? { source: text, end } : {}),
      mode,
      requestId: requestId(),
    });
  }
  function restore(text: string) {
    if (sending.current) {
      tell('正在发送，请稍后再填入。');
      return;
    }
    if (p.value.current.text.trim() && !confirm('当前输入框已有文字。替换后可还原这份原稿，确定继续？')) return;
    p.update({ ...p.value.current, kind: 'manual', text, original: p.value.current.text });
    composer.input.current?.focus();
    return true;
  }
  const fillReply = wa && !blocked && info && p.readyToSend && !busy && !p.stale && !p.conflict && !p.saveError
    ? (body: string) => {
        if (!waWindowOpen(wa)) {
          fail('窗口已关闭，请选择已审核模板。');
          return;
        }
        if (!body.trim() || !restore(body)) return;
        onClose();
        fail('');
        tell('已填入普通回复，请核对后手动发送。');
      }
    : undefined;
  useEffect(() => {
    if (request) restore(request.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);
  useEffect(() => {
    if (!retry) return;
    const m = retry.m;
    if (m.wa?.mediaHref || m.social?.media) tell('请核对失败记录并重新选取附件。');
    if (m.content) restore(m.content);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retry]);
  useEffect(() => {
    onSummary(() => begin('summary'));
    onHealth(() => switchPanel('health'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onSummary, onHealth, context, edits, p.readyToSend, busy]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function upload(chosen?: File) {
    if (!chosen || !wa || sending.current) return;
    wait('upload');
    fail('');
    try {
      const data = new FormData();
      data.set('customerId', wa.customer.id);
      data.set('file', chosen);
      data.set('draftTarget', JSON.stringify({ actorId, scope }));
      const response = await fetch('/api/whatsapp/media', { method: 'POST', body: data });
      const json = await response.json();
      if (!json.success) throw new Error(json.error || '文件上传失败');
      if (mounted.current) p.attach([json.data]);
    } catch (e) {
      fail(explain(e));
    } finally {
      wait('');
      if (file.current) file.current.value = '';
    }
  }
  function submit() {
    if (!canSubmit || !context || sending.current) return;
    onClose();
    fail('');
    tell('');
    const snapshot = { stamp: context, edit: edits };
    if (direct) void send(snapshot);
    else confirmSend(snapshot);
  }
  // An uncertain transport must retain the same idempotency key on retry. Known rejection
  // can be edited/reviewed. Never fall through to another business or another channel.
  function operation(key: string) {
    let value = attempts.current.get(key);
    if (!value) {
      value = requestId();
      attempts.current.set(key, value);
    }
    return value;
  }
  async function send(snapshot: SendSnapshot) {
    if (!canSubmit || sending.current || snapshot.stamp !== p.current.current || snapshot.edit !== p.edits.current)
      return;
    sending.current = true;
    wait('send');
    fail('');
    let completed = 0,
      feedback = '';
    try {
      const saved = await p.flush();
      if (
        !saved ||
        snapshot.edit !== p.edits.current ||
        snapshot.edit !== p.saved.current ||
        snapshot.stamp !== p.current.current ||
        !mounted.current
      )
        throw new Error('会话或草稿已更新，请重新核对。');
      if (social) {
        const key = JSON.stringify([snapshot.stamp, scope.audience, text, kind]);
        const r = await submitSocial(social, {
          kind: scope.audience,
          text: text.trim(),
          sendKind: kind,
          confirmed: true,
          requestId: operation(key),
        });
        if (r.status === 'FAILED') attempts.current.delete(key);
        if (r.status !== 'SENT')
          throw new Error(
            r.reason ||
              {
                PENDING: '请求处理中，暂勿重发',
                FAILED: '平台未接受此消息',
                UNKNOWN: '结果待核实，请在原平台确认',
                DONE: '尚未获得发送回执',
              }[r.status],
          );
        feedback = '平台已确认' + audienceLabel[scope.audience];
        completed = 1;
      } else if (wa) {
        const files = draft.attachments.length ? draft.attachments : [undefined];
        let based = info!.latest;
        for (const [i, id] of files.entries()) {
          if (!mounted.current) break;
          if (!waWindowOpen(wa)) throw new Error('窗口已关闭，未提交的内容已保留，请选择已审核模板。');
          if (snapshot.edit !== p.edits.current) throw new Error('草稿已更新，请重新核对附件。');
          const key = JSON.stringify([wa.sending.businessKey, wa.activeRoom, based, i ? null : text, id]);
          const r = await api<WaOutcome>('whatsapp/send', 'POST', {
            customerId: wa.customer.id,
            conversationId: wa.activeRoom,
            businessKey: wa.sending.businessKey,
            businessVersion: wa.sending.businessVersion,
            revision: wa.sending.revision,
            basedOnMessageId: based,
            sendKind: kind,
            mediaAssetId: id,
            content: i ? '' : text.trim(),
            original: i ? '' : original.slice(0, 4000),
            requestId: operation(key),
          });
          if (r.message.status === 'FAILED') attempts.current.delete(key);
          if (!['ENQUEUED', 'SENT', 'DELIVERED', 'READ'].includes(r.message.status)) throw new Error(waResult(r));
          based = r.message.id;
          feedback = waResult(r);
          completed++;
        }
      }
      tell(feedback);
    } catch (e) {
      fail((completed ? '前 ' + completed + ' 份已提交，请只核对剩余内容。' : '') + explain(e));
    } finally {
      if (completed && p.edits.current === snapshot.edit) {
        p.update({ ...emptyDraft, attachments: draft.attachments.slice(completed) }, true);
        await p.flush();
      }
      if (mounted.current) {
        confirmSend(undefined);
        wait('');
        changed();
        composer.setBig(false);
      }
      sending.current = false;
    }
  }
  const ai = { actorId, scope, zone: timezone, admin, controller: p };
  const saveLabel = p.conflict
    ? '版本冲突'
    : p.saveError
      ? '未保存'
      : p.saving
        ? '保存中'
        : p.dirty
          ? '待保存'
          : info
            ? '已同步'
            : '读取中';
  return (
    <div
      className={'mi-composer' + (composer.big ? ' mi-enlarged' : '')}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing && (panel || assist || repliesOpen || composer.big)) {
          e.preventDefault();
          onClose();
          composer.setBig(false);
        }
      }}
    >
      {assist && (
        <AssistPanel
          key={assist.requestId}
          {...ai}
          selection={assist}
          locate={locate}
          changed={changed}
          close={onClose}
          onInserted={() => {
            setTranslation(assist.mode === 'translate' ? { ...assist, counter: p.edits.current } : undefined);
            onClose();
            composer.input.current?.focus();
          }}
          onHealth={() => open('health')}
        />
      )}
      {panel === 'health' && <ServiceStatus admin={admin} zone={timezone} onClose={() => open('')} />}
      {repliesOpen && (
        <QuickRepliesPanel
          ref={replies}
          customerId={scope.audience === 'DM' ? customerId || undefined : undefined}
          preferred={info?.preference.language || info?.preference.suggested}
          query={slash && !closeSlash ? slash[1] : null}
          canChat={!blocked}
          onClose={onClose}
          onPick={(r) => {
            if (!info) return false;
            if (isPublic && unsafePublicText(r.text)) {
              fail(unsafePublicText(r.text));
              onClose();
              return false;
            }
            const prior = slash ? '' : p.value.current.text;
            if (prior.trim() && !confirm('常用回复将替换输入框，原稿可以还原。继续？')) return false;
            p.update({ ...p.value.current, text: r.text, kind: 'quick', original: prior || r.zh });
            onClose();
            composer.input.current?.focus();
            if (r.missing) tell('客户语言版本缺失，已填入可用版本，请核对。');
            return true;
          }}
        />
      )}
      {panel === 'templates' && wa && (
        <TemplatePicker
          thread={wa}
          disabled={!canTemplate}
          onUseDraft={fillReply}
          close={onClose}
          changed={(msg) => {
            tell(msg);
            changed();
          }}
        />
      )}
      {panel === 'materials' && wa && (
        <MaterialsPanel
          draftTarget={{ actorId, scope }}
          customerId={wa.customer.id}
          timezone={timezone}
          canChat={!blocked}
          onClose={onClose}
          onAttach={(items: PrivateRoom['attachments']) => {
            if (mounted.current) p.attach(items);
          }}
        />
      )}
      {panel === 'experiment' && wa && (
        <div className="mi-tool-panel">
          <header>
            <strong>破冰话术与触达实验</strong>
            <button aria-label="关闭话术" onClick={onClose}>
              <X size={16} />
            </button>
          </header>
          <OutreachBar
            view={outreach}
            timezone={timezone}
            canTemplate={canTemplate}
            onUseDraft={fillReply}
            onUseTemplate={() => switchPanel('templates')}
          />
          {outreach ? (
            <OutreachProfile
              view={outreach}
              customerId={wa.customer.id}
              onChanged={() => {
                void reloadOutreach();
                changed();
              }}
            />
          ) : (
            <p>
              暂未取得可用话术 <button onClick={() => void reloadOutreach()}>重新读取</button>
            </p>
          )}
          <Link href="/outreach/library">管理破冰话术</Link>
        </div>
      )}
      {panel === 'more' && (
        <div className="mi-tool-panel mi-options">
          <header>
            <strong>更多操作</strong>
            <button aria-label="关闭更多操作" onClick={onClose}>
              <X size={15} />
            </button>
          </header>
          {wa && (
            <>
              <button disabled={!canTemplate || !!busy} onClick={() => switchPanel('templates')}>已审核模板</button>
              <button onClick={() => switchPanel('experiment')}>破冰实验与轮换</button>
              <button disabled={!wa.activeRoom || draft.attachments.length >= 6} onClick={() => file.current?.click()}>
                <Paperclip size={15} />
                上传附件
              </button>
              {!wa.activeRoom && <small>确定历史记录和实时会话归属后可加附件。</small>}
            </>
          )}
          {customerId && <Link href={'/products/quotes/new?customerId=' + encodeURIComponent(customerId)}>新建报价</Link>}
          <Link href="/messages/replies">管理常用回复</Link>
          <button onClick={() => switchPanel('health')}>翻译与模型状态</button>
          <button
            onClick={() => {
              onClose();
              composer.setBig(!composer.big);
            }}
          >
            {composer.big ? <Minimize2 size={15} /> : <Maximize2 size={15} />}调整输入框
          </button>
        </div>
      )}
      <ComposerHandle dragging={composer.dragging} handle={composer.handle} />
      <div className="mi-toolbar" role="group" aria-label="撰写工具">
        <button disabled={!info || !!busy} aria-pressed={repliesOpen} onClick={() => switchPanel('replies')}>
          <BookOpen size={14} />
          常用回复
        </button>
        <button disabled={!p.readyToSend || !!busy} onClick={() => begin('suggest')}>
          <Sparkles size={14} />
          {wa && !info?.latest ? '首联建议' : '推荐回复'}
        </button>
        <button disabled={!p.readyToSend || !!busy} onClick={() => begin('translate')}>
          <Languages size={14} />
          翻译
        </button>
        <button disabled={!p.readyToSend || !!busy} onClick={() => begin('polish')}>
          <Wand2 size={14} />
          优化
        </button>
        {wa?.activeRoom ? (
          <button disabled={!info || !!busy} title="从资料库选择图片和文件加入草稿" aria-expanded={panel === 'materials'} onClick={() => switchPanel('materials')}>
            <FolderOpen size={14} />
            资料库
          </button>
        ) : (
          <Link href="/products/materials" title="查看资料库，不会自动发送">
            <FolderOpen size={14} />
            资料库
          </Link>
        )}
        <button disabled={!!busy} aria-label="更多撰写工具" aria-expanded={panel === 'more'} onClick={() => switchPanel('more')}>
          <Ellipsis size={18} />
        </button>
        {wa && (
          <input
            hidden
            ref={file}
            type="file"
            accept={accept}
            onChange={(e) => {
              onClose();
              void upload(e.target.files?.[0]);
            }}
          />
        )}
      </div>
      <div className="mi-issues">
        {info && p.stale && (
          <div className="mi-alert">
            有新消息或身份变更。<button disabled={!!busy} onClick={p.acknowledge}>已核对，保留本稿</button>
          </div>
        )}
        {p.error && (
          <div className="mi-alert" role="alert">
            {p.error} <button onClick={p.reload}>重新读取</button>
          </div>
        )}
        {p.saveError && (
          <div className="mi-alert" role="alert">
            {p.saveError}{' '}
            <button onClick={p.conflict ? p.restore : () => void p.flush()}>{p.conflict ? '载入新版本' : '重试保存'}</button>
          </div>
        )}
        {(error || invalid) && (
          <p className="mi-issue" role="alert">
            {error || invalid}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        {missingFiles && <p className="mi-issue">附件已失效，请移除并重新选择。</p>}
        {fileRows.map((f, i) => (
          <div className="mi-file" key={draft.attachments[i]}>
            {f ? (
              <a href={'/api/whatsapp/media/' + encodeURIComponent(f.id)} target="_blank" rel="noreferrer">
                {f.fileName} · {fileSize(f.size)}
              </a>
            ) : (
              '失效文件'
            )}
            <button
              aria-label="移除附件"
              disabled={!!busy}
              onClick={() => p.update({ ...draft, attachments: draft.attachments.filter((_, idx) => i !== idx) })}
            >
              <X size={14} />
            </button>
          </div>
        ))}
        {original && (
          <div className="mi-restore">
            <details>
              <summary>原稿</summary>
              <p dir="auto">{original}</p>
            </details>
            {applied && !assist && !busy && p.readyToSend && (
              <>
                <button onClick={() => revisitTranslation(applied, 'back')}>中文回译</button>
                <button onClick={() => revisitTranslation(applied, 'translate')}>换一版</button>
              </>
            )}
            <button
              disabled={!!busy}
              onClick={() => {
                onClose();
                p.update({ ...draft, text: original, kind: 'manual', original: '' });
                composer.input.current?.focus();
              }}
            >
              <Undo2 size={13} />
              还原
            </button>
            <Difference source={original} text={text} />
          </div>
        )}
      </div>
      <textarea
        ref={composer.input}
        dir="auto"
        aria-label={audienceLabel[scope.audience] + '草稿'}
        disabled={!info || !!busy}
        maxLength={limit}
        value={text}
        placeholder={
          isPublic
            ? '公开可见，请勿填写电话、价格或地址…'
            : scope.audience === 'INVITE'
              ? '仅此访客可见，发出前需要核实邀请资格…'
              : '写消息，输入 / 快速查找常用回复'
        }
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onChange={(e) => {
          p.update({ ...draft, text: e.target.value, kind: 'manual' });
          fail('');
          tell('');
          disableSlash(false);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || composing.current || e.keyCode === 229) return;
          if (repliesOpen && replies.current?.key(e)) {
            e.preventDefault();
            return;
          }
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            if (!e.repeat) submit();
          }
        }}
      />
      <div className="mi-compose-foot">
        <div className="mi-compose-status">
          <span>
            {audienceLabel[scope.audience]} · {saveLabel}
          </span>
          <span title={blocked || undefined}>
            {blocked || (choosingText ? '选用或关闭建议后可发送' : wa ? '窗口内推荐普通回复，可编辑后发送' : direct ? '点击直接发送' : '手动核对后发送')}
          </span>
        </div>
        {wa && canTemplate && blocked ? (
          <button className="mi-primary" disabled={wa.sending.optedOut || !!busy} onClick={() => switchPanel('templates')}>
            选择模板
          </button>
        ) : (
          <button
            className="mi-primary"
            aria-label={direct ? '回复私信' : '核对并发送'}
            title={blocked || invalid || (direct ? '直接发送' : '核对并发送') + '（Ctrl / ⌘ Enter）'}
            disabled={!canSubmit}
            onClick={submit}
          >
            <Send size={15} />
            {busy === 'send'
              ? '提交中'
              : isPublic
                ? '公开回复评论'
                : scope.audience === 'INVITE'
                  ? '发送一次私下邀请'
                  : '回复私信'}
          </button>
        )}
      </div>
      <Dialog
        open={!direct && !!review}
        title={'核对' + audienceLabel[scope.audience]}
        onClose={() => {
          if (!busy) confirmSend(undefined);
        }}
        className="mi-dialog"
      >
        <div className="mi-form">
          <p>发送身份　{social?.assetName}</p>
          <p>接收人　{social?.name}</p>
          <strong>{isPublic ? '所有可查看原帖的人均可看到' : '私下邀请 · 只能发送一次'}</strong>
          {original && <p className="mi-original">原稿　{original}</p>}
          <strong>将发送内容</strong>
          <p dir="auto" className="mi-original">
            {text}
          </p>
          <Difference source={original} text={text} />
          <p>请确认型号、数量、币种、运费、税费、交货条件和交期均已经核实。</p>
          {(blocked || review?.stamp !== context || review?.edit !== edits) && (
            <p role="alert">{blocked || '会话已更新，请返回核对。'}</p>
          )}
          <button
            className="mi-primary"
            disabled={!canSubmit || review?.stamp !== context || review?.edit !== edits}
            onClick={() => review && void send(review)}
          >
            {busy ? '正在提交…' : '确认发送'}
          </button>
        </div>
      </Dialog>
    </div>
  );
}
