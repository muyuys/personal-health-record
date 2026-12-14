# 交接说明（HANDOFF）

> 更新于 2026-12。给**接手维护的人**（或下一个接手的 AI 助手）看。
> 只想会用这个档案，看 [使用指南.md](使用指南.md)；只想了解里面有什么，看 [README.md](../README.md)。
> 本文不含任何个人健康内容——按项目约定，说明性文档不写指标、诊断、机构、就诊日期。

---

## 1. 一句话现状

一个**单机本机优先**的个人健康档案应用，已从旧版单文件原生 JS 升级为 **React 18 + Vite + TypeScript（`frontend/`） + FastAPI（`backend/`） + SQLite（`data/health.db`）**；支持多人家庭档案、多模态报告/餐食解析、带来源的 AI 问答、指标趋势分析、ECharts 交互缩放/聚合/断档图以及本机 MCP agent 读写。

旧版根目录单文件入口（`index.html` / `js/` / `server/health_server.py` 独立 8765 端口）已归档下线，仅保留 `server/` 作为后端复用的核心数据与特性模块。

---

## 2. 现状速览

| 项目 | 状态 |
| --- | --- |
| 前端开发服务 | `http://127.0.0.1:5173/`（React 18 + Vite + TypeScript，`frontend/`） |
| 后端 API 服务 | `http://127.0.0.1:8001/`（FastAPI + Uvicorn，`backend/`，只 bind 本机） |
| 数据库 | `data/health.db`（SQLite + WAL，不进 Git；按家庭成员分库隔离） |
| 报告原件与照片 | `data/报告原件/files/`、`data/diet-photos/`（真实文件落盘，不进 Git） |
| 回归与构建 | `node Tools/test-parse.cjs`（75/75 全绿）、`frontend` `tsc -b && vite build` 全绿 |
| 任务进度 | `docs/tasks/` 001–032 主线任务卡均已落地；P1/P2 体验对齐与清理已合入 |

---

## 3. 架构总览

```text
浏览器 (http://127.0.0.1:5173)
  │  React 18 + Vite SPA（frontend/src/）
  │  Vite 代理 /api、/files ──►
  ▼
FastAPI 后端 (http://127.0.0.1:8001, backend/app/)
  ├─ routers/snapshot.py  ── /api/all（带内存快照缓存）、/api/export、/api/import、整表 PUT
  ├─ routers/visits.py    ── /api/visits 逐条 CRUD + expected_revision 乐观锁（409）
  ├─ routers/features.py  ── /api/profiles、/api/ai/*、/api/agent、/api/mcp/config
  ├─ main.py              ── /api/health（富状态健康检查）、/files/{name}
  └─ 复用 server/health_server.py & server/health_features.py
       ▼
  data/health.db（SQLite） + data/报告原件/files/*（图片原件）
```

关键设计约束：
1. **单机 SQLite 是唯一真相**：业务数据全部落盘 `data/health.db`，图片存真实文件，不依赖浏览器 `localStorage` 存业务数据。
2. **前端请求去重与 SWR 缓存**（Task 032）：`frontend/src/store/useStore.ts` 为共享单例，带并发请求去重与按成员分 key 的 `sessionStorage` SWR 缓存；后端 `snapshot.py` 合并 SQLite 连接并做短期快照缓存，任何写操作自动 `invalidate_snapshot(pid)`。
3. **多成员隔离**：请求通过 `X-Health-Profile` 请求头或 `?profile=` 参数切换成员作用域，由 `profile_context(pid)` / `hf.scope(pid)` 隔离数据库与对话记录。

---

## 4. 怎么跑起来

需要同时启动后端与前端两个进程：

```bash
# 1. 启动后端（FastAPI，监听 127.0.0.1:8001）
cd backend
.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8001

# 2. 启动前端（Vite，监听 127.0.0.1:5173）
cd frontend
pnpm run dev   # 或 npm run dev
```

打开 **http://127.0.0.1:5173/** 即可使用。后端健康检查：`GET http://127.0.0.1:8001/api/health` 返回 `{"ok": true, "service": "fastapi-upgrade", ...}`。

---

## 5. 代码地图

