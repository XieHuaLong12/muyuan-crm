import type { Thread } from './types';

type ReplyThread = Pick<Thread, 'activeRoom' | 'archive'> & {
  window: Pick<Thread['window'], 'status' | 'expiresAt'>;
  sending: Pick<Thread['sending'], 'optedOut' | 'reason' | 'configured' | 'businessKey' | 'templates'>;
};

// Never infer a service window from an outbound message, a form or another business number.
export function waWindowOpen(thread: ReplyThread, now = Date.now()) {
  return !!thread.activeRoom && !thread.archive && thread.window.status === 'OPEN' &&
    Date.parse(thread.window.expiresAt || '') > now;
}

export function waReplyPolicy(thread: ReplyThread, offline: boolean, now = Date.now()) {
  const { sending } = thread;
  const denied = offline ? '连接中断，需重新加载核对'
    : sending.optedOut ? '客户已明确退订'
    : sending.reason || (thread.archive ? '历史消息仅供查看'
      : !sending.configured || !sending.businessKey ? '请先选择已连接的业务号' : '');
  const open = waWindowOpen(thread, now);
  const canTemplate = !denied && sending.templates;
  return {
    open,
    canTemplate,
    blocked: denied || (open ? '' : canTemplate
      ? '暂无有效窗口，请选择已审核模板'
      : '暂无有效窗口，当前通道不支持审核模板'),
  };
}
