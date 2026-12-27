'use strict';
/**
 * 新版前端 + FastAPI 后端自动化端到端回归测试（Tools/e2e-v2.cjs）
 *
 * 特点：
 * - 完全隔离：使用系统临时目录 + HEALTH_DB_PATH 临时 SQLite，绝不触碰真实 data/health.db；
 * - 自动拉起独立端口的 FastAPI 后端与静态代理（服务 frontend/dist 并转发 /api、/files）；
 * - 覆盖核心链路：/api/health 富状态、/api/agent 鉴权、首页、就诊 CRUD、一次就诊多报告、
 *   报告查看态数值与异常箭头、指标深链 #/metrics?key=、待办重点与 visitId 强关联隔离、
 *   记录筛选防抖、日常健康 EChart/饮食双图、个人资料动态连接状态、AI 问答斜杠面板、v2 备份往返。
 *
 * 运行方式：
 *   NODE_PATH=<playwright所在node_modules> node Tools/e2e-v2.cjs
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const net = require('net');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const FRONTEND_DIST = path.join(ROOT, 'frontend', 'dist');

function loadPlaywright() {
  try {
    return require('playwright');
  } catch {
    const fallback = require('os').homedir() + '\\.workbuddy\\binaries\\node\\workspace\\node_modules\\playwright';
    return require(fallback);
  }
}

function findBackendRuntime() {
  const siteCandidates = [
    path.join(ROOT, 'backend', '.venv', 'Lib', 'site-packages'),
    'F:\\Health\\backend\\.venv\\Lib\\site-packages',
  ].filter((p) => fs.existsSync(p));

  const trials = [
    { exe: process.env.HEALTH_PYTHON, pyPath: '' },
    { exe: path.join(ROOT, 'backend', '.venv', 'Scripts', 'python.exe'), pyPath: '' },
    { exe: path.join(ROOT, 'backend', '.venv', 'bin', 'python'), pyPath: '' },
    ...siteCandidates.map((sp) => ({ exe: 'python', pyPath: sp })),
    { exe: 'python', pyPath: '' },
  ].filter((t) => t.exe && (t.exe === 'python' || fs.existsSync(t.exe)));

  for (const t of trials) {
    const env = { ...process.env };
    if (t.pyPath) env.PYTHONPATH = t.pyPath + (env.PYTHONPATH ? path.delimiter + env.PYTHONPATH : '');
    const probe = spawnSync(t.exe, ['-c', 'import ssl, fastapi, uvicorn'], { env, stdio: 'ignore' });
    if (probe.status === 0) return t;
  }
  return { exe: 'python', pyPath: '' };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHealth(baseUrl, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        const j = await res.json();
        if (j && j.ok) return j;
      }
    } catch { /* retry */ }
    await sleep(250);
  }
  throw new Error('后端 /api/health 启动超时');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function startFrontProxy(backendPort, frontPort) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath.startsWith('/api/') || urlPath.startsWith('/files/')) {
        const proxyReq = http.request(
          {
            hostname: '127.0.0.1',
            port: backendPort,
            path: req.url,
            method: req.method,
            headers: { ...req.headers, host: `127.0.0.1:${backendPort}` },
          },
          (proxyRes) => {
            res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
            proxyRes.pipe(res);
          },
        );
        proxyReq.on('error', (err) => {
          res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Proxy error: ' + err.message);
        });
        req.pipe(proxyReq);
        return;
      }

      let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      let filePath = path.join(FRONTEND_DIST, rel);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(FRONTEND_DIST, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.on('error', reject);
    server.listen(frontPort, '127.0.0.1', () => resolve(server));
  });
}

async function apiJson(base, p, opts = {}) {
  if ((opts.method === 'PUT' && !p.startsWith('/api/visits/')) || p === '/api/import') {
    const snapshot = await apiJson(base, '/api/all');
    opts.headers = { 'Content-Type': 'application/json', 'X-Health-Version': snapshot.json.snapshotVersion, ...opts.headers };
  }
  const res = await fetch(`${base}${p}`, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, ok: res.ok, json };
}

