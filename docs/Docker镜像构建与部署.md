# Docker 镜像构建与部署（Web 版）

> 面向「**正式环境**」的交付通道：代码推 CNB → **CNB 流水线构建 docker 镜像** → VPS 上 `docker pull` 运行。
> 测试环境的源码部署（`devtest` / `scripts/deploy.mjs`）**已于 2026-12-08 停用**；现役只有镜像这一条通道。
>
> 容器自身的运行参数（环境变量 / 卷 / 路由 / 排错）见 [`deploy/docker/README.md`](../deploy/docker/README.md)。

## 1. 这个镜像是什么

一个容器跑起完整的 Web 版工作台：

```
容器对外只暴露一个端口（PUBLIC_PORT，默认 80）
  ├─ /api 、/api/**      → PocketBase（127.0.0.1:8090）
  ├─ /_  、/_/**         → PocketBase 管理台
  └─ 其余（含 /relay 与 WS 升级）→ scripts/serve.mjs（dist/ 静态站 + 同源 relay）
```

**只有 2 个业务进程**（PocketBase + node），没有 nginx、没有进程管理器 —— 同源路由由
`deploy/docker/entrypoint.mjs` 一个文件承担。之所以能这样，是因为本项目早先把「站点 + relay
同域」收进了 `scripts/serve.mjs`（见该文件头部注释：就是为了免掉 Docker + Nginx + systemd）。

**不含手机端 / 桌面端（Tauri）**，排除方式见下节。

## 2. 怎么排除手机端（Tauri）

三处保证，缺一都可能让 Tauri 内容混进镜像：

| 手段 | 位置 | 作用 |
|---|---|---|
| 挡在构建上下文之外 | `.dockerignore` 的 `src-tauri/` | 物理上进不了镜像（Rust 壳、Cargo 依赖、各平台图标都不在） |
| 插件自判 | `vite.config.ts` 的 `tauriCspPlugin` | 只在 `TAURI_ENV_PLATFORM` 存在时生效；容器构建不设该变量 → 空转 |
| 防御性清空 | `Dockerfile` 构建阶段的 `ENV TAURI_ENV_PLATFORM=` 等 | 即便外层有意设过，也保证是纯 Web 构建 |

⚠️ **不要把 `src/platform/` 也排除掉**：`src/platform/env.ts` 是纯 `window` 判定的运行环境探测
（`isTauri()` / `isWeb()`），**Web 端也在用它**（例如生产构建里据此跳过 Service Worker），
删了会连带 Web 构建一起坏。它只是「被两端共用」，不是「Tauri 专属」。

## 3. CNB 流水线

定义在仓库根 `.cnb.yml`，两个触发器：

| 触发 | 产物 tag |
|---|---|
| push 到 `main` | `:latest` + `:<短提交SHA>` |
| 推 `v*` tag | `:<tag名>` + `:<短提交SHA>` |

镜像地址：`docker.cnb.cool/<组织>/<仓库>`（本项目即 `docker.cnb.cool/blueteam0715/workhub`）。
**推 CNB 自有制品库不需要任何登录**，流水线内置触发者凭据。

镜像发布遵循以下顺序。

- **`lock(wait: true)` 串行化**：连续两次 push 会并发构建，若「旧」构建最后推完，`latest` 会**静默退回旧镜像**。加锁让它们排队，保证最新的最后落地。
- **先推 sha 再推 `latest`**：中途失败时 `latest` 不会指向一个没推全的镜像。
- CNB 自动同步 GitHub 的任务及定时任务均已停用。发起 Android 构建前请核对 GitHub 目标提交与本次候选一致。

> ⚠️ CNB 的**顶层键匹配的是「分支名或 Tag 名」**：写 `main: tag_push:` 匹配的是「名叫 main 的 Tag」，
> 会永不触发**且不报错**。要匹配所有 v 开头的 tag，只能写 `"v*":`。

## 4. 构建验证

推送前运行 `npm run check:all`。镜像构建时再由 `verified` 阶段校验 PocketBase 0.40.2 下载摘要，复用实际构建产物运行 `scripts/verify-release.mjs`。临时库只写合成数据，任一脚本失败就阻止生成运行镜像。Python、测试进程和测试脚本不进入运行镜像。

