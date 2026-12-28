// 报告原件 PDF 辅助：本地选取时先检查大小与头尾，再原样读成 data:application/pdf;base64,。
// 不做图片压缩或改写，保存后由后端转存为 /files/...pdf。
export const PDF_MAX_BYTES = 20 * 1024 * 1024;

const PDF_DATA_PREFIX = 'data:application/pdf;base64,';

export function isPdfFileObject(file: File): boolean {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
}

function formatMiB(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(1);
}

export async function readPdfOriginal(file: File): Promise<string> {
  if (file.size > PDF_MAX_BYTES) {
    throw new Error(`单个 PDF 不能超过 20 MiB（当前 ${formatMiB(file.size)} MiB）`);
  }
  if (file.size < 8) {
    throw new Error('不是有效的 PDF 文件');
  }
  const head = await file.slice(0, 1024).text();
  if (!head.startsWith('%PDF-')) {
    throw new Error('不是有效的 PDF：文件头缺少 %PDF-');
  }
  const tail = await file.slice(Math.max(0, file.size - 2048)).text();
  if (!/%%EOF[\s\0]*$/.test(tail)) {
    throw new Error('不是有效的 PDF：文件尾缺少 %%EOF');
  }
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('读取 PDF 失败'));
    reader.readAsDataURL(file);
  });
  const comma = data.indexOf(',');
  if (comma < 0) throw new Error('读取 PDF 失败');
  return PDF_DATA_PREFIX + data.slice(comma + 1);
}
