import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface TipContent {
  key: string;
  x: number;
  y: number;
  title: string;
  text: string | null;
  meta: string | null;
}

/** Distance from the pointer and from the edges of the screen (px) */
const OFFSET = 14;
const EDGE = 8;

/**
 * The whole title of a line or a step, with its description, next to the pointer (mouse only:
 * on touch screens the sheet of the step shows everything). It appears after a short delay so it
 * never gets in the way while the pointer just passes by.
 */
export function HoverTip({ tip }: { tip: TipContent }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: tip.x + OFFSET, top: tip.y + OFFSET });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    let left = tip.x + OFFSET;
    let top = tip.y + OFFSET;
    if (left + r.width > window.innerWidth - EDGE) left = Math.max(EDGE, tip.x - OFFSET - r.width);
    if (top + r.height > window.innerHeight - EDGE) top = Math.max(EDGE, tip.y - OFFSET - r.height);
    setPos({ left, top });
  }, [tip.x, tip.y, tip.key]);

  return createPortal(
    <div ref={ref} key={tip.key} className="hover-tip" role="tooltip" style={{ left: pos.left, top: pos.top }}>
      {tip.meta && <p className="hover-tip-meta">{tip.meta}</p>}
      <p className="hover-tip-title">{tip.title}</p>
      {tip.text && <p className="hover-tip-text">{tip.text}</p>}
    </div>,
    document.body,
  );
}
