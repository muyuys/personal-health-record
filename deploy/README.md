# WorkBuddy 本地验收

在工程根目录使用 Python 3.10+、Node.js 和 Corepack 构建部署 ZIP。

```sh
python -m deploy.build_workbuddy --output workbuddy.zip
```

脚本使用锁文件构建前端，将前端资源和运行代码按白名单打包。解压后，从发布目录启动。

```sh
python -m pip install -r backend/requirements.txt
python -m deploy.workbuddy
```

入口监听 `PORT`（默认 8000）。静态界面和 `GET /api/runtime` 在尚未连接时可用。业务接口要求外部 `HEALTH_CONFIG`、发布目录外已初始化的持久工作区，以及经过验证并获授权的会话。可复制工程的 `config/example.toml` 到发布目录外并设置 `runtime.adapter = "workbuddy"`。配置缺失或工作区不可用时，业务接口返回 503。

平台的认证适配器应在 ASGI 应用外层验证会话，将可信的 Starlette `BaseUser` 写入 `scope["user"]`，并仅为授权访问该工作区的用户在 `scope["auth"]` 的 `AuthCredentials` 中授予 `health:workspace` 权限。缺身份返回 401，缺权限返回 403。授权覆盖相应工作区内的成员选择和整包导入导出。成员 ID 仅用于选择档案。[Starlette 认证接口](https://starlette.dev/authentication/)

当前入口保留关闭访问的默认行为。平台会话验证、外部持久卷及代理转发的同源信息需要在 WorkBuddy 上单独验收。代理部署应由受信入口传递规范的外部主机与协议，供应用检查写请求的 `Origin`。

## 成员快照与导入

从 `GET /api/all` 取得该成员的 `snapshotVersion`，批量 PUT 时通过 `X-Health-Version` 提交。每次写入成功会返回可用于下一次编辑的新版本。收到 409 时保留本地编辑内容，重新加载当前成员的快照后处理差异。旧客户端仍可省略请求头，写入会串行执行并更新版本，旧客户端的请求仍按收到时的内容应用。单条就诊使用 `expected_revision`。

空库自动启用新模型。已有库通过显式升级工具启用，升级前仍可访问旧数据，`GET /api/observations` 返回空列表。JSON 备份包含报告和饮食照片。SQLite 和 CSV 标准包按档案码映射目标，按目标成员各自提交，图片使用 JSON 备份恢复。

从源代码工作区使用临时合成档案运行边界测试。

```sh
python -m pip install -r backend/requirements.txt httpx
python -m unittest discover -s backend -p '*_test.py'
python backend/http_test.py
python backend/smoke_test.py
```
