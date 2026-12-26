'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/client';
import {
  emptyDraft,
  type ConversationDraft,
  type MessageScope,
  type PrivateRoom,
  type TranslationRow,
  type NoteRow,
} from '@/lib/inbox-context';
import { needsTranslation } from '@/lib/message-translation';
import { requestId } from './types';
import { explain, type DisplayMessage } from './RoomTypes';

// A short-lived promise is the only cross-component state. Payloads do not enter persistent
// browser storage. A quick A → B → A switch waits for A's outstanding save before reading it.
const writes = new Map<string, Promise<boolean>>();
const hasDraft = (d: ConversationDraft) => !!d.text || !!d.attachments.length;
type FileInfo = PrivateRoom['attachments'][number];
type Preferences = PrivateRoom['preference'];
export function usePrivateRoom(
  actorId: string,
  scope: MessageScope,
  messages: DisplayMessage[],
  revision: string,
  isolated: boolean,
) {
  const [info, setInfo] = useState<PrivateRoom>(),
    [error, fail] = useState(''),
    [retry, repeat] = useState(0);
  const [draft, setDraft] = useState<ConversationDraft>(emptyDraft),
    [files, setFiles] = useState<FileInfo[]>([]);
  const [dirty, mark] = useState(false),
    [saving, savingNow] = useState(false),
    [conflict, setConflict] = useState(false);
  const [stale, expire] = useState(false),
    [saveError, setSaveError] = useState('');
  const [translating, translateIds] = useState<string[]>([]),
    [translationError, translationFail] = useState('');
  const live = useRef(true),
    initialized = useRef(false),
    generation = useRef(0),
    version = useRef(0),
    saved = useRef(0),
    edits = useRef(0);
  const value = useRef<ConversationDraft>(emptyDraft),
    stamp = useRef(''),
    current = useRef(''),
    locked = useRef(false),
    savingPromise = useRef<Promise<boolean> | null>(null);
  const autoStarted = useRef(new Set<string>()),
    lastRead = useRef('');
  const [readyToSend, ready] = useState(false);
  const [changingLanguage, setChangingLanguage] = useState(false);
  const body = JSON.stringify({ actorId, scope });
  const ids = messages
    .slice(-300)
    .map((m) => m.id)
    .join(',');
  const call = useCallback(<T>(action: object) => api<T>('inbox/private', 'POST', { ...JSON.parse(body), action }), [body]);
  const report = useCallback((e: unknown) => {
    if (!live.current) return;
    if (e instanceof ApiError && [401, 403, 404].includes(e.status || 0)) {
      initialized.current = false;
      locked.current = true;
      value.current = emptyDraft;
      setDraft(emptyDraft);
      setFiles([]);
      setInfo(undefined);
    }
    fail(explain(e));
  }, []);
  // 发送方需立即获知保存时发现的过期状态，不能等待下一次渲染。
  const flush = useCallback((): Promise<boolean> => {
    if (savingPromise.current) return savingPromise.current;
    if (!initialized.current || locked.current) return Promise.resolve(false);
    if (edits.current === saved.current) return Promise.resolve(true);
    const task = (async () => {
      if (live.current) {
        savingNow(true);
        setSaveError('');
      }
      while (edits.current > saved.current && !locked.current) {
        const at = edits.current,
          payload = value.current,
          signature = stamp.current;
        try {
          const res = await fetch('/api/inbox/private', {
            method: 'POST',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...JSON.parse(body),
              action: { op: 'save', draft: payload, version: version.current, snapshot: signature },
            }),
          });
          const result = await res.json();
          if (!result.success) {
            if ([401, 403, 404].includes(res.status)) report(new ApiError(result.error, result.details, res.status));
            if (result.details?.code === 'CONFLICT') {
              locked.current = true;
              if (live.current) setConflict(true);
            }
            throw new Error(result.error || '保存草稿失败');
          }
          version.current = result.data.version;
          saved.current = at;
          if (live.current && at === edits.current) {
            mark(false);
            if (result.data.stale && hasDraft(payload)) {
              expire(true);
              return false;
            }
          }
        } catch (e) {
          if (live.current) setSaveError(explain(e));
          return false;
        }
      }
      return !locked.current && edits.current === saved.current;
    })().finally(() => {
      if (live.current) savingNow(false);
      savingPromise.current = null;
      if (writes.get(body) === task) writes.delete(body);
    });
    writes.set(body, task);
    savingPromise.current = task;
    return task;
  }, [body, report]);
  const update = useCallback((next: ConversationDraft, acknowledge = false) => {
    if (!initialized.current) return;
    if (!hasDraft(value.current) || acknowledge || !hasDraft(next)) {
      stamp.current = current.current;
      expire(false);
    }
    value.current = next;
    edits.current++;
    setDraft(next);
    mark(true);
  }, []);
  const acknowledge = useCallback(() => update(value.current, true), [update]);
  const attach = useCallback(
    (added: FileInfo[]) => {
      const ids = [...new Set([...value.current.attachments, ...added.map((a) => a.id)])];
      if (ids.length > 6) throw new Error('每份草稿最多放 6 个附件');
      setFiles((old) => [...old, ...added.filter((a) => !old.some((o) => o.id === a.id))]);
      update({ ...value.current, attachments: ids });
    },
    [update],
  );
  useEffect(() => {
    live.current = true;
    const onHide = () => {
      void flush();
    };
    const warn = (event: BeforeUnloadEvent) => {
      if (edits.current > saved.current && initialized.current) {
        void flush();
        event.preventDefault();
        event.returnValue = true;
      }
    };
    window.addEventListener('pagehide', onHide);
    window.addEventListener('beforeunload', warn);
    return () => {
      live.current = false;
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('beforeunload', warn);
      void flush();
    };
  }, [flush]);
  useEffect(() => {
    if (!dirty) return;
    const timer = setTimeout(() => void flush(), 320);
    return () => clearTimeout(timer);
  }, [draft, dirty, flush]);
  useEffect(() => {
    const turn = ++generation.current;
    let stopped = false;
    async function load() {
      try {
        await writes.get(body);
        if (stopped) return;
        const result = await call<PrivateRoom>({ op: 'load', ids: ids ? ids.split(',') : [] });
        if (stopped || generation.current !== turn) return;
        fail('');
        if (!initialized.current) {
          value.current = result.draft;
          stamp.current = result.stale ? '0'.repeat(64) : result.snapshot;
          initialized.current = true;
          locked.current = false;
          // 重新载入其他窗口的草稿后，旧的选区和翻译必须保持失效。
          saved.current = ++edits.current;
          setDraft(result.draft);
          setFiles(result.attachments);
          version.current = result.version;
          expire(result.stale);
        } else if (current.current !== result.snapshot) {
          if (hasDraft(value.current) && stamp.current !== result.snapshot) expire(true);
          else stamp.current = result.snapshot;
        }
        current.current = result.snapshot;
        setInfo(result);
        ready(true);
      } catch (e) {
        if (!stopped) report(e);
      }
    }
    ready(false);
    void load();
    return () => {
      stopped = true;
    };
  }, [ids, body, call, revision, retry, report]);
  const reload = useCallback(() => repeat((v) => v + 1), []);
  const restore = useCallback(() => {
    if (edits.current > saved.current && !confirm('要放弃本窗口尚未保存的文字，载入另一窗口的版本吗？')) return;
    initialized.current = false;
    setConflict(false);
    setSaveError('');
    mark(false);
    setInfo(undefined);
    reload();
  }, [reload]);
  const preference = useCallback(
    async (patch: Partial<Pick<Preferences, 'language' | 'autoTranslate'>>) => {
      if (patch.language !== undefined) setChangingLanguage(true);
      try {
        await call({ op: 'preference', ...patch });
        if (live.current) setInfo((old) => old && { ...old, preference: { ...old.preference, ...patch } });
      } catch (e) {
        report(e);
      } finally {
        if (patch.language !== undefined && live.current) setChangingLanguage(false);
      }
    },
    [call, report],
  );
  const annotate = useCallback(
    async (note: NoteRow) => {
      const result = await call<NoteRow>({
        op: 'annotate',
        messageId: note.id,
        version: note.version,
        note: note.note,
        starred: note.starred,
      });
      if (live.current) setInfo((old) => old && { ...old, notes: [...old.notes.filter((n) => n.id !== note.id), result] });
    },
    [call],
  );
  const translate = useCallback(
    async (id: string, automatic = false, retry = false) => {
      if (!current.current) return;
      translateIds((ids) => [...ids, id]);
      translationFail('');
      const snapshot = current.current;
      try {
        const result = await api<TranslationRow>('inbox/translation', 'POST', {
          ...JSON.parse(body),
          snapshot,
          requestId: requestId(),
          messageId: id,
          automatic,
          retry,
        });
        if (!live.current || current.current !== snapshot) return;
        setInfo((old) => old && { ...old, translations: [...old.translations.filter((t) => t.id !== id), result] });
        if (result.state === 'PENDING')
          setTimeout(() => {
            if (live.current) reload();
          }, 2000);
      } catch (e) {
        if (live.current && snapshot === current.current) translationFail(explain(e));
      } finally {
        if (live.current) translateIds((ids) => ids.filter((i) => i !== id));
      }
    },
    [body, reload],
  );
  useEffect(() => {
    if (!info?.preference.autoTranslate || isolated || !readyToSend || translating.length || translationError) return;
    // Only newly visible inbound text can enter the queue. Older pages loaded by search never
    // initiate bulk translations. Failed messages require an explicit retry.
    const msg = messages
      .slice(-10)
      .reverse()
      .find(
        (m) =>
          !m.deleted &&
          m.direction === 'INBOUND' &&
          needsTranslation(m) &&
          !autoStarted.current.has(m.id) &&
          !info.translations.some((t) => t.id === m.id),
      );
    if (!msg) return;
    autoStarted.current.add(msg.id);
    void translate(msg.id, true);
  }, [info, isolated, messages, readyToSend, translate, translating, translationError]);
  const markRead = useCallback(
    async (through: string) => {
      if (lastRead.current === through) return false;
      lastRead.current = through;
      try {
        await call({ op: 'read', through });
        return true;
      } catch (e) {
        lastRead.current = '';
        report(e);
        return false;
      }
    },
    [call, report],
  );
  return {
    info,
    current,
    readyToSend: readyToSend && !changingLanguage,
    changingLanguage,
    error,
    saveError,
    reload,
    restore,
    update,
    draft,
    dirty,
    stale,
    acknowledge,
    saving,
    conflict,
    flush,
    preference,
    translate,
    files,
    attach,
    annotate,
    translating,
    translationError,
    call,
    markRead,
    edits,
    value,
    saved,
  };
}
export type PrivateController = ReturnType<typeof usePrivateRoom>;
