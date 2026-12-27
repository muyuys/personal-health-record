// 图片压缩：对齐旧 js/app.modal.js:581 shrinkImage（长边压到 1500px，jpeg 0.75）。
function readAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

export interface ShrinkOptions {
  maxEdge?: number;   // 长边上限 px，默认 1500
  quality?: number;   // JPEG 质量，默认 0.75
  maxLength?: number; // dataURL 长度上限，超出再降一档质量，默认 900000
}

// 各入口统一预设：拍餐要速度（1024 够识别食物）；报告/检验单要看清小字（保留 1600）。
export const IMAGE_PRESETS: Record<'meal' | 'report', ShrinkOptions> = {
  meal: { maxEdge: 1024, quality: 0.8, maxLength: 420000 },
  report: { maxEdge: 1600, quality: 0.82, maxLength: 700000 },
};

async function compressDataUrl(raw: string, opts: ShrinkOptions): Promise<string> {
  const maxEdge = opts.maxEdge ?? 1500;
  const quality = opts.quality ?? 0.75;
  const maxLength = opts.maxLength ?? 900000;
  if (!/^data:image\//.test(raw)) throw new Error('type');
  const img = await loadImg(raw);
  const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
  if (scale === 1 && raw.length < Math.min(420000, maxLength)) return raw;
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(img.width * scale));
  cv.height = Math.max(1, Math.round(img.height * scale));
  const ctx = cv.getContext('2d');
  if (!ctx) return raw;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.drawImage(img, 0, 0, cv.width, cv.height);
  let out = cv.toDataURL('image/jpeg', quality);
  if (out.length > maxLength) out = cv.toDataURL('image/jpeg', Math.max(0.5, quality - 0.15));
  return out;
}

export async function shrinkImage(file: File, opts: ShrinkOptions = {}): Promise<string> {
  const raw = await readAsDataURL(file);
  return compressDataUrl(raw, opts);
}

/** 压缩已有 dataURL（如从 /files/ 取回的旧原件）；无法解码时原样返回。 */
export async function shrinkDataUrl(raw: string, opts: ShrinkOptions = {}): Promise<string> {
  try {
    return await compressDataUrl(raw, opts);
  } catch {
    return raw;
  }
}