async function main() {
  if (!fs.existsSync(path.join(FRONTEND_DIST, 'index.html'))) {
    throw new Error('缺少 frontend/dist/index.html，请先运行 cd frontend && npm run build');
  }

  const { chromium } = loadPlaywright();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'health-e2e-v2-'));
  const tmpDb = path.join(tmpDir, 'health.db');
  const backendPort = await getFreePort();
  const frontPort = await getFreePort();
  const backendUrl = `http://127.0.0.1:${backendPort}`;
  const frontUrl = `http://127.0.0.1:${frontPort}`;

  const rt = findBackendRuntime();
  const backendEnv = { ...process.env, HEALTH_DB_PATH: tmpDb, PYTHONUNBUFFERED: '1' };
  delete backendEnv.HEALTH_CONFIG;
  if (rt.pyPath) {
    backendEnv.PYTHONPATH = rt.pyPath + (backendEnv.PYTHONPATH ? path.delimiter + backendEnv.PYTHONPATH : '');
  }
  const backendProc = spawn(
    rt.exe,
    ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(backendPort)],
    {
      cwd: path.join(ROOT, 'backend'),
      env: backendEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let backendLogs = '';
  backendProc.stdout.on('data', (d) => { backendLogs += d.toString(); });
  backendProc.stderr.on('data', (d) => { backendLogs += d.toString(); });

  let frontServer = null;
  let browser = null;
  let passed = 0;
  let failed = 0;

  const check = (name, cond, detail = '') => {
    if (cond) {
      passed += 1;
      console.log(`  PASS  ${name}`);
    } else {
      failed += 1;
      console.error(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`);
    }
  };

  try {
    const health = await waitForHealth(backendUrl, 25000);
    frontServer = await startFrontProxy(backendPort, frontPort);

    // ---- T1: 后端健康检查与 /api/agent 鉴权 ----
    check('T1.1 /api/health 返回 ok 与 service=fastapi-upgrade', health.ok === true && health.service === 'fastapi-upgrade');
    check('T1.2 /api/health 返回备份与服务状态且不暴露本机路径',
      !['db', 'root', 'backupDir'].some(key => key in health) && !JSON.stringify(health).includes('health-e2e-v2-') && Array.isArray(health.backups) && typeof health.exportDue === 'boolean' && typeof health.ready === 'boolean');
    const unauthAgent = await apiJson(backendUrl, '/api/agent', { method: 'POST', body: JSON.stringify({ action: 'summary' }) });
    check('T1.3 POST /api/agent 缺凭证返回 401', unauthAgent.status === 401, `got ${unauthAgent.status}`);

    // ---- 准备隔离测试数据（不含任何真实个人健康信息） ----
    const repA = { id: 'rep-e2e-1', date: '2026-05-10', title: '测试血常规报告', panel: '血常规', specimen: '全血', hospital: '示例医院A', note: '测试备注A', file: '', createdAt: 1700000001000 };
    const repB = { id: 'rep-e2e-2', date: '2026-05-10', title: '测试生化报告', panel: '生化', specimen: '血清', hospital: '示例医院A', note: '测试备注B', file: '', createdAt: 1700000002000 };
    await apiJson(backendUrl, '/api/reports', { method: 'PUT', body: JSON.stringify([repA, repB]) });

    const labs = [
      { id: 'lab-e2e-1', date: '2026-05-10', category: '血常规', name: '白细胞计数', value: 11.2, unit: '10^9/L', low: 3.5, high: 9.5, qualitative: '', flag: 'H', source: '', note: '', reportId: 'rep-e2e-1' },
      { id: 'lab-e2e-2', date: '2026-04-01', category: '血常规', name: '白细胞计数', value: 6.4, unit: '10^9/L', low: 3.5, high: 9.5, qualitative: '', flag: '', source: '', note: '', reportId: '' },
      { id: 'lab-e2e-3', date: '2026-05-10', category: '血常规', name: '血红蛋白', value: 145, unit: 'g/L', low: 130, high: 175, qualitative: '', flag: '', source: '', note: '', reportId: 'rep-e2e-1' },
    ];
    await apiJson(backendUrl, '/api/labs', { method: 'PUT', body: JSON.stringify(labs) });

    // 同一天两次就诊，vis1 关联两份报告 (repA + repB)，vis2 不关联报告
    const v1Res = await apiJson(backendUrl, '/api/visits', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-05-10', visitType: '门诊', department: '示例内科', hospital: '示例医院A',
        summary: '第一次示例门诊记录', reportIds: ['rep-e2e-1', 'rep-e2e-2'], reportId: 'rep-e2e-1',
      }),
    });
    const v2Res = await apiJson(backendUrl, '/api/visits', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-05-10', visitType: '门诊', department: '示例外科', hospital: '示例医院B',
        summary: '同日第二次示例门诊记录', reportIds: [], reportId: '',
      }),
    });
    const vis1 = v1Res.json.item;
    const vis2 = v2Res.json.item;
    check('T2.1 就诊创建支持多报告 reportIds (2 份)',
      v1Res.status === 201 && Array.isArray(vis1.reportIds) && vis1.reportIds.length === 2);

    // 写入体征与饮食测试数据（用于 EChart & 饮食双图校验）
    await apiJson(backendUrl, '/api/vitals', {
      method: 'PUT',
      body: JSON.stringify([
        { id: 'vit-1', date: '2026-05-01', systolic: 118, diastolic: 76, pulse: 70, temperature: 36.5, spo2: 98, glucose: 5.0, glucoseTag: '空腹', note: '', createdAt: 1 },
        { id: 'vit-2', date: '2026-05-05', systolic: 122, diastolic: 78, pulse: 72, temperature: 36.6, spo2: 99, glucose: 5.1, glucoseTag: '空腹', note: '', createdAt: 2 },
        { id: 'vit-3', date: '2026-05-10', systolic: 120, diastolic: 77, pulse: 69, temperature: 36.4, spo2: 98, glucose: 4.9, glucoseTag: '空腹', note: '', createdAt: 3 },
      ]),
    });
    await apiJson(backendUrl, '/api/diet-days', {
      method: 'PUT',
      body: JSON.stringify([
        { id: 'dd-1', date: '2026-05-01', morningWeight: 70.5, kcalCenter: 1800, breakfast: '燕麦', createdAt: 1 },
        { id: 'dd-2', date: '2026-05-05', morningWeight: 70.1, kcalCenter: 1750, breakfast: '鸡蛋', createdAt: 2 },
        { id: 'dd-3', date: '2026-05-10', morningWeight: 69.8, kcalCenter: 1700, breakfast: '全麦', createdAt: 3 },
      ]),
    });

    // ---- 启动无头浏览器 ----
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });

    // ---- T3: 首页渲染 ----
    await page.goto(`${frontUrl}/#/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('main');
    const homeText = await page.textContent('body');
    check('T3.1 首页正常渲染且含导航入口', homeText.includes('就医记录') && homeText.includes('日常健康'));

    // ---- T4: 就诊详情多报告 + 报告明细与异常箭头 + 指标深链 ----
    await page.goto(`${frontUrl}/#/visit/${vis1.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=测试血常规报告');
    const visitText = await page.textContent('main');
    check('T4.1 就诊详情展示 2 份关联报告',
      visitText.includes('关联报告 2 份') && visitText.includes('测试血常规报告') && visitText.includes('测试生化报告'));

    // 点第一份报告的「查看原件」
    await page.locator('.row', { hasText: '测试血常规报告' }).getByRole('button', { name: '查看原件' }).first().click();
    await page.waitForSelector('.modal');
    const modalText = await page.textContent('.modal');
    check('T4.2 报告查看态显示逐项数值与异常箭头 ↑',
      modalText.includes('白细胞计数') && modalText.includes('11.2') && modalText.includes('↑') && modalText.includes('血红蛋白'));

    // 点击「白细胞计数」直达指标趋势页并自动选中
    await page.locator('.modal button', { hasText: '白细胞计数' }).click();
    await page.waitForFunction(() => window.location.hash.includes('metrics') && window.location.hash.includes('key='));
    await sleep(300);
    const metricsText = await page.textContent('main');
    const metricsHash = await page.evaluate(() => window.location.hash);
    check('T4.3 指标深链 #/metrics?key= 自动定位到「白细胞计数」',
      metricsHash.includes('metrics?key=') && metricsText.includes('白细胞计数'));

    // ---- T5: 待办强关联就诊 (visitId) + 重点勾选 + 锁定分组 + 同日就诊隔离 ----
    await page.goto(`${frontUrl}/#/visit/${vis1.id}`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '添加提醒' }).click();
    await page.waitForSelector('.modal form');
    const groupReadonly = await page.locator('.modal input[list="todoModalGroups"]').getAttribute('readonly');
    const groupVal = await page.locator('.modal input[list="todoModalGroups"]').inputValue();
    check('T5.1 就诊详情添加提醒：分组栏只读锁定为「就诊 2026-05-10」',
      groupReadonly !== null && groupVal === '就诊 2026-05-10');

    await page.locator('.modal input[placeholder*="甲功"]').fill('两周后复查血常规');
    await page.locator('.modal input[type="checkbox"]').check();
    await page.locator('.modal button[type="submit"]').click();
    await page.waitForSelector('text=两周后复查血常规');
    const v1AfterTodo = await page.textContent('main');
    check('T5.2 新增重点待办展示在本次就诊且带「重点」标识',
      v1AfterTodo.includes('两周后复查血常规') && v1AfterTodo.includes('重点'));

    // 切到同日另一次就诊 vis2：不应串出 vis1 的待办
    await page.goto(`${frontUrl}/#/visit/${vis2.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=示例医院B');
    const v2Text = await page.textContent('main');
    check('T5.3 同日另一次就诊不串出 vis1 的待办（visitId 强外键隔离）',
      !v2Text.includes('两周后复查血常规') && v2Text.includes('未添加下一步安排'));

    // ---- T6: 就医记录搜索防抖 ----
    await page.goto(`${frontUrl}/#/records`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '筛选' }).click();
    await page.locator('#recQ').fill('示例医院B');
    await sleep(450);
    const recText = await page.textContent('main');
    check('T6.1 记录页搜索 300ms 防抖生效并过滤结果',
      recText.includes('示例医院B') && !recText.includes('示例医院A'));

    // ---- T7: 日常健康（体征 EChart + 饮食双图） ----
    await page.goto(`${frontUrl}/#/daily?seg=vitals`, { waitUntil: 'networkidle' });
    await sleep(400);
    const vitalsCanvas = await page.locator('canvas').count();
    check('T7.1 体征趋势图已升级为 ECharts canvas 渲染', vitalsCanvas >= 1, `canvas=${vitalsCanvas}`);

    await page.goto(`${frontUrl}/#/daily?seg=body`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /饮食/ }).click();
    await sleep(400);
    const dietText = await page.textContent('main');
    const dietCanvases = await page.locator('canvas').count();
    check('T7.2 饮食分段渲染「执行趋势」双图（晨重 + 摄入 kcal）',
      dietText.includes('执行趋势') && dietText.includes('晨重趋势') && dietText.includes('每日摄入趋势') && dietCanvases >= 2,
      `canvas=${dietCanvases}`);

    // ---- T8: 个人资料页动态连接状态 ----
    await page.goto(`${frontUrl}/#/me`, { waitUntil: 'networkidle' });
    await sleep(300);
    const meText = await page.textContent('main');
    check('T8.1 个人资料页接入 /api/health 显示真实连接与备份状态',
      meText.includes('档案已连接') && meText.includes('本机健康档案') && meText.includes('自动备份'));

    // ---- T9: AI 问答页斜杠面板与模型选择器 ----
    await page.goto(`${frontUrl}/#/assistant`, { waitUntil: 'networkidle' });
    await page.locator('#aiQuestion').fill('/');
    await sleep(200);
    const slashVisible = await page.locator('.ai-slash').isVisible();
    check('T9.1 AI 问答页输入 / 弹出斜杠面板', slashVisible);

    // ---- T10: v2 备份导出/导入往返校验 ----
    const exp = await apiJson(backendUrl, '/api/export');
    const expVis1 = (exp.json?.visits || []).find((v) => v.id === vis1.id);
    const expTodo = (exp.json?.todoItems || []).find((t) => t.text === '两周后复查血常规');
    check('T10.1 /api/export 保留 visits.reportIds 与 todoItems.visitId',
      exp.ok && expVis1?.reportIds?.length === 2 && expTodo?.visitId === vis1.id);

    const imp = await apiJson(backendUrl, '/api/import', { method: 'POST', body: JSON.stringify(exp.json) });
    const allAfter = await apiJson(backendUrl, '/api/all');
    const impVis1 = (allAfter.json?.visits || []).find((v) => v.id === vis1.id);
    const impTodo = (allAfter.json?.todoItems || []).find((t) => t.text === '两周后复查血常规');
    check('T10.2 /api/import 往返后多报告与待办 visitId 完整保留',
      imp.ok && impVis1?.reportIds?.length === 2 && impTodo?.visitId === vis1.id);

    // ---- T11: 零前端运行时错误 ----
    check('T11.1 全流程无 pageerror / console.error', errors.length === 0, errors.join('; '));

    console.log(`\n新版 E2E 回归结果：${passed} 通过 / ${failed} 失败`);
    if (failed > 0) process.exitCode = 1;
  } catch (err) {
    console.error('E2E 执行异常:', err);
    if (backendLogs) console.error('后端日志:\n' + backendLogs.slice(-1500));
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (frontServer) await new Promise((r) => frontServer.close(r));
    if (backendProc && !backendProc.killed) {
      backendProc.kill();
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main();
