# Web 版一体化镜像（前端 + relay + PocketBase）

> 部署到 VPS，浏览器打开即用。**不含手机端 / 桌面端（Tauri）**。
> 镜像由 CNB 流水线构建并推到 CNB 制品库，服务器只 `docker pull`。

## 镜像在哪

```
docker.cnb.cool/blueteam0715/workhub:latest          # main 分支的最新构建
docker.cnb.cool/blueteam0715/workhub:<短提交SHA>      # 对应某个提交（可追溯）
docker.cnb.cool/blueteam0715/workhub:v1.2.2          # 打 v* tag 时产的固定版本
```

部署前先确认有权限拉取对应提交的镜像。遇到 401 时核实制品库的登录状态和权限。

## 怎么跑

```bash
docker run -d --name workhub \
  -p 8080:80 \
  -v /srv/workhub/data:/data \
  -e WORKHUB_RELAY_TOKEN='<≥16 位随机串>' \
  -e PB_SUPERUSER='admin@example.com' \
  -e PB_SUPERUSER_PASSWORD='<≥8 位，首次启动用它建超管>' \
  -e PB_IMPORT_COLLECTIONS=1 \
  --restart unless-stopped \
  docker.cnb.cool/blueteam0715/workhub:latest
```

然后浏览器开 `http://<服务器>:8080`；PocketBase 管理台在同源 `/_/`。

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PUBLIC_PORT` | `80` | **容器对外唯一端口**（容器内由入口脚本做同源路由） |
| `WORKHUB_RELAY_TOKEN` | Compose 要求显式提供 | 仅用于共享兼容桥。直接运行站点时未设置则优先读取卷内文件，首次生成后持久保存。独立 Agent 使用各自的配对凭据。 |
| `PB_SUPERUSER` / `PB_SUPERUSER_PASSWORD` | 空 | 两者**同时提供**时，启动前自动 `superuser upsert`（幂等）。⚠️ 这两项是页面首启引导的硬依赖（`users.createRule` 是 Locked，页面建不出账号），但**留空也能用** —— 缺失时 entrypoint 自动生成随机凭据并落盘到数据卷 `.workhub-superuser`（0600），密码不写日志、不下发页面 |
| `PB_IMPORT_COLLECTIONS` | `0` | 设 `1` 时，**仅当 `collections.json` 里声明的集合一个都不存在**（= 全新空库）才导入 |
| `PB_DATA_DIR` | `/data/pb_data` | PB 数据库目录 —— **必须挂卷**，否则重建即丢数据 |
| `PB_HTTP` | `127.0.0.1:8090` | PB 监听地址（容器内回环，不对外） |
| `PORT` / `HOST` | `9001` / `127.0.0.1` | 内部 serve.mjs 的端口/地址（不对外） |
| `WORKHUB_ADMIN_USER` / `WORKHUB_ADMIN_PASSWORD` | 空 / 空（compose 默认） | **兜底管理员**（2026-12-07 起需配合下一项才生效）。`users.createRule` 是 Locked，只能由服务端建 |
| `WORKHUB_ADMIN_BOOTSTRAP` | 空 | 设 `1` 时才按上面两项建号。**默认不建** —— env 建号会让 `users` 非空，页面首启引导随即不出现，用户永远没机会自己设账号密码与工作空间名。留着账号密码但不给这个开关**不会**建号，也**不会**挡引导 |
| `WORKHUB_RESET` / `WORKHUB_RESET_CONFIRM` | 空 / 空 | **手动清库**。仅当确实要放弃全部业务数据时临时同时配置两项。执行后立刻移除两项并重建容器，以免再次清库。 |
| `WORKHUB_RESTORE_REVIEWED` | 空 | 隔离恢复核对通过后才能显式传给入口进程，默认 Compose 配置不会转发此变量。 |

### 卷

只有 `/data` 一个：里面是 PB 的 `pb_data`（库 + 上传物）与 `pb_migrations`。
**其它东西都在镜像里**（前端产物、relay、PB 二进制、pb_hooks），换镜像即换代码。

## 路由（为什么只需要暴露一个端口）

| 路径 | 去处 |
|---|---|
| `/api` 、`/api/**` | PocketBase |
| `/_` 、`/_/**` | PocketBase（管理台） |
| `/setup/status` 、`/setup/user` | `scripts/serve.mjs`（首启自助注册，见下节） |
| 其余（含 `/relay` 与 WebSocket 升级） | `scripts/serve.mjs`（`dist/` 静态站 + 同源 relay） |

**同源是硬要求**：前端用相对路径请求 `/api/...`，PB 与页面不同源会跨域并撞 CSP。
所以不要在容器外再套一层只转发 `/` 的反代 —— 那会把 `/api` 也带走。

## 首启初始化（自助设账号）

全新空库（`users` 集合 0 条）第一次打开站点，页面显示「初始化工作台」：填用户名（3–32 位，
字母/数字/下划线/点/横线）、密码（≥8 位）、确认密码、**工作空间名称** →「创建并进入」，
建完直接登录。账号与工作空间在**同一事务**里落库，不会留下「有账号没工作空间」的半成品库。

- **只在首启窗口可用**：判据是「`users` 为空」。建出第一个账号后 `/setup/user` 一律 409，
  接口自动失效，没有额外开关要关。
- 创建动作走**超管凭据**（`PB_SUPERUSER` / `PB_SUPERUSER_PASSWORD`，容器内继承，页面拿不到）。
  这两项没配也**不影响引导** —— entrypoint 会自动生成随机凭据并落盘（见下一节）。
- 登录标识始终是**邮箱**：前端把用户名补成 `<用户名>@workhub.local` 再登录，`identityFields` **不需要**改动。
  首启时后端会 best-effort 补一个 `username` 展示字段，补不上也不影响建号。
  已有部署无需任何配置（旧的 `patch-users-auth` 脚本已删除）。
- 与 `WORKHUB_ADMIN_USER/PASSWORD` **不冲突，但前者优先**：只有额外给了 `WORKHUB_ADMIN_BOOTSTRAP=1`
  才会先建出账号，首启引导随即不再出现。二者取一的建议见上一节环境变量表。

## 升级与隔离恢复

空卷在首次启动时自动初始化。已有卷升级时保留数据库、附件和改密标记。卷根的
`.workhub-fresh-start` 仅用于兼容旧镜像，缺失或过期时自动补齐。标记路径异常、
无法读取或写入时入口会报错退出。升级前请保留完整冷备份。

**不要把隔离恢复目录交给仍会自动清库的旧镜像（包括 12 月 8 日部署的版本）。** 旧入口可能把缺少卷根标记的
恢复目录当作旧卷清空。请使用带恢复保护的新版入口，核对镜像版本后再挂载。

1. 运行 `pb_setup/snapshot.py restore --source <备份目录> --target <空目录> --isolated`。
   目标对应 `PB_DATA_DIR`，脚本写入 `RESTORE_REVIEW_REQUIRED` 并轮换数据世代。
2. 保持环境隔离，核对恢复点、附件、恢复点以后的操作、外部删除登记和未提交草稿。
   入口会在任何卷写入前拒绝启动并返回非零退出码。重置开关不能跳过核对。
3. 核对通过后，留存核对记录并归档移走该次恢复标记。也可在已核对的隔离环境中仅为本次启动
   向入口进程传入 `WORKHUB_RESTORE_REVIEWED=1`，标记仍然保留。移除变量后再次启动仍需核对。
   不要将该变量持久化或同时启用 `WORKHUB_RESET`。
4. 验证数据完整、已删除资料未重新出现、旧世代凭据失效，再开放访问。

## 手动清空业务数据并重走引导

**不可恢复。** 只有在已经核验备份且确实要清空全部业务数据时才使用。
双变量确认后会删除 `pb_data` 和同级的 `.admin-initialized`，保留迁移目录、
`relay-token` 和 `.workhub-superuser`。独立 Agent 授权位于数据库内，清库后需要重新配对。

```bash
cd /opt/workhub
# 1) 临时打开清库开关（两个都要给，缺一即忽略）
sudo sed -i 's|^\( *WORKHUB_RESET:\).*|\1 "1"|; s|^\( *WORKHUB_RESET_CONFIRM:\).*|\1 DELETE-ALL-DATA|' docker-compose.yml

# 2) 重启
sudo docker compose up -d
sudo docker logs -f workhub     # 看到「清库完成」与「站点已就绪」后 Ctrl-C

# 3) ⚠️ 立刻关掉开关，否则每次重启都会清库
sudo sed -i 's|^\( *WORKHUB_RESET:\).*|\1 ${WORKHUB_RESET:-}|; s|^\( *WORKHUB_RESET_CONFIRM:\).*|\1 ${WORKHUB_RESET_CONFIRM:-}|' docker-compose.yml
sudo docker compose up -d
```

不要手工 `rm -rf ./data` —— 容易漏掉与 `pb_data` 同级的 `.admin-initialized` 标记
（留着页面会以为已改过初始密码），也容易误删卷里别的东西。

## 关于超管凭据

**留空也能用**。`PB_SUPERUSER` / `PB_SUPERUSER_PASSWORD` 缺失时，entrypoint 会自动生成一组
随机凭据并落盘到数据卷的 `.workhub-superuser`（0600）—— 密码不写日志、不下发页面。
理由：引导建号硬依赖超管凭据，缺了会 `/setup/status` 503 + 库里没有任何账号 = 无人能登录，
而部署方不该为了「能进门」去改服务器配置。只有需要固定超管账号时才显式填这两项。

清库后**不需要**清浏览器站点数据。Web 端是「服务端唯一真源」模式（`isServerFirstWeb()`），
浏览器里的 IndexedDB 只是**缓存镜像**，不是数据源：

- 库名按会话隔离：`nexus-cache:<server+owner+generation+schema>`（`src/storage/clientSession.ts`）。
  清库后 PB 重建，`command_state.generation` 由迁移用 `$security.randomString(32)` **重新随机生成**，
  会话 key 随之改变 → `selectCacheDatabase` 换到一个**全新空库**，旧缓存根本不会被读到。
- 写入一律先提交服务端（`src/storage/serverFirst.ts`），本地旧数据**不会**被推回去。
- 就算读到了旧库，快照完成后也会整表清空：`for (const table of SYNC_TABLES) await target.table(table).clear()`
  （`src/storage/clientMirror.ts`）。
- 引导判据走服务端 `/setup/status`（`users` 计数），与浏览器里有没有旧 token 无关；
  旧 token 只会 `refreshToken` 失败然后落到引导。

所以清库重启后直接打开网页就是「初始化工作台」，无需任何浏览器侧操作。
（只有 Tauri 手机/桌面端的本地优先模式才需要考虑设备上的数据。）

业务数据全部清零；已接入的 Agent 配对记录也在库里，需要在设置页重新生成配对码
（`WORKHUB_RELAY_TOKEN` 本身在数据目录外，不受影响）。

## 排错

| 现象 | 多半是 |
|---|---|
| 容器起来但页面 404 | `/app/dist/index.html` 缺失 → 镜像构建有问题，去看 CNB 构建日志 |
| `/api/health` 502 | PocketBase 没起来 → 看容器日志里 `[entry]` 与 PB 自己的输出 |
| 页面能开但数据全空、控制台 404 | `/api` 没被代理到 PB → 确认用的是本入口（而不是直接把 `serve.mjs` 当 entrypoint） |
| 重建后 Agent 接入异常 | 核对卷挂载、数据世代、凭据撤销状态及服务端执行器。旧共享桥还需检查共享配置是否改变。 |
| 重建后数据没了 | `/data` 没挂卷 |
| **站点能开，但一张业务表都没有**（`/api/collections` 里只有 `users`） | 首启空库判据被 PB 自建的 `users` 集合误判 → 补救步骤见 `docs/Docker镜像构建与部署.md` §5.3 |
| `docker pull` 报 **401 Unauthorized** | 核对制品库访问权限和登录有效期，使用有拉取权限的账号重新登录。 |
| 用 `curl -H 'Host: …' https://127.0.0.1/...` 测站点得到 404 | 该写法**只改 HTTP 头、不改 TLS 的 SNI**，nginx 按 SNI 路由到了默认 server → 要用真域名测 |

## 为什么手机端（Tauri）不在这个镜像里

- `.dockerignore` 把 `src-tauri/` 挡在构建上下文之外（Rust 壳、原生图标都不进镜像）；
- `vite.config.ts` 的 `tauriCspPlugin` **按 `TAURI_ENV_PLATFORM` 自判**，容器构建里该变量不存在 → 插件空转，产物就是纯 Web 版；Dockerfile 里还显式清了一遍做防御；
- `src/platform/env.ts` **保留**：它是纯 `window` 判定的运行环境探测，Web 端也在用，删了会连带 Web 构建一起坏。
