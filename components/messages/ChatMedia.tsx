'use client';
import { Check, CheckCheck, Clock3 } from 'lucide-react';
import type { ChatMessage } from './types';
const MEDIA_TYPES = new Set(['IMAGE', 'VIDEO', 'AUDIO', 'VOICE', 'DOCUMENT', 'FILE', 'STICKER']);

/** Placeholder bodies such as "[IMAGE]" or the file name are not shown when the file itself is displayed; without a file they are all there is. */
export function visibleText(message: ChatMessage) {
  if (message.messageType === 'UNSUPPORTED') return '[消息正文不可用，请在 WhatsApp 查看]';
  const text = message.content.trim();
  if (!MEDIA_TYPES.has(message.messageType.toUpperCase()) || !(message.mediaHref || message.attachmentMetadata))
    return message.content;
  if (/^\[[^\]]*\]$/.test(text) || (message.fileName && (text === message.fileName || text === `[文件] ${message.fileName}`)))
    return '';
  return message.content;
}

export function Status({ status }: { status: string }) {
  const s = status.toUpperCase();
  if (s === 'PENDING') return <Clock3 size={14} className="bos-chat-tick" role="img" aria-label="发送中" />;
  if (s === 'ENQUEUED') return <span className="bos-chat-tick">排队中 · 等待回执</span>;
  if (s === 'SENT') return <Check size={15} className="bos-chat-tick" role="img" aria-label="已发送" />;
  if (s === 'DELIVERED') return <CheckCheck size={15} className="bos-chat-tick" role="img" aria-label="已送达" />;
  if (s === 'READ') return <CheckCheck size={15} className="bos-chat-tick is-read" role="img" aria-label="已读" />;
  if (s === 'FAILED') return <span className="is-error">发送失败</span>;
  if (s === 'UNKNOWN') return <span className="is-error">结果未知，请核对后再发</span>;
  return null;
}

export function Media({
  message,
  broken,
  onBroken,
  onLoad,
}: {
  message: ChatMessage;
  broken: boolean;
  onBroken: () => void;
  onLoad: () => void;
}) {
  const type = message.messageType.toUpperCase(),
    mime = message.mimeType || '';
  if (!message.mediaHref) {
    if (!message.attachmentMetadata) return null;
    let files: { fileName?: string; kind?: string }[] = [];
    try {
      files = JSON.parse(message.attachmentMetadata);
    } catch {
      return null;
    }
    return Array.isArray(files) ? (
      <>
        {files.map((file, index) => (
          <span key={index} className="bos-chat-media-missing">
            {file.fileName || file.kind || '历史附件'} · 仅留存文件信息
          </span>
        ))}
      </>
    ) : null;
  }
  if (broken) return <span className="bos-chat-media-missing">文件已过期或无法下载，请在手机 WhatsApp 中查看</span>;
  const href = message.mediaHref;
  if (
    type === 'IMAGE' ||
    type === 'STICKER' ||
    (/^image\/(jpeg|png|webp|gif)/.test(mime) && !['DOCUMENT', 'FILE'].includes(type))
  )
    // Authenticated media from our own API: next/image would proxy it without the session cookie.
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          className="bos-chat-media"
          src={href}
          alt={message.fileName || '图片'}
          loading="lazy"
          onError={onBroken}
          onLoad={onLoad}
        />
      </a>
    );
  if (type === 'VIDEO' || mime.startsWith('video/'))
    return (
      <video className="bos-chat-media" src={href} controls preload="metadata" onError={onBroken} onLoadedMetadata={onLoad} />
    );
  if (type === 'AUDIO' || type === 'VOICE' || mime.startsWith('audio/'))
    return (
      <>
        <audio className="bos-chat-media" src={href} controls preload="none" onError={onBroken} />
        <a className="bos-chat-link" href={href} download>
          下载语音
        </a>
      </>
    );
  const ext = (message.fileName?.split('.').pop() || 'FILE').slice(0, 4).toUpperCase();
  return (
    <a className="bos-chat-file" href={href} target="_blank" rel="noreferrer">
      <b>{ext}</b>
      <span>
        <strong>{message.fileName || '文件'}</strong>
        <small>{mime || '文件'} · 点击查看</small>
      </span>
    </a>
  );
}
