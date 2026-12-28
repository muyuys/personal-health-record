# WorkBuddy 本地验收

在工程根目录使用 Python 3.10+、Node.js 和 Corepack 构建部署 ZIP。

```sh
python -m deploy.build_workbuddy --output workbuddy.zip
```

脚本使用锁文件构建前端，将前端资源和运行代码按白名单打包。解压后，从发布目录启动。

构建前核对 `frontend/package.json` 已声明 `pdfjs-dist` `4.10.38`，且 `frontend/pnpm-lock.yaml` 已同步锁定该版本；构建只复制锁定的前端工程并在临时目录执行 `pnpm install --frozen-lockfile`，锁文件缺失或不一致会直接失败。不要在平台侧临时安装依赖或修改锁文件。

构建与托管共用 `deploy/assets.py` 白名单：`index.html`、固定发布资源、Vite 生成的 `assets/<名称>-<8位哈希>.js|css` 懒加载分包，以及本地 pdfjs worker `assets/pdf.worker.min-<8位哈希>.mjs`（也接受 `pdf.worker-<8位哈希>.mjs`）。实际文件名不含 `?url`；其他 `.mjs`、查询串、路径穿越、配置和数据库文件不会打包，托管请求返回 404。JS 与 `.mjs` 使用 JavaScript MIME，并带 `X-Content-Type-Options: nosniff`。新增的 `backend/app/routers/recovery.py` 列入运行文件白名单，但属于本机历史功能，WorkBuddy 部署入口不启用。

```sh
python -m pip install -r backend/requirements.txt
python -m deploy.workbuddy
```

入口监听 `PORT`（默认 8000）。静态界面和 `GET /api/runtime` 在尚未连接时可用。业务接口要求外部 `HEALTH_CONFIG`、发布目录外已初始化的持久工作区，以及经过验证并获授权的会话。可复制工程的 `config/example.toml` 到发布目录外并设置 `runtime.adapter = "workbuddy"`。配置缺失或工作区不可用时，业务接口返回 503。

