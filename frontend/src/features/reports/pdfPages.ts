// 本机浏览器内解析 PDF 并渲染指定页，不上传原件、不访问外部地址。
// @ts-ignore Vite 的 ?url 资源导入（项目未引入 vite/client 类型）
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

const MAX_WIDTH = 1200;
const MAX_HEIGHT = 1600;
const MAX_SCALE = 2;
const JPEG_QUALITY = 0.82;

let workerReady = false;

async function loadPdfjs() {
  // 动态加载，避免首屏把 pdfjs 打进主包
  const pdfjs = await import('pdfjs-dist');
  if (!workerReady) {
    // 使用随包打包的本地 worker，不走 CDN
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
    workerReady = true;
  }
  return pdfjs;
}

// PDF data URI 直接解成字节，避免把 data: 地址交给 fetch
function dataUriToBytes(src: string): Uint8Array | null {
  const m = /^data:application\/pdf((?:;[^,]*)?),(.*)$/is.exec(src);
  if (!m) return null;
  const meta = m[1] || '';
  const body = m[2] || '';
  if (/;base64(?:;|$)/i.test(meta)) {
    const bin = atob(body.replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new TextEncoder().encode(decodeURIComponent(body));
}

// 只接受同源 /files/ 下的本地路径，拒绝外部 URL
function localPdfUrl(src: string): string | null {
  if (typeof location === 'undefined') return null;
  try {
    const url = new URL(src, location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith('/files/')) return null;
    return url.pathname + url.search;
  } catch {
    return null;
  }
}

export async function pdfPage(src: string, page: number): Promise<{ image: string; pages: number }> {
  const raw = String(src || '').trim();
  if (!raw) throw new Error('缺少 PDF 原件');
  if (!Number.isInteger(page) || page < 1) throw new Error('页码无效');
  const data = dataUriToBytes(raw);
  const url = data ? null : localPdfUrl(raw);
  if (!data && !url) throw new Error('仅支持本地 PDF 原件');

  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument(
    data ? { data, isEvalSupported: false } : { url: url!, isEvalSupported: false },
  );
  try {
    const doc = await task.promise;
    try {
      const pages = doc.numPages;
      if (page > pages) throw new Error('页码超出范围');
      const pdfPageObj = await doc.getPage(page);
      let canvas: HTMLCanvasElement | null = document.createElement('canvas');
      try {
        const base = pdfPageObj.getViewport({ scale: 1 });
        if (!(base.width > 0) || !(base.height > 0)) throw new Error('PDF 页面尺寸异常');
        const scale = Math.min(MAX_WIDTH / base.width, MAX_HEIGHT / base.height, MAX_SCALE);
        const viewport = pdfPageObj.getViewport({ scale });
        const width = Math.max(1, Math.floor(viewport.width));
        const height = Math.max(1, Math.floor(viewport.height));
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('无法创建画布');
        // PDF 背景透明，先铺白底再导出 JPEG
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        await pdfPageObj.render({ canvasContext: ctx, viewport }).promise;
        const image = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
        return { image, pages };
      } finally {
        pdfPageObj.cleanup();
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
          canvas = null;
        }
      }
    } finally {
      await doc.cleanup().catch(() => undefined);
    }
  } finally {
    await task.destroy().catch(() => undefined);
  }
}