在本机运行 `PB_BIN=/path/to/pocketbase npm run check:release`。需要 `ps` 和支持只读 SQLite WAL 的 Python 3。检查程序会用临时空库检测解释器，优先使用 `python3`，必要时检测已安装的带版本号命令。可设 `PYTHON` 指定解释器路径。检测失败会终止检查。

另设 `PERSONAL_SCALE=1` 可对合成大库运行压力测试，默认每项 30 次。查询 P95 须低于 500 毫秒，复合提交 P95 须低于 1,000 毫秒。程序只连接本机隔离实例，退出时清理自己创建的临时工作目录。

```bash
# ① 看构建状态（拿到构建号 sn）
cnb build get-build-logs --repo blueteam0715/workhub --sha <完整提交SHA>

# ② 看失败阶段的完整日志
cnb build get-build-status --repo blueteam0715/workhub --sn <sn>
cnb build get-build-stage  --repo blueteam0715/workhub --sn <sn> \
  --pipelineId <sn>-001 --stageId stage-1

# ③ 查制品与 tag 溯源（要看到 revision = 提交 SHA 才算对）
cnb registries list-packages    --slug blueteam0715/workhub --type docker
cnb registries list-package-tags --slug blueteam0715/workhub --type docker --name workhub
```

⚠️ **不要用 digest 判断「两个 tag 内容是否一致」**：同一个提交走 `main` 与 `v*` 两条流水线会产出
**digest 不同、内容相同**的镜像（`COPY` 带入的时间戳等元数据不同，`docker build` 默认不可复现）。
要证明是同一份东西，比三样：`annotations.revision` 一致、目标产物字节数一致、产物里的特征标记一致。

## 5. 在 VPS 上部署

### 5.1 正式环境实况（2026-10-09 上线）

| 项 | 值 |
|---|---|
| 站点 | **https://team.fpigeon.fun** |
| 主机 | `1204pigeon` = `<PROD_HOST>`（`srv124`）。原测试环境 `devtest` 已于 2026-12-08 停用，现无第二台机器 |
| 落点 | `/opt/workhub/`：`docker-compose.yml` + `.env`(权限 600) + `data/` |
| 端口 | 只绑回环 **`127.0.0.1:8790`**（宿主端口 = 容器端口，内外一致）；对外由宿主 nginx 负责 TLS |
| TLS | `/etc/nginx/certs/team.fpigeon.fun.crt` —— acme.sh **单独签发**（本域不属于 `*.honeypani.fun`，**不能复用那张泛域名证书**；且 acme.sh 无 DNS API 凭据 → 走 HTTP-01 + webroot `/var/www/acme`） |
| nginx | `/etc/nginx/sites-available/team.fpigeon.fun.conf` + `sites-enabled/` 软链（仓库内权威副本 `deploy/nginx/team.fpigeon.fun.conf`） |
| 持久化 | `/opt/workhub/data` → 容器 `/data`（PB 库 + 上传物 + 迁移） |
| 资源上限 | `mem_limit`/`memswap_limit` **768m**（同值=禁 swap）、`cpus` **1.0**、`pids_limit` **256**（宿主 4 核 / 3.6G，同机另有 5 个容器；实测常驻约 60M / PIDs 25） |

### 5.2 部署步骤

1. 核对构建通过的提交、目标架构及镜像 revision。先拉取对应提交的镜像。遇到 401 时核实拉取权限并更新制品库登录，避免停机后才发现镜像不可用。
2. 首次部署按 [Compose 说明](../deploy/docker/README.md) 准备独立数据卷和受限的环境文件。升级时核对现有挂载路径，保留原凭据。普通升级保持清库开关和恢复放行开关为空。
3. 升级前停止写入并停止使用该卷的进程。备份完整数据卷，保留库、附件、卷根标记和凭据。验证备份完整性，在隔离目录用带恢复保护的入口验证恢复。检查失败时停止升级，保留原卷。
4. 使用已经核验的镜像重建，保留原卷。核对运行版本、`/api/health`、初始化状态、原账号登录、历史数据和 Agent 配对与撤销。已有库意外显示初始化页面时，先查挂载和迁移记录，切勿重新建号。

### 5.3 首次启动会做三件事（幂等，可安全重复）

