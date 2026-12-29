'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { foldMetrics } from './template-fold';
import styles from './TemplateFoldPreview.module.css';

const lineHeight = 21;

export function TemplateFoldPreview({ text, limit }: { text: string; limit: number }) {
  const body = useRef<HTMLDivElement>(null);
  const region = useId();
  const [height, setHeight] = useState(0);
  const [open, setOpen] = useState(false);
  const { lines, folded } = foldMetrics(height, lineHeight, limit);

  useEffect(() => {
    const element = body.current;
    if (!element) return;
    const measure = () => setHeight(element.offsetHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);

  return (
    <section className={styles.preview} aria-label="手机折叠预览">
      <div className={styles.heading}>
        <Smartphone size={15} aria-hidden />
        手机预览 · 约显示前 {limit} 行
        {folded && <strong>预计折叠 {lines - limit} 行</strong>}
      </div>
      <div className={styles.bubble}>
        <div id={region} style={{ maxHeight: folded && !open ? limit * lineHeight : undefined, overflow: 'hidden' }}>
          <div ref={body} dir="auto" style={{ lineHeight: lineHeight + 'px' }}>
            {text}
          </div>
        </div>
        {folded && (
          <button type="button" aria-controls={region} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? '收起正文' : '阅读更多'}
          </button>
        )}
      </div>
      <small>
        {folded && '建议把关键问题放在前两行。'}实际显示会随屏幕宽度和字号变化。
      </small>
    </section>
  );
}
