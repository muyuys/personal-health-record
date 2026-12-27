// =====================================================================
// Tools/build-docs.cjs — 统一的「Markdown → HTML」构建入口（task 019）
//
// 目的：一条命令重跑全部文档页面，消除 .md 与 .html 手工同步造成的漂移。
//
// 用法：
//   node Tools/build-docs.cjs                  # 构建工程文档，配置后也构建工作区文档
//   node Tools/build-docs.cjs --out=build_tmp  # 仅把工程文档写到暂存目录
//   node Tools/build-docs.cjs --check           # 只列出将处理的文件，不写盘、不跑子脚本
//
// 收敛关系：把原先分散的三个脚本收敛到这个入口——
//   - Tools/生成问题总表.cjs  从工作区数据库只读派生「健康问题总表」
//   - Tools/生成主题档案.cjs  补齐主题五段结构并计算「档案完整度」（幂等）
//   - Tools/生成HTML档案.cjs  通用 .md→.html 渲染；本脚本直接复用其 CSS 常量，
//                             保证所有页面样式单一来源、不会漂移
//
// 实现说明：为保持改动可逆，三个原脚本保留不动；build-docs 通过子进程依次调用
// 前两个（均为只读 / 幂等），再用统一模板把 docs 下全部 .md（及根 README.md）
// 重新渲染为 .html（强制覆盖，从而修复历史漂移）。
// =====================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { loadWorkspace } = require('./workspace_config.cjs');
const marked = require('./marked.cjs');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const CHECK = args.includes('--check');
const OUT = (args.find(a => a.startsWith('--out=')) || '').slice('--out='.length);
const OUT_ROOT = OUT ? path.resolve(OUT) : root;
const destOf = rel => path.join(OUT_ROOT, rel);

// --- 复用 生成HTML档案.cjs 的样式常量，避免两处 CSS 漂移 ---
function loadCss() {
  const src = fs.readFileSync(path.join(__dirname, '生成HTML档案.cjs'), 'utf8');
  const m = src.match(/const css = `([\s\S]*?)`;/);
  if (!m) throw new Error('未能从 Tools/生成HTML档案.cjs 读取样式常量 css');
  return m[1];
}
const CSS = loadCss();

// --- 与既有生成脚本完全一致的 markdown 链接改写（F:\Health\ 绝对路径 / .md→.html）---
let SRC_DIR = root;
marked.use({
  walkTokens(t) {
    if ((t.type === 'link' || t.type === 'image') && t.href) {
      let h = t.href.replace(/^F:\/Health\//i, path.relative(SRC_DIR, root).replace(/\\/g, '/') + '/');
      if (/\.md(?:#.*)?$/i.test(h)) h = h.replace(/\.md(?=#|$)/i, '.html');
      t.href = h;
    }
  }
});

// --- 渲染单个 md（相对仓库根的路径）到同名 .html（写入 OUT_ROOT，默认即仓库根）---
function render(src, out) {
  SRC_DIR = path.dirname(src);
  const md = fs.readFileSync(src, 'utf8');
  const content = md.trim()
    ? marked.parse(md)
    : '<h1>' + path.basename(src, '.md') + '</h1><p>原始文件为空，暂无记录。</p>';
  const home = path.relative(path.dirname(out), path.join(OUT_ROOT, 'README.html')).replace(/\\/g, '/') || 'README.html';
  const title = path.basename(src, '.md');
  const body = content
    .replace(/<table>/g, '<div class="table-wrap"><table>')
    .replace(/<\/table>/g, '</table></div>');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · 个人健康档案</title><style>${CSS}</style></head><body><header><span>PERSONAL HEALTH RECORD</span><a href="${home}">个人健康档案 / 使用说明</a></header><main>${body}</main><footer>本地健康档案 · 请根据实际情况更新记录</footer></body></html>`;
  if (!CHECK) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    try {
      fs.writeFileSync(out, html, 'utf8');
    } catch (e) {
      if (e.code === 'EPERM' || e.code === 'EACCES') {
        console.warn('[跳过] 无写权限：' + path.relative(root, out) + '（' + e.code + '）');
        return out;
      }
      throw e;
    }
  }
  return out;
}

// --- 遍历 docs 下的 .md，排除内部文档目录 / 文件 ---
// docs/tasks/ 为内部任务说明，docs/产品缺口分析.md 为内部产品分析，均不对外渲染。
const EXCLUDE_DIRS = ['docs/tasks'];
const EXCLUDE_FILES = ['docs/产品缺口分析.md'];
function collectMd(dirRel) {
  const dir = path.join(root, dirRel);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = dirRel ? dirRel + '/' + e.name : e.name;
    if (e.isDirectory()) {
      if (EXCLUDE_DIRS.includes(rel)) continue;
      out.push(...collectMd(rel));
    } else if (e.name.toLowerCase().endsWith('.md')) {
      out.push(rel);
    }
  }
  return out;
}

// --- 遍历 private_data/ 下 .md（cases / record / weight-loss），排除 _meta/ ---
// 归档结构：private_data/cases/<科室>/<case>/*.md、private_data/record/<name>/*.md、
//           private_data/weight-loss/**/*.md。渲染为同名 .html 落在 md 同目录。
function collectPrivateMd(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === '_meta' || e.name === '.trash') continue;
      out.push(...collectPrivateMd(file));
    } else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
      out.push(file);
    }
  }
  return out;
}

// --- 运行一个现有生成脚本（只读 / 幂等），继承 stdio 以显示其输出 ---
function runTool(rel) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) {
    console.log('[跳过] 找不到 ' + rel);
    return;
  }
  if (CHECK) {
    console.log('[check] 将运行 ' + rel);
    return;
  }
  console.log('\n=== 运行 ' + rel + ' ===');
  const r = spawnSync(process.execPath, [full], { stdio: 'inherit' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(rel + ' 退出码 ' + r.status);
}

function main() {
  const workspace = OUT ? null : loadWorkspace();
  console.log('构建 Markdown → HTML' + (CHECK ? '（检查模式，未写盘）' : '') + (OUT ? '（暂存输出到 ' + OUT + '/）' : ''));

  if (workspace) {
    const summary = path.join(workspace.documents, 'record', 'problems-summary', '健康问题总表.md');
    if (fs.existsSync(workspace.db_path) && fs.existsSync(summary)) {
      runTool('Tools/生成问题总表.cjs');
    }
    runTool('Tools/生成主题档案.cjs');
  }

  const docs = ['README.md', ...collectMd('docs').filter(rel => !EXCLUDE_FILES.includes(rel))];
  for (const rel of docs) {
    const target = destOf(rel.replace(/\.md$/i, '.html'));
    render(path.join(root, rel), target);
    if (CHECK) console.log('[check] ' + rel + ' -> ' + target);
  }
  const privateDocs = workspace ? collectPrivateMd(workspace.documents) : [];
  for (const source of privateDocs) {
    const target = source.replace(/\.md$/i, '.html');
    render(source, target);
    if (CHECK) console.log('[check] ' + source + ' -> ' + target);
  }
  console.log('\n完成：处理 ' + (docs.length + privateDocs.length) + ' 个 md' +
    (CHECK ? '（检查模式，未写盘）' : ' → 已重新生成 .html'));
}

main();
