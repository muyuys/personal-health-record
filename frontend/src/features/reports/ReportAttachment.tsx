// 报告原件缩略图：图片直接显示缩略图；PDF 仅按需渲染首屏，点击可本机放大预览。
// src 传原始存储路径（/files/... 或 data URI），组件内部再换取可访问地址，禁止外部 URL。
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { attachmentUrl } from '../../api/profile';
import { isPdfFile } from './reportFiles';
import { pdfPage } from './pdfPages';

interface Props {
  src: string;
  alt?: string;
  size?: number;
}

// 只把本机可访问的原件交给浏览器：/files/ 路径或图片 data URI 走 attachmentUrl；
// PDF data URI 不是图片，attachmentUrl 不认，但仍限定为 application/pdf 内联数据。
function resolveSource(src: string): string | undefined {
  const s = String(src || '').trim();
  if (!s) return undefined;
  if (/^data:application\/pdf(?:[;,]|$)/i.test(s)) return s;
  return attachmentUrl(s);
}

export function ReportAttachment({ src, alt, size }: Props) {
  const resolved = resolveSource(src);
  const pdf = !!resolved && isPdfFile(src);
  const label = alt || '报告原件';

  // 状态都按原件地址归属，切换 src 后旧结果自动失效，不会闪回上一份原件
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const [visibleFor, setVisibleFor] = useState<string | null>(null);
  const [pdfRender, setPdfRender] = useState<{ src: string; image?: string; error?: boolean } | null>(null);
  const [previewFor, setPreviewFor] = useState<string | null>(null);
  const holdRef = useRef<HTMLSpanElement | null>(null);

  const failed = !!resolved && failedFor === resolved;
  const cur = resolved && pdfRender && pdfRender.src === resolved ? pdfRender : null;
  const pdfImage = cur?.image ?? null;
  const pdfError = !!cur?.error;

  // PDF 不预先下载：占位进入视口附近后才解析第一页
  useEffect(() => {
    if (!pdf || !resolved || visibleFor === resolved || cur) return;
    const el = holdRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisibleFor(resolved);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleFor(resolved);
          io.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [pdf, resolved, visibleFor, cur]);

  // 仅渲染第 1 页，绝不遍历全部页面
  useEffect(() => {
    if (!pdf || !resolved || visibleFor !== resolved || cur) return;
    let alive = true;
    pdfPage(resolved, 1)
      .then((r) => {
        if (alive) setPdfRender({ src: resolved, image: r.image });
      })
      .catch(() => {
        if (alive) setPdfRender({ src: resolved, error: true });
      });
    return () => {
      alive = false;
    };
  }, [pdf, resolved, visibleFor, cur]);

  const previewOpen = !!resolved && previewFor === resolved;
  useEffect(() => {
    if (!previewOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewFor(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewOpen]);

  const boxStyle: CSSProperties | undefined = size
    ? {
        width: size,
        height: size,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        boxSizing: 'border-box',
        padding: 2,
        borderRadius: 'var(--r-sm)',
        border: '1px solid var(--line)',
        background: 'var(--bg-sunken)',
        color: 'var(--ink-4)',
        fontSize: size >= 56 ? 11 : 9,
        lineHeight: 1.25,
        textAlign: 'center',
        overflow: 'hidden',
      }
    : undefined;
  const imgStyle: CSSProperties = size
    ? {
        width: size,
        height: size,
        objectFit: 'cover',
        objectPosition: 'top',
        display: 'block',
        borderRadius: 'var(--r-sm)',
        border: '1px solid var(--line)',
        background: '#fff',
        cursor: 'zoom-in',
      }
    : {
        width: '100%',
        height: '100%',
        objectFit: 'cover',
        objectPosition: 'top',
        display: 'block',
        cursor: 'zoom-in',
      };

  const hint = (text: string, title: string) => (
    <span title={title} aria-label={title} style={boxStyle}>
      {text}
    </span>
  );

  const previewSrc = pdf ? pdfImage : failed ? null : resolved;
  const openPreview = (e: MouseEvent) => {
    // 缩略图可能嵌在整行按钮里：只做本机预览，不触发外层跳转
    e.preventDefault();
    e.stopPropagation();
    if (!resolved || !previewSrc) return;
    setPreviewFor(resolved);
  };

  const previewEl = previewOpen && previewSrc
    ? createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${label}预览`}
          onClick={(e) => {
            e.stopPropagation();
            setPreviewFor(null);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            background: 'rgba(0, 0, 0, 0.72)',
          }}
        >
          <img
            src={previewSrc}
            alt={label}
            draggable={false}
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: '92vw',
              maxHeight: '88vh',
              objectFit: 'contain',
              borderRadius: 'var(--r-sm)',
              background: '#fff',
              boxShadow: '0 12px 40px rgba(0, 0, 0, 0.35)',
            }}
          />
          <button
            type="button"
            aria-label="关闭预览"
            onClick={(e) => {
              e.stopPropagation();
              setPreviewFor(null);
            }}
            style={{
              position: 'fixed',
              top: 16,
              right: 16,
              padding: '6px 12px',
              borderRadius: 'var(--r-sm)',
              border: '1px solid rgba(255, 255, 255, 0.45)',
              background: 'rgba(0, 0, 0, 0.45)',
              color: '#fff',
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            关闭
          </button>
        </div>,
        document.body,
      )
    : null;

  if (!resolved) return hint('原件失效', '原件不存在、已失效或链接不受支持');

  if (!pdf) {
    if (failed) return hint('原件失效', '原件图片无法加载');
    return (
      <>
        <img
          src={resolved}
          alt={label}
          loading="lazy"
          decoding="async"
          draggable={false}
          style={imgStyle}
          onClick={openPreview}
          onError={() => setFailedFor(resolved)}
        />
        {previewEl}
      </>
    );
  }

  if (pdfError) return hint('原件失效', 'PDF 原件无法加载');
  if (!pdfImage) {
    return (
      <span ref={holdRef} title="PDF 原件" style={boxStyle}>
        {visibleFor === resolved ? '加载中' : 'PDF'}
      </span>
    );
  }
  return (
    <>
      <img src={pdfImage} alt={label} draggable={false} style={imgStyle} onClick={openPreview} />
      {previewEl}
    </>
  );
}