### 前端（`frontend/src/`）
| 目录 / 文件 | 职责 |
| --- | --- |
| `App.tsx` | 路由分发、全局快捷键（`/` 搜索）、Shell 壳层与 ModalProvider |
| `store/useStore.ts` | 全局共享单例快照、并发去重、按成员隔离的 SWR 缓存 |
| `api/client.ts`、`types.ts`、`profile.ts` | HTTP 客户端、全量 TypeScript 类型、成员上下文 |
| `lib/EChart.tsx` | 统一 ECharts 封装（time 轴、dataZoom 缩放、自动周/月聚合、断点补空与灰底、参考带与越界标红） |
| `lib/todos.ts`、`archive.ts`、`image.ts` | 待办派生排序、只读档案结构、图片压缩工具 |
| `components/Shell.tsx`、`Modal.tsx`、`head.tsx` | 侧栏/移动底栏、焦点管理弹层、页头上下文 |
| `features/home/` | 首页概览、待办提醒、最近记录与快捷入口 |
| `features/records/`、`visits/`、`reports/`、`meds/` | 就医记录时间轴（300ms 搜索防抖 + URL 同步）、就诊速记/详情、报告查看/编辑/拍照/OCR 入库与一键写备注、用药弹窗 |
| `features/metrics/` | 指标趋势中心（`MetricsView`）、检验指标（`LabsView`）、全部检验记录（`LabsAllView`） |
| `features/daily/` | 日常健康 4 外段（`body` / `vitals` / `symptoms` / `sleep`）及体重/围度/体成分/饮食/周复盘 |
| `features/themes/`、`todos/`、`summary/` | 健康主题、待办与提醒（支持重点标记与就诊锁定分组）、就诊摘要打印页 |
| `features/assistant/`、`settings/`、`members/`、`me/`、`about/` | AI 问答（可搜索模型选择器、刷新模型、复制回答、`/` 引用）、设置、成员管理、个人资料与关于页 |

### 后端（`backend/app/` 与 `server/`）
| 文件 | 职责 |
| --- | --- |
| `backend/app/main.py` | FastAPI 入口、启动迁移、`GET /api/health`（富状态）、`GET /files/{name}` |
| `backend/app/routers/snapshot.py` | `GET /api/all`（快照缓存）、`GET /api/export`、`POST /api/import`、10 个整表 `PUT` |
| `backend/app/routers/visits.py` | `GET/POST/PUT/DELETE /api/visits` 逐条 CRUD + `expected_revision` 乐观锁（409） |
| `backend/app/routers/features.py` | `/api/profiles`、`/api/ai/*`、`POST /api/agent`（Bearer token）、`/api/mcp/config` |
| `backend/app/lab_std.py` | 检验指标标准化匹配与映射缓存 |
| `server/health_server.py` | SQLite 建表、整表读写、备份导出/导入核心函数 |
| `server/health_features.py` | 多模态报告/餐食解析、带来源 AI 问答、成员管理与 agent 逻辑 |
| `server/health_mcp.py` | 本机 MCP agent stdio 桥接脚本 |

---

## 6. 核心规则与不变式

1. **去重 key = `date|category|name|unit`**：重复导入同一份报告不会翻倍。
2. **只转写不推断**：未填字段保持未知，绝不把空白推断为「正常」「无过敏」或用 `createdAt` 冒充报告日期。
3. **报告三层名称**：`title`（申请项目原文）、`panel`（组套大类）、`specimen`（样本类型）；后两项认不出就留空。
4. **报告↔就诊关联必须手动选**：不按「同一天」自动关联，避免误挂。
5. **隐私底线**：`README.md`、`docs/HANDOFF.md`、任务卡及提交信息中严禁出现真实个人健康信息（指标数值、诊断、药名、医院名、就诊日期等）；`data/` 与 `private_data/` 永远不进 Git。
6. **备份字段兼容**：`PUT /api/state` 与 `POST /api/import` 对 `body` 须判 `if "body" in data`，避免旧备份缺字段时清空围度表。

---

## 7. 已知注意点

- **后端代码改动需重启 `uvicorn`**（或启动时加 `--reload`）；前端 Vite 支持热更新。
- **PowerShell 脚本策略**：Windows 环境若禁止 `.ps1` 执行，可用 `cmd /c npm run build` 或 `cmd /c pnpm run dev`。
- **AI 多模态解析**：已全面改用配置的多模态模型 API，不再依赖本地 RapidOCR / ONNX Runtime。
- **`Tools/生成HTML档案.cjs` 不覆盖已有 HTML**：改完 `.md` 后若需同步 `.html`，需先移除对应旧 `.html` 再生成。
- **解析器日期优先级**：`assets/parse.js` 正文日期（`ctx.found`）优先于弹层默认日期（`ctx.date`），避免整批记录落成当天。

---

## 8. 验收命令

```bash
# 1. 前端 TypeScript 类型检查 + 生产构建
cd frontend && npm run build

# 2. 解析器单元测试（75 项，纯 Node，无需浏览器）
node Tools/test-parse.cjs

# 3. 后端语法检查
python -m py_compile backend/app/main.py backend/app/routers/features.py backend/app/routers/snapshot.py backend/app/routers/visits.py

# 4. 文档断链检查（期望 0 处断链）
python Tools/检查文档链接.py
```

---

## 9. 相关文档

- 架构与产品规划：[个人健康档案产品与技术规划.md](个人健康档案产品与技术规划.md)、[技术栈升级方案.md](技术栈升级方案.md)
- 新老功能对照：[新老技术栈功能对照表.md](新老技术栈功能对照表.md)
- 任务清单：[tasks/README.md](tasks/README.md)
- AI 与多人档案：[AI与多人档案.md](AI与多人档案.md)
- 日常使用：[使用指南.md](使用指南.md)
