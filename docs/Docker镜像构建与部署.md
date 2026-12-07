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

两个刻意的设计：

- **`lock(wait: true)` 串行化**：连续两次 push 会并发构建，若「旧」构建最后推完，`latest` 会**静默退回旧镜像**。加锁让它们排队，保证最新的最后落地。
- **先推 sha 再推 `latest`**：中途失败时 `latest` 不会指向一个没推全的镜像。
- **tag 推送不触发 GitHub 镜像**：那是刻意的 —— tag_push 事件下检出的是该 tag 所在提交，会把 GitHub 的 `main` 推回退（详见 `.cnb.yml` 里 mirror 段的说明）。tag 的同步由「每日 03:00 兜底 + 通常伴随的 main 推送」覆盖。

> ⚠️ CNB 的**顶层键匹配的是「分支名或 Tag 名」**：写 `main: tag_push:` 匹配的是「名叫 main 的 Tag」，
> 会永不触发**且不报错**。要匹配所有 v 开头的 tag，只能写 `"v*":`。

## 4. 构建验证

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

```bash
# ① 无需登录：制品库随仓库公开，服务器直接 pull（若日后把仓库改回私有，pull 会 401）

# ② 落地编排文件与凭据（仅首次）
ssh <host> 'sudo mkdir -p /opt/workhub/data'
scp deploy/docker/docker-compose.yml <host>:/tmp/ && \
  ssh <host> 'sudo mv /tmp/docker-compose.yml /opt/workhub/'
# .env（600）里放 PB_SUPERUSER / PB_SUPERUSER_PASSWORD / WORKHUB_RELAY_TOKEN

# ③ 备份（升级前必做：2026-12-07 起，旧数据卷上「拉新镜像」会在启动前自动清库一次）
ssh <host> 'cd /opt/workhub && mkdir -p backups && sudo tar czf backups/data-$(date +%Y%m%d-%H%M).tar.gz data'

# ④ 拉镜像并启动 —— 以后每次更新只需要这两条
ssh <host> 'cd /opt/workhub && sudo docker compose pull && sudo docker compose up -d'

# ⑤ 验收
curl -sI https://team.fpigeon.fun/api/health | head -1                       # 200
curl -s -o /dev/null -w '%{http_code}\n' https://team.fpigeon.fun/_/        # 200（PB 管理台）
```

### 5.3 首次启动会做三件事（幂等，可安全重复）

建/更新超管（若给了凭据）→ 等 PB 与站点就绪 → **库内为空时**导入 `pb_setup/collections.json`。

⚠️ **全新起步（2026-12-07 起）：拉新镜像即全新产品，零手工操作。** `entrypoint.mjs` 内置一次性令牌
`FRESH_START_TOKEN`；启动时比对数据卷根的 `.workhub-fresh-start` —— 不匹配（或无标记）即判定为旧版数据卷，
**在 PB 启动前自动清库一次**并写入令牌；匹配则一个字节都不动。因此：

- 旧数据卷（例如 11-03 的 `bcda2f6`）第一次拉新镜像会**清空业务数据**，日志顺序是「清库完成 → 集合导入 → 站点已就绪」，
  集合导入显示的是「空库，开始导入集合」而不是「跳过导入」。这是预期，不是误重建。
- 清库只删 `pb_data` 与同级 `.admin-initialized`；**不删**迁移目录（代码）、`relay-token`（删了已接入 Agent 全部失效）、
  `.workhub-superuser`。
- `PB_SUPERUSER` / `PB_SUPERUSER_PASSWORD` 缺失时，entrypoint 自动生成随机凭据落盘（`data/.workhub-superuser`，0600，
  密码不进日志、不下发页面）并同步进 `process.env` —— 首启引导建号硬依赖它，缺了会 503 且库里没有账号，无人能登录。
- 手动再清一次：`WORKHUB_RESET=1` + `WORKHUB_RESET_CONFIRM=DELETE-ALL-DATA`（两个都要给，缺一即忽略；
  ⚠️ 不可恢复，**执行完立刻从 compose 里去掉这两行**，否则每次重启都清库）。
- ⚠️ **`/data` 必须挂卷**：全删也不碰镜像，但删掉卷外的数据没有任何备份可救。


⚠️ **空库判据是「`collections.json` 里声明的集合一个都不存在」**，不是「有没有非 `_` 开头的集合」：
PocketBase 首次启动会**自动建一个 `users` 集合**（不以 `_` 开头），用后者会把全新空库误判成
「已有业务集合」而**跳过导入** —— 表现为站点能打开、但一张业务表都没有（2026-10-09 首次部署实测踩到）。
若已误判，补救：取超管 token 后 `PUT /api/collections/import`，body 为
`{"collections":[...], "deleteMissing":false}`（注意 `collections.json` 是**裸数组**，要包一层）。

⚠️ **`/data` 必须挂卷**，PB 的库与上传物都在里面。不挂卷则容器重建即丢数据。

### 5.4 首次部署后必须做的一步：关闭公开注册

PocketBase 会自动创建 `users` 集合，其 **Create rule 默认为空 = 公开注册**。而本项目所有业务
集合的规则统一是 `@request.auth.id != ''`（登录即可读写全部，团队共用一份数据，**无 per-user 隔离**）。
两者组合的后果是：**任何能访问该域名的人都能自助注册，注册后立刻能读写全部业务数据。**

自用 / 小团队场景必须关掉（已在本项目正式环境执行，2026-10-09）：

```bash
# 取超管 token —— 密码让脚本自己在服务器上读，不进命令行、不进日志
PW=$(sudo grep '^PB_SUPERUSER_PASSWORD=' /opt/workhub/.env | cut -d= -f2-)
TOKEN=$(curl -s -X POST http://127.0.0.1:8790/api/collections/_superusers/auth-with-password \
  -H 'content-type: application/json' \
  -d "{\"identity\":\"deploy@nexus.local\",\"password\":\"$PW\"}" \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['token'])")

# 把 users.createRule 置为 null（= Locked，仅超管可建记录）
curl -s -X PATCH http://127.0.0.1:8790/api/collections/users \
  -H "authorization: $TOKEN" -H 'content-type: application/json' \
  -d '{"createRule": null}'
```

管理台等价操作：`/_/` → `users` → **Edit collection** → **API Rules** 标签 → **Create rule**
清空输入框后点右侧**锁形图标**（变 `Locked`）→ Save。

**验证**（应得 403）——这条要**双向验**才算数：

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<域名>/api/collections/users/records \
  -H 'content-type: application/json' \
  -d '{"email":"x@example.invalid","password":"12345678","passwordConfirm":"12345678"}'
# 关闭前 → 200（真的建出账号）；关闭后 → 403 "Only superusers can perform this action."
```

⚠️ **这条设置存在数据卷里（`data.db`），不在代码里** —— 换机器 / 重建空库 / **2026-12-07 起每次「拉新镜像」自动清库**之后都会回到「公开注册」，需重新执行一次。`pb_setup/collections.json` 是 28 个集合、**不含 `users` 条目**（users 由 PB 自动创建），所以导入 schema 也带不上它。首个账号改用页面首启引导创建（`/setup/user`，仅 `users` 为空时可用），**不要再在管理台手工 New record**。

⚠️ 别忘了核对**副作用**：PATCH 应当只改规则。改完比对 `fields` 与 `indexes` 的数量是否不变
（本项目的实测结果：字段 10/10、索引 2/2，未变）。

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
