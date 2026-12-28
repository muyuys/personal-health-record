// 报告原件类型判断：只做纯字符串判断，不发起网络请求。
export function isPdfFile(src: string): boolean {
  const s = String(src || '').trim();
  if (!s) return false;
  if (/^data:application\/pdf(?:[;,]|$)/i.test(s)) return true;
  // 去掉查询串和 hash 后再看扩展名，兼容 /files/xxx.pdf?v=... 这类地址
  const path = s.replace(/[?#].*$/, '');
  return /\.pdf$/i.test(path);
}
