'use client';
import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** 报价单按原宽度导出。只在预览框里等比缩小，打印样式仍以原始纸张为准。 */
export const QUOTE_DOC_WIDTH = 1000;

export function ScaledPreview({ children, label }: { children: ReactNode; label: string }) {
  const outer = useRef<HTMLDivElement>(null);
  const available = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const frame = outer.current;
    const width = available.current;
    const paper = inner.current;
    if (!frame || !width || !paper) return;
    const update = () => {
      if (!width.clientWidth || !paper.offsetHeight) return;
      const scale = Math.min(1, width.clientWidth / QUOTE_DOC_WIDTH);
      const border = frame.offsetHeight - frame.clientHeight;
      // Apply both dimensions in the same pre-paint callback. React state updates
      // from ResizeObserver can arrive a frame after fonts or line items reflow.
      paper.style.transform = `scale(${scale})`;
      frame.style.height = `${Math.ceil((paper.offsetHeight + 0.5) * scale) + border}px`;
    };
    const observer = new ResizeObserver(update);
    // The zero-height width gauge does not resize when we update frame height.
    observer.observe(width);
    observer.observe(paper);
    update();
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={outer} className="bos-quote-scale" role="region" aria-label={label}>
      <div ref={available} aria-hidden="true" style={{ height: 0 }} />
      <div ref={inner} className="bos-quote-scale-inner" style={{ width: QUOTE_DOC_WIDTH }}>
        {children}
      </div>
    </div>
  );
}