建/更新超管（若给了凭据）→ 等 PB 与站点就绪 → **库内为空时**导入 `pb_setup/collections.json`。

**2026-12-12 起的新版入口保留现有业务数据。** 升级、容器重建、缺少或更换
`.workhub-fresh-start` 标记均不会自动清库。标记仅用于兼容旧镜像，读写异常时停止启动。

- 隔离恢复产生的 `RESTORE_REVIEW_REQUIRED` 会在任何卷写入前阻止启动并返回非零退出码。
  先核对恢复点后的操作、外部删除登记、草稿和附件，再按[隔离恢复说明](../deploy/docker/README.md#升级与隔离恢复)放行。
  旧版入口可能清空无标记的恢复目录，请勿直接用旧镜像挂载恢复卷。
- 只有确认手动重置时才会删除 `pb_data` 和同级的 `.admin-initialized`，保留迁移目录、
  `relay-token` 和 `.workhub-superuser`。独立 Agent 需要重新配对。
- `PB_SUPERUSER` / `PB_SUPERUSER_PASSWORD` 缺失时，entrypoint 自动生成随机凭据落盘（`data/.workhub-superuser`，0600，
  密码不进日志、不下发页面）并同步进 `process.env` —— 首启引导建号硬依赖它，缺了会 503 且库里没有账号，无人能登录。
- 仅在明确要清空全部业务数据并已备份时临时设置 `WORKHUB_RESET=1` + `WORKHUB_RESET_CONFIRM=DELETE-ALL-DATA`（两个都要给，缺一即忽略。
  ⚠️ 不可恢复，**执行完立刻从 compose 里去掉这两行**，否则每次重启都清库）。
- ⚠️ **`/data` 必须挂卷**：全删也不碰镜像，但删掉卷外的数据没有任何备份可救。


⚠️ **空库判据是「`collections.json` 里声明的集合一个都不存在」**，不是「有没有非 `_` 开头的集合」：
PocketBase 首次启动会**自动建一个 `users` 集合**（不以 `_` 开头），用后者会把全新空库误判成
「已有业务集合」而**跳过导入** —— 表现为站点能打开、但一张业务表都没有（2026-10-09 首次部署实测踩到）。
若已误判，补救：取超管 token 后 `PUT /api/collections/import`，body 为
`{"collections":[...], "deleteMissing":false}`（注意 `collections.json` 是**裸数组**，要包一层）。

⚠️ **`/data` 必须挂卷**，PB 的库与上传物都在里面。不挂卷则容器重建即丢数据。

### 5.4 核验公开注册与拥有者初始化

迁移 [1794355200](../pb_setup/pb_migrations/1794355200_reliability.js) 会把 `users.createRule` 设为 `null`，锁定直接注册。首次创建拥有者由服务端引导处理。只导入业务集合不能代替迁移。

- 升级后通过管理界面只读核对 `users` 的 Create rule 为 Locked，并确认已有库的 `/setup/status` 返回 `needsSetup: false`。
- 在隔离库运行发布检查，验证首个账号只能创建一次、匿名直接注册返回 403。不要向正式站提交试注册数据。
- 结果不符时暂停开放，检查实际使用的镜像、卷与迁移记录。禁止用重新初始化或清库修复规则。

## 6. 与其它部署通道的关系

| 通道 | 目标 | 状态 |
|---|---|---|
| ~~**源码部署**（`scripts/deploy.mjs` → `devtest`）~~ | 原测试/开发 | **已停用（2026-12-08）**：`npm run deploy` 与 `.deploy.env` 的 `DEPLOY_*` 不再维护，脚本仅作历史保留 |
| **镜像部署**（本文档） | 正式环境 | ✅ 唯一在役通道 |

镜像通道只把「Web 产物 + relay + PocketBase」打进容器，不改服务器上的源码目录、也不碰原测试环境的 nginx / systemd 单元（两者均已停用）。

## 7. 排错速查

| 现象 | 多半是 |
|---|---|
| CNB 流水线不触发 | 顶层键写成了 `main: tag_push:` —— 那匹配的是「名叫 main 的 Tag」 |
| `permission denied … docker.sock` | 当前用户不在 docker 组，加 `sudo` |
| 页面开了但 `/api` 全 404 | 容器外又套了只转发 `/` 的反代，把 `/api` 也带走了 —— 别套 |
