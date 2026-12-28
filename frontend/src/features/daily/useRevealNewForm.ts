import { useCallback, useEffect, useRef } from 'react';

// 移动端顶部导航预留高度
const REVEAL_OFFSET = 80;
const REVEAL_FALLBACK_MS = 150;

/**
 * Task039：首次从「常用测量」进入时，把自动打开的新建表单滚到可见区顶部。
 * 只滚一次、不聚焦输入框（避免自动唤起键盘）；普通进入（active=false）不滚动。
 * 延迟到首帧之后并补一次兜底，避免父级路由的「滚动到页首」把表单顶出屏幕。
 */
export function useRevealNewForm<T extends HTMLElement>(active: boolean) {
  const elRef = useRef<T | null>(null);
  const doneRef = useRef(false);
  const setRef = useCallback((el: T | null) => {
    elRef.current = el;
  }, []);

  useEffect(() => {
    if (!active || doneRef.current) return;
    let cancelled = false;
    const reveal = () => {
      if (cancelled || doneRef.current) return;
      const el = elRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY - REVEAL_OFFSET;
      window.scrollTo({ top: Math.max(0, top), left: 0, behavior: 'auto' });
    };

    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      reveal();
      raf2 = window.requestAnimationFrame(reveal);
    });
    const timer = window.setTimeout(() => {
      reveal();
      doneRef.current = true;
    }, REVEAL_FALLBACK_MS);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      window.clearTimeout(timer);
    };
  }, [active]);

  return setRef;
}
