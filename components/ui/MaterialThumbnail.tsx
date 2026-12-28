'use client';
import Image from 'next/image';
import { useState } from 'react';
import { materialFileHref, materialIsImage } from '@/lib/sales-materials';

type FileInfo = { id: string; updatedAt: string; mimeType: string; fileName: string };

export function MaterialThumbnail({ file }: { file: FileInfo }) {
  const [failed, setFailed] = useState('');
  const src = materialFileHref(file);
  const ext = file.mimeType === 'application/pdf' ? 'PDF' : file.fileName.match(/\.([a-z0-9]{1,5})$/i)?.[1].toUpperCase();
  // Fetch from the signed-in user's session. Never send private documents through the shared image cache.
  return materialIsImage(file.mimeType) && failed !== src ? (
    <Image src={src} unoptimized width={44} height={44} loading="lazy" alt="" onError={() => setFailed(src)}
      style={{ width: 44, height: 44, flex: 'none', objectFit: 'contain', borderRadius: 7, border: '1px solid var(--mu-line, #e4e5ee)' }} />
  ) : (
    <b className="bos-chat-file-badge" aria-hidden="true">{ext || 'FILE'}</b>
  );
}