平台的认证适配器应在 ASGI 应用外层验证会话，将可信的 Starlette `BaseUser` 写入 `scope["user"]`，并仅为授权访问该工作区的用户在 `scope["auth"]` 的 `AuthCredentials` 中授予 `health:workspace` 权限。缺身份返回 401，缺权限返回 403。授权覆盖相应工作区内的成员选择和整包导入导出。成员 ID 仅用于选择档案。[Starlette 认证接口](https://starlette.dev/authentication/)

当前入口保留关闭访问的默认行为。平台会话验证、外部持久卷及代理转发的同源信息需要在 WorkBuddy 上单独验收。代理部署应由受信入口传递规范的外部主机与协议，供应用检查写请求的 `Origin`。

## 成员快照与导入

从 `GET /api/all` 取得该成员的 `snapshotVersion`，批量 PUT 和 JSON 导入时通过 `X-Health-Version` 提交。每次写入成功会返回可用于下一次编辑的新版本。收到 409 时保留本地编辑内容，重新加载当前成员的快照后处理差异。请求头缺失或空白时返回 428，不写入。单条就诊使用 `expected_revision`。

应用仅打开 v3 档案。升级工具只在离线环境使用。任一登记的成员库不符合要求时，工作区保持未连接，业务接口返回 503。JSON 备份包含报告和饮食照片。SQLite 和 CSV 标准包按档案码映射目标，按目标成员各自提交，图片使用 JSON 备份恢复。

从源代码工作区使用临时合成档案运行边界测试。

```sh
python -m pip install -r backend/requirements.txt httpx
python -m unittest discover -s backend -p '*_test.py'
python -m unittest backend.workbuddy_test -v
python backend/http_test.py
python backend/smoke_test.py
```

`backend/workbuddy_test.py` 是不打包、不访问网络的模拟部署验收：在临时目录放置模拟发布资源和外部工作区，覆盖静态白名单/路径穿越/私有文件与 JS MIME、未认证 401 与缺权限 403、无配置或未挂载时 503 且不自动建库、图片/文档资源限制，以及部署模式禁止本地 AI/MCP/agent 配置修改和跨源写入。

## WorkBuddy 真实平台验收

先在测试空间或隔离实例验收，保留上一版发布包/版本号和外部工作区备份；以下均为虚构示例数据，不接触真实档案。

1. 准备发布目录外的独立持久卷与外部配置（如 `/mnt/health-workspace`、`HEALTH_CONFIG` 指向发布目录外的 `workspace.toml`，其中 `runtime.adapter = "workbuddy"`）。首次空目录需按初始化流程显式建库；配置、数据库、附件和备份都不得放进发布目录，重启后卷仍应存在。
2. 配置平台认证：由受信适配器验证会话，将可信的 Starlette `BaseUser` 写入 `scope["user"]`，仅为获授权访问该工作区的用户在 `AuthCredentials` 中授予 `health:workspace`。平台代理应覆盖并传递规范的外部主机与协议（不要信任客户端自带的转发头），确保同源写请求的 `Origin` 与 `base_url` 一致。
3. 上传已核对内容并构建好的部署包，启动命令 `python -m deploy.workbuddy`（`PORT` 由平台指定）。平台上不执行构建、不临时 `pnpm install`、不在发布目录写数据、不配置本机模型密钥。
4. 逐项验收：
   - 匿名访问静态页面可打开；`GET /api/runtime` 显示未连接且无能力；业务接口返回 401；仅通过认证但缺少 `health:workspace` 权限返回 403。
   - 授权后 `/api/runtime` 显示外部工作区已连接，`localFileAccess`、`modelSettings`、`workspaceSwitch` 为 false，`backup` 为 true；`/api/all` 可读；服务重启后仍连接且数据保留。
   - 打开懒加载路由，确认分包返回 200 且 JS MIME 正确；打开 PDF 报告触发 `assets/pdf.worker.min-<哈希>.mjs`（或 `assets/pdf.worker-<哈希>.mjs`）200，`Content-Type` 为 JavaScript 且带 `nosniff`，网络面板无 `?url` 文件名或 404。
   - `/health.db`、`/.env`、`/workspace.toml`、`/assets/../health.db` 及编码后的 `..` 路径返回 404；发布包内无配置、数据库、工作区或私有数据。
   - `GET/POST /api/ai/config`、`GET /api/mcp/config`、`POST /api/agent` 返回 403，工作区不生成 `.agent-token` 或 `.ai-settings.json`；本地历史恢复功能在部署入口不可用；同源写正常、跨源写返回 403。
   - 资源限制：上传超过 24MB 的识别图片返回 413，单份文档超过 200000 字节不可读取；同时核对平台请求体、内存、磁盘和超时限制，避免超大导入拖垮进程。
   - 故障演练：在隔离实例验证配置缺失、卷未挂载或数据库未初始化时业务接口返回 503 且不创建目录/数据库；写入期间检查磁盘写满或只读时错误可见且不损坏数据库。

## 回退

1. 发现认证、静态资源、pdfjs worker 或读写异常时，立即停止写入，在平台切回上一版发布包/版本号（静态资源为哈希文件名，回退后强制刷新浏览器缓存）。
2. 回退前先对当前外部工作区做一致性备份：停写后备份数据库、原件、文档、备份与导入导出目录，或使用平台卷快照；若新版本已写入不兼容数据，先停服务并恢复上一版数据库与工作区备份，再启动上一版。
3. 保持 `HEALTH_CONFIG`、外部卷路径和受信认证配置不变，不把配置或数据移入发布目录；不要用删除工作区目录的方式回退。
4. 回退后复核 `/api/runtime` 连接状态、授权成员可读性；如仅认证/代理配置异常，先恢复受信代理与权限配置，并回收不应保留的 `health:workspace` 授权。
