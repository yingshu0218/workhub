# 寻鸽工作台 · 开发进度文档

> **本仓库的唯一进度事实来源。** 所有人（含 AI 开发代理）推进或变更任何开发工作，必须在**同一个 commit** 里同步更新本文件对应状态。CHANGELOG 记录版本级交付，逐项实施记录以本文件及 Git 提交历史为准。
>
> **当前口径（2026-12-08）**：工作台在宽屏分为左右两列。左侧是今日待办事项、笔记字数和应用热力图，右侧是收藏的笔记、近期笔记和近期账单。联系人时间线依据事件关联组织，操作日志位于设置区。专注、网页随手记录、旧速记及健康分已退役。仓库 `main` 为 `1384cee`；**devtest 已于 2026-12-08 停用，项目不再有独立测试环境** —— 变更按「拉新镜像即全新产品」直接上正式站（现运行 11 月 3 日的 `bcda2f6`）。[正式站台账](正式站状态与上线清单-20261026.md)

**最后更新**：2026-12-08（同步 3 个待办/时区提交并部署；APK 重建）

- CNB 侧新增 3 个提交（`3b75f29` 截止日期快捷按钮与侧栏折叠动画、`5ee2cae` 首页只看今天 + 逾期改「已过期」预设清单、`7f27c94` 修两处日界/逾期判据不一致），共 17 文件 +1023/-177，其中 9 个生产代码文件。本地 `--ff-only` 快进到 `7f27c94`。
- **无 schema / 迁移 / pb_hooks / 依赖 / 原生壳改动** → 部署只换前端产物，不涉及 schema 升级。
- 正式站部署 `7f27c94`（18:59）：先备份 `backups/data-20261208-185850.tar.gz`（17 MB，**已含用户数据**）→ pull → up -d → healthy 4×2s。日志**无「清库」字样**（`.workhub-fresh-start` 令牌匹配，一个字节未动），`/setup/status` 仍为 `{"needsSetup":false}`，账号与数据保留。主包指纹 `index-D12ctVWW.js` → `index-CxYEo8nV.js`，确认新构建生效；`/`、`/setup/status`、`/api/health`、`/sw.js` 全 200。
- ⚠️ **制品库 401 当天第二次**（`docker compose pull` → `unauthorized`）：`~/.cnb/token` 的 OAuth token 约 1 天有效，每次部署前若 401 就先重登 `docker login docker.cnb.cool -u cnb --password-stdin`。这已是常态，不是镜像缺失。
- **APK 重建**：GitHub `main` 同步 `8404baf → 7f27c94`（走 SSH —— HTTPS 通道被本机系统代理 `127.0.0.1:8080` 挡成 502，`git@github.com` 22 端口正常）。`android-apk` run `48045240816`（arm64 + release）**成功**，6m49s，产物 11.7 MB、仅 `arm64-v8a`、含签名块，已覆盖本地 `~/Downloads/nexus-apk-20261208/apk/universal/release/`。

**上一轮**：2026-12-08（正式站按全新项目上线；Android APK 构建成功）

- **正式站已部署 `6fc1b4c`**（2026-12-08 01:44，容器重建后 healthy）。旧数据卷没有 `.workhub-fresh-start` 标记，entrypoint 按设计**自动清库一次**：日志「清库完成 → 超管凭据就绪（来源：环境变量）→ PocketBase 已就绪 → 28 个集合均已存在，跳过导入（幂等）→ 站点已就绪」。
- 集合由**迁移链**在空库上建出，`collections.json` 导入因此幂等跳过；`npm run check:schema`（默认已切正式站）复核**远端 28 个业务集合与本地完全一致**。
- `/setup/status` → `{"needsSetup":true}`，`users` 集合 0 条 —— 首启引导就位，等用户在页面自己设账号、密码与**工作空间名称**。
- 公开注册：实测匿名 `POST /api/collections/users/records` → **403**，`users.createRule` 为 null（Locked），字段 11 / 索引 2 不变。⚠️ 关键是**没有在空库上做「关闭前 200」的探测** —— 那会真的建出账号、把首启引导挡掉；只做了关闭后单侧验证。
- 部署前备份：`backups/data-20261208-014421.tar.gz`（19 MB）+ `docker-compose.yml.bak-20261208-014421`；新 compose 已换上（差异仅为注释与本轮新增的 4 个默认空变量，无端口/卷/镜像变化）。
- 插曲：首次 `docker compose pull` 报 **401 Unauthorized** —— CNB 制品库凭据过期。重登 `docker login docker.cnb.cool -u cnb --password-stdin` 后 pull 成功。这条是常态，别再当成镜像不存在。
- 公网复核：`/`、`/setup/status`、`/manifest.webmanifest`、`/sw.js`、`/api/health`、`/_/` **全部 200**。
- **Android APK**：CNB → GitHub 镜像同步已于 11-01 停用（`.cnb.yml` 里 mirror 引用摘掉），本次按现状**本地双推**（`f8206e6..6fc1b4c`）。GitHub Actions `android-apk` 以 `workflow_dispatch`（abi=arm64、release）运行 `47881111580` **成功**，产物 `app-universal-release.apk` 12 MB、仅 `arm64-v8a`、含 `APK Sig Block 42`（已签名），已下载到 `~/Downloads/nexus-apk-20261208/apk/universal/release/`。
- ⚠️ **GitHub 副本不会自动跟随 CNB**：以后每次改代码都要 `git push origin main && git push github main` 两次，否则 APK 构建会用旧代码。

**上一轮**：2026-12-08（devtest 停用清理 + 工具数复核）

- 用户确认 **devtest 不再使用**：项目此后不设独立测试 / 预发环境，变更按「拉新镜像即全新产品」直接上正式站。凡把 devtest 当**现行环境**的表述已全部清理：状态表「版本 / 测试环境 / 服务端 Schema / 个人 Agent 配对」四行改口径，「测试环境」行改为「已取消」；历史轮次里的 `devtest` 统一加「原」字前缀（保留当时发布事实，不再暗示可访问）。
- 文档降级：`docs/开发测试环境说明.md` 标题改为「（已于 2026-12-08 停用）」并加停用横幅，`docs/README.md` 把它从「活文档」移到归档区；`docs/部署指南.md` 整篇标为历史实录（源码 scp 那套不可照做）；`docs/Docker镜像构建与部署.md §6` 通道表把源码部署划掉、只剩镜像一条；`deploy/docker/README.md` 与 `AGENTS.md` 无需改动（本就不含 devtest 口径）。
- 代码侧收口：`npm run check:schema` 默认段从 `DEPLOY_*`（原测试站）切到 `PROD_*`（正式站），`--legacy` 保留旧段供历史核对；`scripts/deploy.mjs` 头部标「已停用、不要执行」（`package.json` 早已无 `deploy` 入口）；`agent-setup.mjs` / `acceptance.mjs` / `serve.mjs` 里以测试站为默认示例的注释一并改掉。
- **工具数复核**：`node scripts/gen-skills.mjs` 重新生成后与仓库**零差异** → 静态目录 **50 个业务工具**（域：read 28 / crm 5 / fin 4 / todo 4 / note 4 / project 3 / link 2；风险：low 34 / medium 10 / high 6）。`relay/server.mjs` 在 `tools/list` 里**无条件**追加内置 `confirm_preview`（票据只能由 relay 签发），故上限 **51 项**；实际可见数按凭据能力与部署域过滤（12-04 实测全域 48、仅 `todo:read` 5）。据此修正 `docs/skills/README.md` 那句「有可确认写入时才附 `confirm_preview`」（实际无条件），并在 `AGENTS.md §8` 补齐上限口径。
- 完整门禁 1305 项通过、7 项跳过；`tsc -b` 与 `eslint src` 无报错。

**上一轮**：2026-12-07（拉新镜像即全新产品，上线路径零手工操作）

- 用户要求「重新拉取镜像部署后就是一个全新的产品」，且不做任何手工操作。`1384cee` 用镜像内置的一次性令牌 `FRESH_START_TOKEN` 取代人工开关：数据卷根存 `.workhub-fresh-start` 记录已生效令牌，启动时比对 —— 不匹配（或无标记）即判定旧版数据卷，清库一次并写入令牌；匹配则一个字节都不动。因此容器重建、`up -d`、升级到同令牌的镜像都不会再丢数据。
- 令牌刻意是**显式常量、不读环境变量**：部署方改配置时没有能力在不知情下触发不可恢复的删除。标记必须放在数据卷根而非 `pb_data` 内 —— 放里面会被清库自己删掉，导致每次重启都判定「未初始化」而重复清库。
- 超管凭据自动兜底：`PB_SUPERUSER/PASSWORD` 缺失时自动生成随机凭据落盘（0600，密码不写日志、不下发页面），并同步进 `process.env`（`serve.mjs` 靠环境变量继承，漏了这步引导仍拿不到）。此前 compose 默认留空 → `/setup/status` 503 且库里没有账号 = 无人能登录，而部署方不该为了「能进门」去改服务器配置。
- 前一提交 `ce8c969` 的两步保留：`ensureAppUser` 改为 `WORKHUB_ADMIN_BOOTSTRAP=1` 显式 opt-in（`users` 非空会挡掉首启判据，留着账号密码不再有副作用），且集合导入必须先于建号（`initialize` 要写 `workspaces`，该表由迁移链创建）。手动 `WORKHUB_RESET=1` + `WORKHUB_RESET_CONFIRM=DELETE-ALL-DATA` 保留为受控入口。
- 撤回一条错误指引（`a8c83a7`）：上一版 README 让人清库后手工 Clear site data，那是把**本地优先模式**的直觉套到 Web 端。Web 走 `isServerFirstWeb()`，浏览器 IndexedDB 只是按会话隔离的缓存镜像（`nexus-cache:<server+owner+generation+schema>`），清库后 `command_state.generation` 重新随机生成，会话 key 随之改变 → 换到全新空库；写入一律先提交服务端，旧数据不会被推回去；引导判据只看服务端 `users` 计数。
- 清库范围保守：只删 `pb_data` 与 `.admin-initialized`；不删迁移目录（代码）、不删 `relay-token`（删了已接入 Agent 全部失效）、不删 `.workhub-superuser`。恢复环境拦截从文件顶层移到清库之后，否则曾标记待核对的卷「拉新镜像」会直接启动失败。
- `scripts/__tests__/entrypointReset.test.mjs` 扩到 23 项（原 10 项）：清库范围用子进程在临时目录实测删了什么、没删什么，凭据落盘与「密码不进日志」也是实测。五处反向变异（标记放错位置、连带删 relay-token、凭据不同步 env、拦截放回顶层、令牌改读环境变量）全部转红。完整门禁 1305 项通过、7 项跳过；`tsc -b` 与 `eslint src` 无报错。
- ⚠️ `ce8c969` 与 `1384cee` 两个提交都只改 `deploy/`、`scripts/`，未更新本文件；文档缺口由本次修订补齐。

**上一轮**：2026-12-07（首启引导可设置工作空间名，本机候选）

- 首启引导新增「工作空间名称」字段：用户第一次进入时自己给工作空间起名，名字随建号请求一起下发，服务端 `commands.js#initialize` 在**同一事务**里落 `workspaces` 集合的 `ws-main` 记录。缺任何一半都不算初始化完成，不会留下「有账号没工作空间」的半成品库。判据仍是「`users` 为空」，建出第一个账号后引导自动关闭。
- 工作空间名的唯一真源改为服务端 `workspaces` 表（该表本就在 `SYNC_TABLES` 里），**跨设备一致**。此前名字散落三处且互不同源：侧栏与灵感页写死 `'Nexus Workspace'`、identity 档案存 `'个人空间'`（仅本机）、种子写 `'青枫工作室'` —— 用户改不了，换设备还会变回去。
- 新增 `src/repositories/workspaces.ts` 与 `src/modules/workspace/hooks.ts`；侧栏副标题、灵感页副标题、个人主页统一读 `useWorkspaceName()`。`Identity.workspace` 字段与外观页那个仅本机的「工作区名」输入框一并移除 —— 两份真源必然漂移。
- 设置页「账号与服务器」新增工作空间改名面板：写服务端记录，保存后由 liveQuery 自动刷新侧栏与灵感页。记录不存在时改名会**顺带建出来**，老实例不必先手工造记录。空串与超长名（>40）在客户端与服务端双侧拦截且不落库。
- 新增 22 项回归：服务端校验 6 项（含与客户端常量的漂移断言）、引导表单 3 项、工作空间读写 9 项、钩子产物契约 3 项。已做反向变异验证：去掉 trim、记录不存在时不建、读取不回落默认名，三种改法均使测试转红。完整门禁 1283 项通过、7 项跳过，`tsc -b` 与 `eslint src` 均无报错。
- 随后 `093b651` 清掉同一新模块里两个只被测试引用的导出（`ensureWorkspace` / `readWorkspaceName`），并把 `workspaceRepo` / `getWorkspace` 收为模块私有：凭空补一条记录只会把「首启没落库」这个真问题掩盖掉。测试改为直接驱动真实 hook，新增「改名后实时联动」判据；两种变异均转红，门禁 1282 项通过。

**上一轮**：2026-12-07（修复被误删的 PB 钩子运行时导出，本机候选）

- `6d9d349` 清理「零引用导出」时按「全仓仅出现在自身定义行」判定，漏掉了 `pb_setup/pb_hooks/*.js` 这类**运行时 require 产物的消费者**，误删 `checkCommand`、`resolvePersonal`、`financeRows`、`personalLinks`、`otherEndpoint`、`pickFields`。TS 侧全绿（没有任何 `.ts` 引用它们），但 Docker 构建会跑 `build:commands` 重新生成产物，PB 钩子运行时会直接崩（`core.checkCommand is not a function`）。
- 已全部恢复，并新增 `scripts/__tests__/coreContract.test.mjs`：扫描宿主文件真实的 `core.<name>` 用法并断言产物里有对应导出，同时锁住「产物与源码同步」。重新应用误删后该测试转红并逐个列名。

**上一轮**：2026-12-07（侧栏导航新增滑动位置指示器，本机候选）

- 新增 `useNavIndicator` / `NavIndicator`：侧栏菜单切换时，左侧竖条从旧位置滑到新位置，取代此前「色块原地换底色」的切换方式。主导航区与设置区各挂一个实例 —— 两区之间隔着分割线，共用一个会让竖条横穿分割线去追另一个区的激活项。
- **为什么是竖条而不是原型的「背景滑块」**：侧栏激活态底色是刻意分成三套的（工作台实心 primary + ring、灵感闪现渐变 + border、其余 primary-fixed），且四套皮肤各自接管 `.app-nav-link.is-active` 的圆角 / 描边 / 硬投影。滑块底色与它们叠加会出现「底色上又盖一层底色」、渐变被盖掉、硬投影失去参照物。竖条只回答「当前在哪个菜单」，不参与底色与形态，因此与三套激活态、四套皮肤全部正交。
- **只动 transform 与 opacity**：竖条高度固定 20px 并在激活项内垂直居中，不跟随菜单项高度（灵感闪现带 border，比常规项高 2px）—— 跟高度走就得过渡 `height`，那是一条布局属性动画。竖条 `aria-hidden` + `pointer-events: none`，激活态语义仍由 `aria-current` 承担。
- 首帧 `data-ready="false"` 不滑动：冷启动时竖条若从侧栏顶部一路滑下来，那是加载噪音而非状态表达。`prefers-reduced-motion` 与 `data-motion=off` 两处都单独停掉它的 transition（transition 不受 `animation: none` 管辖）。
- cyber 皮肤原把霓虹标画在 `.app-nav-link.is-active::before` 上，与指示器**同形同位** —— 两者并存会在激活项左侧出现两个霓虹标。故静态标改为 `content: none`，霓虹发光整体移交给滑动指示器。pixel 皮肤指示器转直角、cartoon 加粗成胶囊，与各自激活态形态一致。
- 新增 14 项回归（4 项已反向验证旧实现下会红）。浏览器实测：竖条垂直中心与激活项中心差 0.14px、滑动轨迹平滑（113→258→304→322→337）、跨区切换时另一区正确隐藏、cyber 下只剩一个霓虹标、零控制台错误。完整门禁 1264 项通过、7 项跳过，Web 构建通过。

**上一轮**：2026-12-07（首页待办接入行退场与数字滚动，本机候选）

- 首页今日待办卡接入 `useRowExit`：打勾完成后该行留在**原组原位置**淡出并收拢高度，不再「啪」地消失、下方行同时上跳。两组各接一个实例，退场行不跨组跳动；判空改用含退场行的计数，打勾最后一条时列表容器不再被整块卸载，空态等退场播完才出现。退场行彻底不可交互（`pointer-events-none` + 按钮 `disabled` 双防线），避免用过期快照覆盖当前记录。
- 新增 `useCountUp` / `AnimatedNumber` 并接入首页笔记字数：冷启动时数字从 0 滚到最终值，取代「—」直接跳成结果。只在首次取值播一次，后续新增笔记直接显示最新值；`prefers-reduced-motion` 与 `data-motion=off` 下同步落定，与 `usePresence` / `useRowExit` 共用 `isMotionOff()` 这一处降级判定。
- 新增 15 项回归：首页退场 5 项（并反向验证旧实现下 4 项会红）、数字滚动 10 项。完整门禁 1250 项通过、7 项跳过，Web 构建通过。

**上一轮**：2026-12-07（清理确证零引用的导出与旧轮询入口，本机候选）

- 移除 21 处全仓零引用的导出符号：`toolRisk`、`checkCommand`、`financeRows`、`resolvePersonal` 与三个重导出别名、`moneyAmount`、`isWeb`、`exportActivityData`、`quickNoteRepo`、`habitLogRepo`、`todoListRepo`、`workspaceRepo`、`projectMilestoneRepo`、`moduleConfigRepo`、`SYNC_TONE_TEXT_CLASS`、`startServerFirstLoop`、`stopServerFirstLoop`、`autoConfigureSameOriginSync`、`pbPing`，并连带清掉因此失去使用者的 `minorUnits` / `loopTimer` / `installConvergeRunner` / `isHealthPayload` / `DEFAULT_SETTINGS` 导入。
- 判据是「该符号在全仓（含测试）仅出现在自身定义行」。退役功能的数据层未动：`quickNotes` / `habitLogs` / `workspaces` / `moduleConfigs` / `todoLists` 的表名字符串仍被 `remoteNormalize.ts`、`mergeRemote.ts`、`trash.ts`、`moduleTheme.ts` 动态引用，类型定义与回收站清单保持原样。
- 完整门禁 1235 项通过、7 项跳过，与清理前一致；`tsc -b` 与 `eslint src` 均无报错。

**上一轮**：2026-12-04（首页两列布局已部署至原 devtest）

- 宽屏将今日待办事项、笔记字数统计和应用热力图纵向排在左列，收藏的笔记、近期笔记和近期账单排在右列。窄屏按同样顺序显示一列。
- Ego 使用本机合成数据核对 1440×900 和 1024×768 的两列排布及 390×844 的单列排布，三个宽度均无横向溢出。完整门禁 1235 项通过、7 项跳过，Web 构建通过。
- 北京时间 11:23:28 发布 Web 提交 `647b9eb`。公网 58 个网页响应逐项核对 SHA256，服务进程保持运行。[发布记录](开发测试环境说明.md#12-04-首页两列布局)

**上一轮**：2026-12-04（首页右侧列表已部署至原 devtest）

- 宽屏右侧依次显示收藏的笔记、近期笔记和近期账单，窄屏在概览下方沿用同一顺序。收藏保留整组记录、标签筛选入口和卡片内滚动。近期笔记和账单各最多五条。移除首页的近期联系人及专用查询。
- Ego 使用本机合成数据核对 1440×900、1024×768 和 390×844 的列顺序、收藏滚动范围及三组记录的详情跳转。完整门禁 1235 项通过、7 项跳过，Web 构建通过。

- 北京时间 10:50:59 将提交 `d187c2b` 发布至原 devtest，前后端版本为 `dashboard-lists-20261204-d187c2b`。58 个网页响应和 9 个服务端文件逐项核对 SHA256。公网入口和测试账号登录、客户端状态、热力图查询通过。[发布记录](开发测试环境说明.md#12-04-首页右侧列表)

**上一轮**：2026-12-04（首页新增近期记录）

- 宽屏右侧依次显示近期笔记、近期记账、近期联系人，窄屏接在概览下方。每类最多五条，分别按笔记更新时间、流水发生时间和联系人最近联系时间倒序。未联系的联系人按建档时间归入列表。每条可打开对应详情。
- 笔记汇总、收藏和近期列表共用一次正文游标。近期流水从发生时间索引取数，旧流水沿用账本币种。近期联系人沿用联系人列表的黑名单规则。近期列表只输出展示字段，日期按上海时间显示。
- Ego 在 1440×900、1024×768 和 390×844 查看本机合成数据，核对单列布局和横向滚动范围，通过列表打开了笔记、流水凭证和联系人资料。完整门禁 1235 项通过、7 项跳过，Web 与服务端构建通过。

**上一轮**：2026-12-04（首页、联系人与 MCP 代码质检，本机候选）

- 首页待办按上海自然日分组，截止时刻、逾期天数和今日完成数使用同一时区。Ego 设为洛杉矶后，上海当日 00:30 正确归入今日，次日 00:30 只计入未完成总数。当天完成三项后，连同凌晨已完成的一项，空态显示四项。同一组数据各闲置 32 秒，旧页面替换了两个分组标题，候选页面保留原节点。
- 删除旧联系人详情、旧时间线和画布、旧设置面板及浏览器桥启动器。现行联系人图谱使用稳定的边 ID 定位来源。其中 15 个应用源码文件已移除。Ego 核验了联系人搜索、档案、个人与全体时间线、事件配色、图谱来源跳转、首页建笔记、收藏切换和移动端操作日志。
- 通用建联和旧 CRM 工具共用事务内判重。Ego 在真实 PocketBase 上反向重提同一关系，原有实现丢失来源并增加一次业务改动。候选保留原边和来源，产生零次业务改动。旧工具直接确认和重试可取回同一回执。10 个兼容读工具共用一份注册。按笔记类型搜索从读取 6 张业务表及 1 份设置降至只读笔记表，空类型列表不发起存储读取。
- 静态目录有 50 个业务定义。Ego 实测现行默认权限的 HTTP MCP 目录由 49 项降为 48 项，仅读待办 5 项。带历史习惯读取能力的全域测试凭据可见 49 项。配对码二次兑换、撤销后的原 token 都返回 401。技能生成两次，52 份文件逐字节一致。
- 设置中的接入记录会取消过期读取。Ego 暂缓首屏的真实列表响应，生成配对码后再放行旧响应，刚生成的记录仍可见并能撤销。像素皮肤的选择器已恢复，同一裸面板的浏览器实测值从 8px 圆角、0px 边框变为直角、3px 边框。
- 真实协议回归通过 43 组，其中个人助手 23 组、退役功能 5 组、增量同步 9 组、双客户端 6 组。双客户端夹具给 PocketBase 与 Relay 传入同一组测试域，并支持指定临时目录。macOS 系统 Python 的 SQLite 在只读打开已关闭的 WAL 库时失败，这次备份和恢复回归使用本机已有的 Homebrew Python 3.12。
- 完整门禁通过，1233 项通过、原有 7 项跳过，ESLint 无告警。Web 与服务端均构建成功。Vite 仍提示现有模块混合引入和 Zod 的打包注解。与本轮开始时的工作区相比，应用源码净减 5,506 行（`src/` 与 `relay/`，不含测试），相同配置构建的 Web JavaScript 合计由 1,701,304 字节降至 1,695,355 字节。
- 本轮候选面向代码分支交付。原测试站（已停用）最近的发布登记为 08:00 的 `overview-20261204-c71c7518dffc`。本机新增安装 0 项。结束时已关闭 Ego 验收空间和临时服务，清理本轮合成库、构建副本、复用的 PocketBase 0.40.2 临时可执行文件及其 7 个临时符号链接，合计约 155 MiB。

**上一轮**：2026-12-04（首页笔记与应用热力图已同步至原 devtest）

- 首页四区同屏。待办和收藏长列表在卡片内滚动，右上角提供「新建笔记」。笔记字数汇总未删除笔记正文中除空白外的字符，沿用编辑器口径。
- 笔记列表提供星标，收藏使用已有的「收藏」标签同步，首页收藏项直达原笔记。旧空标签可读取；取消收藏仅移除收藏标签，其他标签及正文继续沿用。
- 应用热力图按北京时间统计近 12 个自然周。每次产生记录变更的已提交操作计一次，格子可点击或用方向键查看每日次数。查询只对拥有者返回日期和计数。
- Web 和服务端构建通过，全量门禁 1260 项成功、7 项跳过，真实 PocketBase 个人协议 22 组通过。合成环境验证 24 条待办、16 条收藏、软删笔记排除、星标往返和每日计数。
- 北京时间 08:00 同步 `overview-20261204-c71c7518dffc` 至原 devtest，58 个网页响应及 8 个服务端文件逐项 SHA256 一致。已在实站 1280×720、375×667、320×568 验证四区同屏和收藏入口。[发布记录](开发测试环境说明.md#12-04-首页笔记与应用热力图)

**上一轮**：2026-12-04（联系人时间线与折叠侧栏已同步至原 devtest）

- 工作台保留「新建笔记」，一屏显示今日待办、事件跟踪和联系人概览。窄屏用三个按钮切换同一显示区。折叠后的 56 像素侧栏顶部只显示居中的展开按钮，菜单及下方设置图标同列对齐。悬停展开时主内容位置固定。
- 联系人时间线先按存活联系人、事件和有效关联筛选，再按发生时间分页。支持联系人、事项和日期筛选；联系人档案直达和旧事件定位继续可用。联系人热度按去重的有效关联事件数降序，同数再按去重标签数排序。健康分算法、配置、筛选和旧写入入口已下线，既有的联系人屏蔽偏好继续生效。
- 独立操作日志移到桌面侧栏设置组及移动端「更多 → 设置」。列表呈现操作类型、发起端、提交时间及分类数量。明细显示业务对象标题和版本；隐私清理后的原条目显示清理状态。
- 全量门禁 1260 项成功、7 项跳过，Web 与服务端构建通过，真实 PocketBase 个人协议 21 组通过。Ego 在 1280×720、390×844、375×667 下验证单屏布局，折叠栏图标中心与侧栏中心最大相差 0.5 CSS 像素。
- 北京时间 02:11 同步 `contacts-20261204-45cf02bc402b` 至原 devtest，57 个网页响应及 8 个服务端文件逐项 SHA256 一致。已用测试账号在实站验证侧栏折叠、独立日志及明细、联系人时间线和旧健康分配置链接跳转设置。[发布记录](开发测试环境说明.md#12-04-联系人时间线与折叠侧栏)

**上一轮**：2026-12-04（新版工作台已同步到原 devtest）

- 北京时间 01:44 发布 `workbench-20261204-5500fee437a8`，包含已验收的一屏首页、退役写入校验、独立日志、全局配色及字体入口。发布包来自 `085d216` 基线上的实际工作区，以实例清单和 SHA256 标识。
- 用户要求测试环境快速迭代，本次直接同步运行文件并重启该实例。60 个网页响应和 8 个服务端文件逐项 SHA256 一致。现有账号实站登录、首页一屏和「新建笔记」、独立日志与字体入口均经 Ego 验证。完整门禁 1270 项成功、7 项跳过。[发布记录](开发测试环境说明.md#12-04-工作台一屏快速发布)

**上一轮**：2026-12-04（工作台一屏与新建笔记）

- 首页右侧「新建笔记」直接打开普通编辑器。首页保留待办、累计收款与记账入口，移除今天发生的事和待核对收支区块及其查询。专注、待确认操作和最近录入与提交已从首页清理；日志可在侧栏或移动端「更多」独立打开。
- 待办标题和「查看全部待办」固定在列表区外，列表支持键盘聚焦与内部滚动。首页指标和列表使用相同的上海日期口径。Ego 用 24 条合成待办校验 1280×720、390×844 和 375×667，三种尺寸的首页均无外层滚动，新建笔记已打开编辑器。
- Web 构建和 `npm run check:all` 通过，1270 项成功、7 项跳过。本轮源码待发布。

**上一轮**：2026-12-04（工作台、操作日志、全局配色及字体入口）

- 退役专注计时、运行态和写入，移除首页及联系人页随手记录、侧栏速记和旧速记处置。旧速记新建和业务编辑走退役校验；已提交回执、历史导出和 Agent 通用整组录入沿用原协议。
- 首页「添加笔记」复用普通笔记编辑器。响应未知时，两个新建入口均按原会话和请求号核对同一笔记；编辑器的「完成」等待保存结果。侧栏及移动端「更多」可打开 `/operations` 的「最近录入与提交」。页面只读取已提交日志，支持继续读取和进入操作详情。
- 主题、导航和按钮统一跟随全局强调色，时间线色条及标记表达事实类别。「系统设置 → 字体与排版」直接提供原有 12 组预设，沿用字体偏好字段。当前缓存和旧库分别保留专注历史的导出。
- 本机 `npm run check:all` 通过 1270 项，跳过 7 项。Web 与服务端构建通过，真实 PocketBase 退役测试 5 组及个人助手协议 20 组通过。Ego 在独立合成环境验证首页建笔记、快速完成后刷新、日志排除待确认夹具、日志详情返回、字体和强调色切换及刷新恢复。桌面 1800×974，移动端模拟 390×844 的日志入口和内容无横向溢出。本轮代码待发布至测试站。


更早轮次见 [12-07 归档](PROGRESS-archive-20261207.md)、[12-03 归档](PROGRESS-archive-20261203.md)、[11-18 归档](PROGRESS-archive-20261118.md)、[11-13 归档](PROGRESS-archive-20261113.md)、[11-11 归档](PROGRESS-archive-20261111.md)。

## 一、当前状态总览

| 项 | 状态 |
|---|---|
| 用户功能说明 | 已整理面向使用者的能力说明、入口与例子，并按本机实测补充笔记保存误报、改密后AI接入和离线资源限制；工程清单/系统设计单独保留 |
| 功能基线验收 | 11-13 合成库核验留下的三项 P1 已由本轮分项处理，当前进度见下行。 |
| 首页与联系人代码质检 | 12 月 4 日候选通过完整门禁和 43 组真实协议回归，Ego 独立验收了首页日期、收藏、事件来源、移动入口、皮肤与 Agent 配对管理。 |
| MCP 工具与技能 | **2026-12-08 复核**：`node scripts/gen-skills.mjs` 重新生成后与仓库零差异 —— 静态目录 **50 个业务工具**（域分布：read 28 / crm 5 / fin 4 / todo 4 / note 4 / project 3 / link 2；风险 low 34 / medium 10 / high 6），relay 另**无条件**注入 `confirm_preview`（票据只能由 relay 签发），故 `tools/list` 上限 **51 项**。实际可见数由凭据能力与部署域过滤：12 月 4 日实测全域凭据 48 项（含 `confirm_preview`）、仅 `todo:read` 5 项、额外授历史习惯读取 49 项。独立接入优先发现通用建联，历史请求与回执可按原名核对。上轮基线见[12 月 3 日验收记录](MCP精简与性能验收-20261203.md)。 |
| F1 执行与验收 | 笔记保存、冲突恢复、预览撤回和改密后 Agent 认证均已独立验收，最终组合 65 组真实协议回归通过。 |
| 个人 Agent 一次性配对 | 十分钟一次性配对码已在代码中实现，原在 devtest 验证（并发、过期、重启、双客户端隔离均已覆盖）；devtest 停用后不再有独立验证环境，随正式站上线一并验收。 |
| 系统重构设计 | 最新裁决为先功能验收、前端改造另行处理；F0–F13任务已拆解。旧设计的全功能保全/预览/离线限制已标注被新决定替代；尚未实施新功能策略或部署 |
| 个人助手第三版 | ✅ 保留原界面与事件/有界缓存能力；11-17 习惯/奖杯已退役，模块与时间线主题已部署并经 Ego 验收；Android 未交付新包 |
| 习惯/奖杯 | 功能入口和新增写入退役，历史资料可读、导出及回收站维护 |
| 工作台和外观 | 宽屏首页使用左右两列。左列依次为今日待办事项、笔记字数统计和近 12 周应用热力图，右列依次为收藏的笔记、近期笔记和近期账单。窄屏将两组接成一列。收藏可在卡片内滚动，近期笔记和账单各最多五条。新建笔记直达编辑器，操作日志和字体与排版可从设置区进入。 |
| 联系人和时间线 | 以有效联系人和事件关联呈现时间线。联系人热度只使用去重后的事件数及标签数，健康分已退役。 |
| 版本 | 正式站运行 `7f27c94`（2026-12-08 18:59 部署，容器 healthy，数据保留未清库）。完整门禁 1305 项成功、7 项跳过（`tsc -b` / `eslint src` 无报错）。`check:schema` 远端与本地**完全一致**（28 集合）。 |
| 全站回收站 | ✅ 代码与 `/trash` 页面已落盘；**服务端 Schema 已升级**（14 个集合 `restoredAt` + 7 个父级 `trashSnapshot`，2026-10-24 双站导入完成；2026-10-26 复查两站 `check:schema` 均「完全一致」） |
| 测试环境（已取消） | **devtest 已于 2026-12-08 停用**，项目不再维护独立的测试/预发环境。12 月 7 日的改动均为「本机候选」，最后一版跑在 devtest 上的是 12 月 4 日的 `647b9eb`。此后验收只在正式站进行（上线后）。 |
| 上线方式（2026-12-07 起） | **拉新镜像即全新产品，零手工操作**：镜像内置一次性令牌 `FRESH_START_TOKEN`，数据卷根 `.workhub-fresh-start` 记录已生效令牌，不匹配即清库一次（只删 `pb_data` 与 `.admin-initialized`，保留迁移目录、`relay-token`、超管凭据文件）；`PB_SUPERUSER/PASSWORD` 缺失时自动生成并落盘。详见 `deploy/docker/README.md`。 |
| 里程碑 | M1-M6 全部验收 ✅ |
| 服务端 Schema | 28 个配置集合，Dexie v18。迁移 1794355200 至 1794355204 随镜像内置并自动执行（末项给 Agent 凭据增加三个可选配对字段和一个部分唯一索引）。客户端缓存 schema 6 / protocol 1，业务副本 schemaVersion 5。 |
| 审计问题 | 本轮 GAP-04、GAP-12、GAP-13 已完成独立复验。既有审计与其他重构缺口仍按各自记录跟踪。 |
| 同步机制完善（历史问题跟踪，当前协议见第三版） | P0-1 墓碑清理竞态修复 + P0-2 推送侧 LWW ✅；P1-3 服务端墓碑 cron ✅；**P1-4 HTTPS/PWA 未闭环**（2026-10-09 更正，见下方 P1-4 行与「二、遗留问题」）；正式环境 `team.fpigeon.fun` 已上线（LE 证书 + `http→https` 301），但 **PWA 装机/离线能力需在该正式域名上复验**；Issue #140 多关联 json 字段已入 `collections.json`（**自托管端需重新导入并重启**，见部署指南） |
| 正式环境（历史台账 + 2026-12-08 只读核对） | **https://team.fpigeon.fun** 已部署运行（2026-10-09）。CNB 制品库 `docker.cnb.cool/blueteam0715/workhub:latest` → 主机 `1204pigeon`(<PROD_HOST>) 的 `/opt/workhub/`，**单容器全包**（前端 + relay + PocketBase，同源路由；**不含 Tauri 手机端/桌面端**），只绑回环 `127.0.0.1:8790` + 宿主 nginx 反代（acme.sh 单独签发的 TLS）。数据持久化在 `/opt/workhub/data`；资源上限 768m / 1.0 核 / 256 PIDs。**已关闭 `users` 集合的公开注册**（PB 默认 `createRule` 为空 = 任何人可自助注册，而业务集合规则是「登录即可读写全部」→ 组合起来等于公网裸奔；现设为 Locked，账号改由超管手工建。⚠️ **该设置只存在数据卷的 `data.db` 里、不在代码里**，换机/重建空库后需重做一次）。流程、端口占用、排错与这条加固步骤见 `docs/Docker镜像构建与部署.md`。⚠️ **2026-10-21 已升级**：镜像 label `org.opencontainers.image.revision` = **`cd74317`**（此前停在 `20dac51`/10-10，落后 47 提交）。同批完成 schema 导入 → 业务集合 **19 → 20**（补 `agent_events` + `customers.groupId` + `customerGroups.kind`），`check:schema` 对线上输出「**完全一致**」。判据不靠猜：线上主包含 4 个新工具名（各 2 处）、容器日志确认「20 个集合均已存在，跳过导入（幂等）」。⚠️ **正式站业务数据全为 0 条**（自上线以来就是空库），故本次升级零数据风险。**现状台账 / 上线判据 / 首次验收清单 / 回滚口径见 [`docs/正式站状态与上线清单-20261026.md`](正式站状态与上线清单-20261026.md)**（2026-10-26 实测：镜像 `cd74317` 落后 main **26 提交**，schema 已 21 集合一致 —— 「新 schema + 旧代码」，**先部署再录数据**）。**2026-10-27 进展**：制品库 `latest` 已到 `a5f6bdf` 且**质量门禁每次 push 均通过**；**正式站已部署到 `a5f6bdf`**（容器 healthy / 21 集合幂等跳过导入 / 公网四端点 200 / `check:schema --prod` 完全一致），部署前已备份 `pb_data.bak-20261027-002612` 并打回滚 tag `workhub:rollback-20261027-002557`。⚠️ **本行此前写的「镜像 `cd74317`」是过时记录**：上机实测部署前实为 `ab0d253`（10-26，落后 main 仅 5 提交），误判来源与纠正判据见 `docs/正式站状态与上线清单-20261026.md §二` —— **判断线上版本只认主机 `docker image inspect` 的 revision label，不认文档记录**。**正式站部署无留痕机制**（`.deploy-state` 只记测试站）已列为待补。**2026-12-07 只读核对**：当时容器 `Up 4 weeks`、revision = `bcda2f6`（11 月 3 日构建），落后 main 44 提交；`/setup/status` 为 `{"needsSetup":false}`（旧账号）。**2026-12-08 01:44 已按全新项目上线**：revision = **`6fc1b4c`**，自动清库一次、schema 28 集合一致、`needsSetup:true`、公开注册 403、六条公网端点全 200。备份 `backups/data-20261208-014421.tar.gz`。 |
| 多端 App（Tauri v2） | **当前没有已交付并验证的新版正式App**。第三版仅完成未来原生端的endpoint、认证、隔离缓存、在线适配器和前台恢复基础接线/自动分支测试；未装SDK/NDK、未运行CI、未构建新APK或真机验证。旧2026-10/11构建产物只作[历史记录](多端App改造方案-Tauri.md)，不证明支持当前协议；旧库/队列保留待核对 |
| Changelog | **已改为版本级**（2026-10-09）：发版本时往根 `CHANGELOG.md` 追加一节，**不再逐条记流水**；日常记录见本文件与 git 提交历史。旧逐条表格（#1~#128）已归档至 `docs/CHANGELOG-详细流水-v1.0.0至v1.2.1.md` |

## 二、阶段进度（Phase 0-7）

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 基建：脚手架/设计 token/Dexie 数据层/同步骨架/布局壳 | ✅ |
| P1 | 待办 + 工作台（专注计时/NOW DOING/习惯闭环/速记便签） | ✅ |
| P2 | 财务中心（多账本/流水/记账/凭证溯源/附件） | ✅ |
| P3 | CRM（档案/智能管家/d3-force 关系画布 + Issue #11 三源统一时间轴投影 + 鱼骨时间线视图） | ✅ |
| P4 | 团队笔记（文件夹文件树 + CodeMirror+marked 双栏编辑/弹窗查看态/@提及/反向链接） | ✅ |
| P5 | 习惯 + 成就（热力图/奖杯引擎/EXP 推导/解锁弹窗） | ✅ |
| P6 | 灵感闪现规则引擎 + ⌘K 全局搜索 + 系统设置 | ✅ |
| P7 | PocketBase 同步实装 + 部署 + PWA + 代码分割 | ✅ |

## 三、里程碑验收状态

| 里程碑 | 交付物 | 验收 |
|---|---|---|
| M1 (P0-P1) | 布局壳 + 工作台 + 待办 | ✅ 专注计时→待办完成→指标卡实时更新 |
| M2 (P2) | 财务中心 | ✅ 记账→流水→凭证溯源跳转客户 |
| M3 (P3-P4) | CRM + 笔记 | ✅ 画布拖拽穿透、笔记 @客户双向链接、文件夹文件树 + 查看/编辑双态 + 列表固定行高/属性右置 + 弹窗查看（背景虚化，卡片编辑/关闭）（Issue #4 二轮反馈后）；Issue #11 客户详情页三源统一时间轴投影 + 鱼骨时间线视图（/crm/:id/timeline）+ 骨刺穿透深链定位 |
| M4 (P5) | 习惯 + 成就 | ✅ 打卡→EXP→奖杯解锁弹窗全链路 |
| M5 (P6-P7) | 灵感闪现 + 设置 + ⌘K | ✅ 权重引擎抽取、主题实时切换、全量导出 |
| M6 多端同步 | 当前为在线命令 + 有界增量缓存 | ✅ 独立双缓存/MCP 已验证；旧离线写入是历史里程碑，不代表当前客户端可离线复合入账 |

## 四、架构定案速览

- **终端路线**：Web 优先（当前）→ PWA 过渡（manifest+SW 已就绪，待 HTTPS 激活）→ Tauri 2 原生三端（Android/Win/mac）
- **数据**：自托管 PocketBase 命令事务是正式业务事实权威；生产 Web 与原生基础接线共用在线命令、有界跨表增量与隔离镜像。旧 LWW 仅保留开发/历史兼容，不是当前交付协议。
- **客户端数据**：业务镜像可重建；草稿、未知请求与本地专属 `focusSessions/settings/trashBatches` 不能当作可随意丢弃的镜像。冷启动认证失败不开放私人缓存，运行中离线只读已缓存事实并保留草稿。
- **存储与查询现状**：业务写入经仓储/StorageAdapter 与 PB 命令；旧页面仍有本地镜像查询，新个人视图使用有界服务端查询。统一边界是本轮重构设计目标，不能写成已完成。
- **Schema 升级**：当前28个配置集合（20业务+8基础设施）、Dexie v18、缓存schema6/protocol1、业务副本schemaVersion5；1794355200–5203已冻结。后续变更同步更新 `pb_setup/collections.json` 并新增迁移，不覆写旧检查点。
- **图标**：内联 SVG（Icon 组件），已彻底移除 4.6MB 字体；新增图标往 `src/assets/icons/` 放 SVG
- **主题体系**：10 套风格主题包（`THEME_STYLES` as const satisfies 派生 `ThemeStyleId`，除 classic 外明暗两侧均完整 19 token）+ 12 强调色 + 12 字体预设（`FONT_PRESETS`/`FONT_STACKS` 定义于 shared/theme.ts；`SettingsAppearance.theme` 类型收窄为 `ThemeStyleId`；effects.ts 启动/切换先 removeProperty 清空 19 个 `--color-*` 再按侧覆盖，classic 空覆盖回退 index.css；字体仅映射 `--font-sans` 系统字体栈，不加载网络字体）

## 五、待办与挂起事项

### 需要用户操作（不阻塞开发）

| 事项 | 说明 |
|---|---|
| 正式站后续升级与验收 | ✅ **2026-12-08 01:44 已按全新项目上线**：部署 `6fc1b4c`、自动清库、备份在 `backups/data-20261208-014421.tar.gz`、schema 一致、`needsSetup:true`、公开注册实测 403。**剩用户侧一步**：在页面完成首启初始化（设账号密码 + 工作空间名）。 |
| ⚠️ 上线后立刻关闭公开注册 | 清库后 `users` 由 PB 自动重建，`createRule` 默认空 = 任何人都能自助注册，而业务集合规则是「登录即可读写全部」→ 等于公网裸奔。`collections.json` 不含 `users` 条目，导 schema 带不上。步骤见 `docs/Docker镜像构建与部署.md §5.4`，验证要双向（关闭前 200 / 关闭后 403）。 |
| 新版终端真机验收 | 当前未交付新版原生包；后续需按在线命令、隔离缓存、草稿与前后台恢复协议验证，不能使用旧 LWW/离线补传口径代替。 |

下列按问题保留的功能表属于历史实施记录；其中旧“待导入 schema”等措辞不表示当前仍未执行。当前完成状态以顶部轮次和“一、当前状态总览”为准，不能据历史表直接操作服务器。

### 工作台首页布局重构与随记收集箱（Issue #134，已提 PR）

| 变更点 | 状态 |
|---|---|
| 主网格 12 列制 | ✅ 由「左 1fr + 右 360px」改为左 7 列（NOW DOING + 今日待办日程）/ 右 5 列（每日习惯闭环 + 随手速记），对齐原型 01；小屏单列堆叠 |
| 随手速记 → 收集箱入口 | ✅ 常驻可拖高 `textarea`（rows=4）+ `N 字符已录入 · 本地缓存已就绪` 状态行；`转入待办`/`归入团队笔记` 双按钮常显（原 hover 显隐两步操作）；⌘/Ctrl+Enter 转待办；暂存区列表保留逐条处置 |
| 转入待办落「收集箱」 | ✅ `captureToTodo` 恒定 `listId` 缺省（收集箱 = 无归属未完成，与待办中心同口径）、不带 `dueAt`、干净未完成态（不受完成率/今日日程污染）；首行标题 60 字、多行全文入 `desc` |
| 处置链路收口 | ✅ 新增 `src/modules/notes/quickCapture.ts` 唯一实现体：`saveQuickCapture` / `captureToTodo` / `captureToNote`（tag「速记归档」）/ `convertQuickNote`（回写 `convertedTo` + 发 `quicknote:convert`）；卡片不再内联手拼记录字段（原实现漏 `folderId`/`mentions`/同步触发） |
| 待办完成后移出首页 | ✅ 「今日待办日程」只渲染未完成（`isDueToday` 内含 `isTodoOpen`），打勾即时消失；移除原「已完成划线区」（与「移出首页」相悖）；空态补「今日已达成 N 项」文案。顶部「待办达成 N/M」口径未动 |
| 测试 | ✅ 新增 `quickCapture.flow.test.ts` 11 条（收集箱归属 / 初始态干净 / 标题截断与 desc 保真 / 处置回写与目标 id / 幂等离场），合计 224 条全绿；lint / tsc / check:icons / build 全绿 |
| 顶部指标改剩余口径（三轮） | ✅ 「待办达成 N/M」改为「今日待办 · 还剩 N 项」（`isDueToday` 同源，打勾减一，归零显「今日已清空」）；已完成条目不可见 + 完成率读数已无意义，剩余量才是行动读数 |
| 速记处置态同步修复（三轮） | ✅ `mergeRemote` 新增 `keepLocalConverted`（本地已处置 + 远端未处置 → 处置态成对保留，不再「复活」回待处置）；`convertedAt`/`convertedVia` 纳入 `collections.json` 同步契约 |
| 测试（三轮） | ✅ 合计 **238** 条全绿（新增处置态合并 3 条 + 变异验证）；lint / tsc / check:icons / build 全绿 |

### 待办三态与侧栏选中修复（Issue #128，已提 PR）

| 变更点 | 状态 |
|---|---|
| 侧栏菜单高亮不消失 | ✅ 根因是 `NavLink` 前缀匹配（`/todo` 在 `/module-config` 下仍被判 active）；新增 `AppLayout.isNavItemActive(pathname, to)` 唯一判定入口（`/` 仅根路径；`/crm`·`/projects`·`/module-config` 按段匹配；其余精确匹配），4 个调用点统一改走；抽出纯函数配 5 条对照测试 |
| 待办状态扩三态 | ✅ `todo` \| `done` \| `voided`，新增 `voidedAt`（与 `completedAt` **互斥**，成对写入）；领域层 `isTodoDone`/`isTodoVoided`/`isTodoFinished` + `todoStatusLabel` 全站收口，禁止再内联 `status === 'done'` 判据 |
| 「全部待办」口径 | ✅ 严格只装未完成：已完成、已作废都不混入（原「已完成」筛选 Chip 已移除，由新菜单取代） |
| 新增两个菜单 | ✅ 左栏终态区「已完成」「已作废」，与未完成视图以分隔线分组，带状态徽标、不显示 P1 Chip |
| 作废动作 | ✅ 行内常显「作废」按钮（删除仍为 hover 显隐，两者意图不同不并排混淆）；`voidTodo`/`restoreTodo` 单点收口、幂等不重复入队；作废**不等于删除**——记录保留、可恢复、不催办、不计完成率 |
| 跨模块口径 | ✅ 工作台「今日已完成」、CRM 健康分入参 `doneTodos`、项目详情待办列、清单未完成计数、⌘K 搜索状态前缀、agent 消解器候选标注（终态沉底）、CRM 时间轴「作废待办」灰标（锚点 `voidedAt`）、同步适配器终态本地优先（补 `voidedAt` 保留） |
| 待人工 | ⚠️ 服务端需重导入 collections.json 让 `todos.voidedAt` 生效（并入上方同一次操作） |
| 审计整改（第二轮） | ✅ ① `backfillTodoVoidedAt` 原为死代码（无调用点），已接入启动链（`main.tsx` seed → `backfillTodoCompletedAt` → `backfillTodoVoidedAt`）并补 2 条测试（补盖 + 入队 + 幂等）；② 深链 `?focus=<id>` 并入 `baseScope` 时未过视图闸门，已作废/已完成条目会被并进「全部待办」并计入「N 条未完成」，新增 `inFocusScope` 按当前视图状态过滤；③ `NAV_CHILD_PREFIXED` 由硬编码白名单改为从 `NAV_ITEMS.childPrefixed` 派生（仅 `/module-config` 因不在 `NAV_ITEMS` 中单独登记），新增带子路由菜单无需再手工同步 |

### 待办事项打勾完成修复（Issue #74，已提 PR）

| 项 | 状态 |
|---|---|
| 根因 | 完成态由 `status` + `completedAt` 两字段表达，三个入口各自散写易漏字段；更关键的是**服务端 collections 缺字段时 PocketBase 静默丢弃**，本地「打勾完成」推送后服务端无 completedAt，随后远端记录以更新的 `updatedAt` 拉回整体覆盖本地，把 status 回滚成未完成（表现为「勾了又弹回去」） |
| 修复一：写入收口 | ✅ 新增领域函数 `src/modules/todo/toggle.ts` 的 `toggleTodoDone`：完成时 `status='done' + completedAt=now`，取消完成时 `status='todo' + completedAt 显式清空`；TodoPage / 工作台今日日程卡 / 灵感转待办三处入口统一调用 |
| 修复二：合并兜底 | ✅ `sync/pocketbaseAdapter.ts` mergeRemote 增加「待办完成态本地优先」：本地已完成而远端非完成时，保留本地 status/completedAt，仅合并远端其余字段（标题/描述编辑仍能同步），杜绝旧值回拉回滚完成态 |
| 修复三：Schema 补齐 | ✅ `pb_setup/collections.json` todos 补 `sortOrder` 字段（待办自定义顺序需跨设备同步） |
| 待人工 | ⚠️ 服务端需按「Schema 升级流程」重导入 collections.json 并执行一次「全量推送」（与既有 module_configs 待办合并为同一次操作） |

### 客户亲密度体系（Issue #34，已提 PR）

| 项 | 状态 |
|---|---|
| 数据模型 | ✅ Customer.intimacy?: { level: T1~T5/I6/I7, note?, updatedAt }（内嵌可选字段零迁移，tier 与 intimacy 语义正交互不读写）；算法最多推 T2、永不给出 T1/I6/I7 |
| 配置中心 | ✅ moduleConfigs 同步表（Dexie v9 + pb module_configs 集合，key 寻址 crm.intimacy）：等级名称/判据可编辑（key 固定）、黑名单屏蔽开关矩阵（默认只开图谱隐藏）、算法权重 30/30/20/20 + 切档阈值 85/70/50（归一化 + 单调校验） |
| 配置页 | ✅ Issue #86 独立成「功能配置」页 `/module-config`（左栏模块 → 子菜单，CRM·亲密度三配置区迁入 `src/modules/moduleConfig/CrmIntimacyConfig.tsx`）；系统设置移除「数据管理」Tab、改留指路牌；改动即时落库广播 moduleConfig:changed |
| 路径收敛 | ✅ 并行 PR（#90/#91 已合入主干、#92/#97/#98 待收敛）统一取 `/module-config`，目录 `module-config/` → `moduleConfig/`；避免合并顺序变化导致路由分裂，页面标题仍为「功能配置」（同 `/settings` 标题「系统设置」） |
| 消费链 | ✅ 客户详情亲密度选择器（隔离态降级留痕 note）、缩略卡亲密度徽章/备注、customer-only 图谱节点大小按档位（远近即大小）+ 亲密度图例、黑名单默认图谱隐藏；导出/恢复存档含 moduleConfigs |
| 列表页落位（2026-10-10 改版） | ✅ 分层**不再进左侧「客户分组」栏**（该栏只放用户自定义分组）；收进工具栏「亲密度」浮层，作为**与自定义分组叠加**的筛选条件；顶部统计卡一并去健康度化（客户总数 / 本月新增 / 待跟进 / 待回收款）。详见「最后更新」 |
| 待人工 | ⚠️ 服务端需重导入 collections.json（新增 module_configs 集合）+ 一次全量推送；⌘K/选择器/时间线黑名单屏蔽开关已留好口径，消费点接线为后续小增量 |
| 配置页状态模型修复（功能测试 #22） | ✅ 已修（Changelog #103 / D3）：原用 `useState(cfg.algorithm.weights)` 取初值，而 `useIntimacyConfig()` 首帧返回 DEFAULT（`useLiveQuery` 未完成），**`useState` 初值只认首次渲染** → 库内生效值（实测 `58/18/12/12`）与界面（恒为默认 `30/30/20/20`）长期脱节，用户无法得知生效值。改为「库值为真源 + 草稿覆盖」（`weightsDraft` / `thresholdsDraft` / `levelsDraft`，`null` 即展示库值，库值追平后自动清草稿）。顺带修：滑杆补 `onKeyUp`（原只绑 `mouseup`/`touchend`，键盘调整不保存）、自动修正提示改走 `flash`（原被 `flash` 的 `setError('')` 覆盖，导致「已归一化」提示看不见）、滑杆 `step` 5→1（避免归一化值 58% 被显示对齐成 60%） |

### 功能配置页（Issue #86，业务规则配置与系统设置切分）

| 项 | 状态 |
|---|---|
| 入口 | ✅ 侧栏「系统设置」上方并列新增「功能配置」（icon `tune`）；⌘K 快捷指令加一格「功能配置」 |
| 路由 | ✅ `/module-config/:moduleId/:itemId`（空路由/只给模块 → Navigate replace 补齐首个可用子项，子项可书签/⌘K 深链直达） |
| 页面结构 | ✅ 左栏模块分组 + 配置子菜单（二级）**常显**（不随模块数退化，复用 CRM/财务/笔记「max-w-[1200px] + 左列表 + 右内容」骨架）；注册表两级 `{ module, items }`，同模块新增配置域只加 items 不出重复条目 |
| 边界 | ✅ 功能配置 = 影响数据算出来结果的业务规则（写 moduleConfigs 同步表，多端一致）；系统设置 = 界面/通知/同步/导出等应用级偏好（写 settings singleton，不进同步） |
| 迁移 | ✅ `settings/DataManagementTab.tsx` → `moduleConfig/CrmIntimacyConfig.tsx`（git mv，逻辑零改写）；早期 `module-config/` 单层注册表版同期删除，以两级 `moduleConfig/registry.ts` 为准 |
| 复用 | ✅ 配置片段 `Section`/`Toggle` 抽到 `moduleConfig/parts.tsx`，供后续模块配置面板复用；配置逻辑零改写，仅容器外迁 |
| ⌘K 入口 | ✅ 快捷指令区单条「功能配置」入口（去重后不再重复两条）；无绑定快捷键的指令不渲染空 `kbd` 徽标 |

### CRM 客户时间线（Issue #11，已收尾）

| 项 | 状态 |
|---|---|
| P1 三源统一时间轴投影（timeline.ts + 详情页日志卡片重构） | ✅ 已合入 main（PR #15，R1/R2/R3 审计通过） |
| P2 客户时间线鱼骨视图（PR #17） | ✅ 已合入 main（R2 复核通过）；穿透深链（/todo?focus=、/finance?focus=）与拖拽保护已修复（907f03c） |
| P3 打磨 | ✅ 收尾 PR 落地：鱼头状态卡升级（tier 徽章 + HealthRing 健康环 + 最近联系）、骨刺等距防重叠布局、fitView「适应画布」、hover 浮层摘要（Chip 色系/优先级/待对账）、过滤 chips 计数、骨刺拖拽保护；usePanZoom 收敛单源（画布与鱼骨页共用 ./usePanZoom，移除 shared 副本） |
| 遗留提示 | 交易结算不刷新 lastContactAt（用户未拍板，可加一行事务内 update）；画布节点双击跳时间线入口未做（可后续小增量） |

### 表单关联字段模糊匹配（Issue #20，已提 PR）

| 项 | 状态 |
|---|---|
| 组件提升 | ✅ `MatchCombobox` 从财务抽屉私有实现提升为 `src/design-system/MatchCombobox.tsx` 共享组件（导出 MatchCombobox/MatchOption/fuzzyMatch/fuzzySort/archivedLast，复用 inputCls/Icon）；回显条支持点击重新展开候选；「不关联」图标由不存在的 block 改为 person_off |
| 落地范围 | ✅ 8 处实体关联字段：TodoPage 所属清单/所属项目/关联客户、财务抽屉关联项目、ProjectFormDrawer 挂靠客户、NoteEditorPage 所属项目（onChange 直写 moveNoteToProject）、CustomerFormDrawer 关联已有交易（去掉 slice(0,50) 截断）、dashboard 专注卡关联待办（空值用 placeholder 表达，onChange 逻辑不变） |
| 边界处理 | ✅ 归档项目 sub 标注「已归档」+ archivedLast 沉底；编辑态已选已完成待办单独并入 + sub「已完成」保证回显；客户 label 统一「公司 · 姓名」；枚举型/筛选器/账本归属等非实体关联字段保持 `<select>` |

### 同步机制完善（Issue #2，P0/P1 已实装待验收）

| 项 | 状态 |
|---|---|
| P0-1 墓碑清理与 delete 推送竞态 | ✅ tombstonePushed meta 标记：delete 推送成功才打标；cleanupTombstones 只清理带标记且超 30 天的墓碑，未推送的保留重试；确认推送的墓碑清理时对服务端同步物理删除 |
| P0-2 推送侧 LWW 服务端校验 | ✅ pbUpsert 查远端附带 updatedAt：远端更新且非墓碑 → 跳过推送（防旧数据迟到覆盖），由 pull 的 LWW 拉回新值 |
| P1-3 服务端墓碑定时清理 | ✅ pb_hooks 新增 tombstonePushed 盖戳钩子 + 每日 04:00 cron（清 tombstonePushed=1 且 updated 超 30 天的墓碑）；collections.json 13 张业务表加 tombstonePushed 字段（需重导入 Schema） |
| P1-4 HTTPS 部署补齐 PWA | ⏸ **未闭环（2026-10-09 更正）**：原判「✅ 已闭环」的依据是一个**现已作废的接入域名** —— 当时的测试环境实际是**明文 HTTP + IP**（无域名/无 HTTPS；该环境已于 2026-12-08 停用）。而 **PWA / Service Worker 必须 HTTPS 安全上下文**，故该结论不成立；需在**正式环境 `team.fpigeon.fun`**（CNB 镜像部署）上重新验证 —— 它也是现在唯一的环境，验收不再有第二处可选。（与 SW 注册时机无关的 `main.tsx` 注册缺陷已于 Changelog #103 / D2 修复，那部分结论仍有效） |
| 功能测试 #100 配置集合同步 404 | ✅ 已修（Changelog #103 / D1）：新增 `PB_COLLECTION_NAME` 映射 + `pbCollection(table)` 单一出口（`pocketbaseAdapter.ts` 内 8 处 URL 拼接全部收敛）；服务端 `module_configs` 与前端 `moduleConfigs` 的差异显式声明，并加 parity 测试锁定（含「不存在未声明的同物异名」反向断言） |
| 功能测试 #192 / #193 PWA 离线失效 | ✅ 已修（Changelog #103 / D2）：干净 profile 首次访问 `getRegistrations()` 由 **0 变 1**、`controller: true`；断网 reload 可正常打开且页面完整渲染 |
| P0-3 删除不跨设备传播（双端实测暴露，已修） | ✅ Changelog #114：delete 推送**只写墓碑、不做物理删除**（服务端保留墓碑供对端增量拉取，30 天由 cron 清理）；`mergeRemote` 的「本地未推送编辑保护」不再屏蔽**更新的远端墓碑**（`&& !revived.deleted`）。两条根因缺一仍会永久不一致。离线回归 5 例 + 线上复验（真实适配器打真实 PocketBase）双向验证；**测试环境尚未重新部署** |
| PR #6 评审遗留（后续迭代，不阻塞合并） | ① **已修（Changelog #117，方案 A+B）**：pull 落库的墓碑无 `tombstonePushed` 标记 → 原 `cleanupTombstones()` 只认标记，这类墓碑**永不被清**。现保留条件放宽为「**有标记 或 队列中已无该记录的待推送条目**」（A），并在 `mergeRemote` 远端墓碑分支加 `if (!local) return 'skip'`（B，不为从未持有的记录写墓碑）。「是墓碑就清」的方案 C 明确不做（会清掉 delete 尚未送达服务端的墓碑）。② **已修（Changelog #114）**：原「delete 推送后立即物理删服务端记录、离线设备收敛窗口短」正是 P0 本身 —— 已改为靠服务端 cron 30 天保留期清理，见上行 |

### Issue #11 后续提示

- 详情页双份查询（useCustomerTimeline + 独立 txn/todo hooks）当前量级可接受；鱼骨时间线页已单源消费，后续若再加视图请复用同一投影，避免多路拉取。
- 鱼骨穿透深链 focus 定位（/todo、/finance）已落地；TodoPage focus 消费基于 0ms 定时 + 渲染期 rowRefs，若未来改虚拟列表/懒加载需同步演进定位策略。

### 笔记关联体验升级（Issue #50，方案经 deepseek-v4-flash-version 审计）

| 项 | 状态 |
|---|---|
| 关联项目（右侧栏所属项目 MatchCombobox + Tab 联动） | ✅ 已合入 main（PR #53）；浮层内 projectTab 选择视图已移除（用户反馈与 @提及 Tab 视觉重复、交互割裂），所属项目选择收敛到右侧栏唯一入口 |
| PR-1 @提及浮层模糊匹配 + 键盘导航 | ✅ 已落地：复用 fuzzyMatch/fuzzySort/archivedLast（sub 仅参与匹配范围不参与排序）、归档项目沉底、↑↓/Enter 键盘选择、命中片段高亮、IME 期间不误触发；筛选词主输入迁移到浮层顶部可见输入框（自动聚焦），正文 @ 后不再续写筛选词，4 tab 统一交互 |
| 浮层交互重构（用户反馈，本轮） | ✅ 已落地：浮层顶部新增可见模糊匹配输入框（自动聚焦，筛选词迁出正文），下方客户/待办/账本/项目四类横向 tab 统一「点选即插入」交互；移除重复的 projectTab 联动锚点与 panelProject 割裂视图（所属项目选择保留右侧栏唯一入口）；保留键盘/IME/Esc/外点关闭与焦点保护，关闭自动归还 CodeMirror 焦点 |
| PR-2 编辑态关联主体/反向链接悬浮卡片 | ✅ 已落地：编辑态点击不再 navigate 就地弹卡（客户/待办/账本/项目摘要 + 反向链接标题/更新时间），卡片内「打开详情」走 jumpTarget 深链，实体已删显示占位；查看态保持直接跳转 |
| PR-3 账本/记账深链补全（A1） | ⏳ 待排期：jumpTarget.todo/ledger 补 focus 深链 + FinancePage ?ledger= 与 scope 双向同步 |
| A2 transaction 提及类型 | ⏸ 缓行（审计建议单独排期，动 NoteMention.type/MENTION_RE/TYPE_META 三处需同 commit 同步） |

### 侧栏快速便签（Issue #70，已提 PR）

| 项 | 状态 |
|---|---|
| 落库语义 | ✅ 每次保存直接 `noteRepo.put` 一条正式 Note（不做 QuickNote 暂存二次转化）：title=正文首行截 30 字、markdown=全文、folderId=设置默认目录（未设落未归档根层）、`mentions: extractMentions(content)`、自动打 tag「速记」（与 dashboard 卡片「速记归档」区分，两个入口可检索区分） |
| 共享领域函数 | ✅ `src/modules/notes/quickCapture.ts` 的 `saveQuickCapture({ content, folderId })` 收口建 Note 逻辑；后续 dashboard 卡片「归笔记」可迁移到它（顺带修不落 folderId 旧问题，非本 Issue 必做） |
| 侧栏 UI | ✅ `src/modules/notes/QuickCapture.tsx` 接入 `AppLayout.tsx` 底部 `border-t p-3` 区块顶部：折叠单行 → 点击展开单行输入，Enter 存、Esc/失焦收起、Shift+Enter 展开多行 textarea、mod+Enter 提交；保存即走，仅短暂提示「已记入 · 查看」跳转对应笔记，不内联历史 |
| 设置 | ✅ `Settings.notes.defaultFolderId?`（`SettingsNotes` 段）+ `DEFAULT_SETTINGS` 缺省 + `settingsRepo.mergeSettings/save` 三层合并补 notes 段；设置页「通用与快捷键」新增「笔记偏好」下拉选默认目录（NoteFolder + 未归档根层），实时生效 |

### 主题风格体系（Issue #54，方案/审计经 deepseek-v4-flash-version 与 glm-5.3-flash 交叉复核）

> 用户诉求：现有「主题」只是改配色，未真正换风格；正确顺序是**先换主题风格，再换配色**。参考图 1 童趣大圆角 / 图 2 少女玻璃拟态星闪 / 图 3 Sci-Fi 切角 HUD / 图 4 黑描边硬投影。

| 项 | 状态 |
|---|---|
| 风格与配色解耦（PR #56） | ✅ 已合入 main：新增 `settings.appearance.style` 独立持久化字段与 `SKIN_STYLES`（none/pixel/cartoon/cyber/glass）；设置页一级「界面风格」选择器（mini DOM 形态预览）+ 二级「配色主题」，两者自由组合互不污染；老用户 `style` 缺省回退主题 `recommendStyle`，视觉零突变 |
| 半径治理 | ✅ `--radius-sm/md/lg/xl/2xl/3xl` 全量档位联动，语义类圆角全引 `var(--radius-*)`；硬编码 `rounded-[10px]/[12px]` 清零；`--radius-card/--radius-xl-card` 死代码移除 |
| 皮肤穿透裸 Tailwind 面板（PR #56 补丁） | ✅ 新增 `--skin-shadow-dialog` 弹窗档 + `[class~=]` token 精确匹配兜底选择器（双锚定面板底 + rounded-xl/2xl/shadow-2xl），cyber 切角 / pixel 硬描边 / cartoon 贴纸 / glass 玻璃拟态可穿透 CommandPalette、TrophyUnlockToast、笔记弹窗、CustomerInfoCard 等裸面板；`none` 皮肤零新增规则 |
| glass 深色弹窗对比度 | ✅ token 级覆写 `:root.dark[data-skin='glass']` 的 `--skin-card-bg/--skin-input-bg` 至 80% 不透明度，一处覆写同时作用于语义类卡片、裸面板兜底段与输入框 |
| 导航 chrome 接入（PR #77） | ✅ `AppLayout` 侧栏/页头语义化（`.app-sidebar`/`.app-header`/`.app-nav-link`+`.is-active`，未复用 `.nav-item` 避免误伤页头搜索与设置页 Tab）；四套皮肤补导航项形态（pixel 直角硬描边硬投影 / cyber 霓虹光标等宽 / cartoon 胶囊粗描边 / glass 大圆角半透明胶囊）；CRM 左侧分组项挂 `app-nav-link` 复用；CRM 页 px 字号转 rem，全局 `text-[*px]` 清零 |
| 收尾修复（本次） | ✅ 删除 skins.css 与 index.css 重复的 `.surface-card-xl/.low` 通用档死代码；修 pixel 页头描边落空（`.app-header` 用 `border-b`，改设 `border-bottom-color`，与 sidebar 的 `border-right-color` 拆开）；补齐 PROGRESS/Changelog 留痕 |

### 新建表单改居中弹窗（Issue #107，方案经 glm-5.3-flash 审计 4 点并入）

| 项 | 状态 |
|---|---|
| 基础组件 | ✅ `design-system/ui.tsx` 新增 `Modal`：`size` md(`max-w-2xl`)/lg(`max-w-4xl`)/xl(预留) + `elevated` 分层 + 容器 `p-0 sm:p-6`、卡片 `h-full sm:h-auto rounded-none sm:rounded-2xl max-h-[100vh] sm:max-h-[90vh]`（窄屏全屏无圆角、桌面居中留边）+ Esc/遮罩关闭；复用 `surface-card-dialog` 皮肤穿透 |
| 层级收敛 | ✅ `ConfirmDialog`/`PromptDialog` z-50 → **z-[60]**（一处改动 9 个调用点全生效，确认框恒在 Modal 之上）；页面级 Modal 默认 z-50、弹窗内再开弹窗传 `elevated` → z-[55]；实例：凭证详情（z-50）→ 编辑流水（z-[55]）→ 删除确认（z-[60]）三层正确叠放 |
| 表单迁移 | ✅ 8 处：CustomerFormDrawer / LedgerFormDrawer / TransactionFormDrawer（elevated）/ HabitFormDrawer(md) / ProjectFormDrawer / TodoFormDrawer / CrmPage GroupEditorDrawer(md)；`Drawer` 保留不动（「参看」侧：TransactionDetailDrawer、笔记查看等） |
| Combobox 防裁切 | ✅ `MatchCombobox` 候选浮层改 `createPortal` 到 `document.body`，`z-[70]`；锚点按 `getBoundingClientRect` 定位并随 scroll(capture)/resize 重算；浮层内 mouse/pointer 事件 `stopPropagation`，防误触 Modal 遮罩关闭 |
| 焦点跳滚 | ✅ 新增 `useAutoFocus`（`focus({ preventScroll: true })`）替代裸 `autoFocus`，7 处表单首个输入框接入 |
| 零影响面 | ✅ 纯展示层：数据/同步/仓储零改动；8 个表单「渲染期重置」模式与容器无耦合，仅换外壳 |
| 未做（YAGNI） | ⏸ 全屏切换按钮、客户表单双列布局加分项（另立 commit/后续增量） |

### AI Agent 调用能力（Issue #33，agentOps P1 七步 + P2 动作扩面已交付；共 27 个工具）

方案：`docs/agent-bridge-skill-v0.4.md`（v0.8 终稿，三方审计收敛）。外部 Agent 自带意图理解，
应用只暴露 agentOps 单一写入口，Local-First 零破坏。

| 项 | 状态 |
|---|---|
| 第 1 步 agentOps 门面 + 事件对齐测试 | ✅ 已合入 main（PR #120）：zod 校验 / 风险分级 / 事件声明表单点收口（事务 commit 后 emit）/ 记账日期范围校验 / lastContactAt 只前进 / 待办幂等 |
| 第 2 步 事件下沉 repositories | ✅ 三边界落地：①`saveTransactionWithAttachments` create 门控（仅新 id 发 `transaction:created`，修 §9.5 bug1 编辑误发）；②`saveInteractionAndTouchCustomer` 统一 emit `customer:contacted`（修 §9.5 bug2 项目跟进漏发）；③两事件均在事务 commit 之后 emit。返回类型改 `{ id, created }` |
| 事件单点收口 | ✅ UI（`TransactionFormDrawer` / `CustomerDetailPage`）与 agentOps（`executor`）内联 emit 全部移除，杜绝双发；`SUNK_EVENTS` 标记已下沉事件，`emitDeclared` 对已下沉事件直接抛错 |
| `createCustomerWithInit` 下沉 | ✅ 由 `@/agent/` 移入 `src/repositories/index.ts`，`modules/crm/hooks.ts` 改为从 `@/repositories` re-export（UI 引用路径不变），行为逐行等价、不新增事件 |
| fuzzy 基建提升到 shared | ✅ `fuzzyMatch`/`fuzzySort`/`archivedLast` 迁至 `shared/search.ts`，`MatchCombobox` 保留 re-export（5 个使用方零改动），内部消费改 `@/shared/search` 引入，杜绝 shared ↔ design-system 反向依赖 |
| Project 归档映射收口 | ✅ `isProjectArchived`/`toArchivedFlag` 收口 4 处内联映射（NoteEditorPage ×2 / TransactionFormDrawer / TodoPage）；`ProjectsPage` 用 `select` 展示归档项目（同判据、不在候选链路）不参与断言 |
| 能力白名单 | ✅ settings `ai` 段（`SettingsAi`/`AiDomain`，仅本地不进同步）+ `DEFAULT_AI_DOMAINS` 兜底；`visibleToolNames`/`listVisibleTools` 出 tools 清单、`dispatchAgentTool` 分发闸门（白名单外直接拒绝，不含来源判断）；配置页已交付（`modules/settings/AiBridgeSection.tsx`：启用开关 / relay 地址 / token 生成·复制·重置 / 按域开关） |
| 消解器 `resolveEntity` | ✅ `src/agent/resolver.ts`：候选池只走活记录（同 `useCollection` 过滤 `deleted`）、按 id 去重后数唯一、去重后唯一才静默消解、命中数 > 5 强制反问、空/过短输入前置拦截、候选上限 10 且投影仅 `id/type/label/sub/archived`（不含 relations 与全字段）、Project 归档态先映射后沉底 |
| 第 5 步 打卡收口 `checkinHabit` | ✅ 收口原 3 处内联重复（`HabitsPage` / `dashboard/cards` / `shared/effects` 专注联动）：`checkinHabit(habitId,date,{evidence})` 返回 `{created}` 且**仅实际新建才 emit** `habit:checked`（事务 commit 后），`uncheckHabit` 软删确定性 `habitLogId` 派生 id、不 emit；`dashboard` 软删入口由「按 existing.id 删」统一为确定性 id，消除两套删除语义 |
| 第 5 步 读工具集 | ✅ `src/agent/reads.ts`：`searchEntities`（≤20，复用 `searchAll` 6 实体投影，notes 字段裁剪不含 markdown）/ `getCustomer`（投影不含 relations 全量，仅 `relationCount`）/ `listTransactions`（≤50，金额/日期/状态/customerId/ledgerId，不含附件）/ `listTodos` / `listLedgers` / `listHabits`（各 ≤50）；一律只走活记录、超限**截断并返回 `truncated`** |
| 第 5 步 写工具 `habit_checkin` | ✅ 走收口函数，幂等（目标态语义，重试安全），`undo:true` 取消打卡不 emit，习惯不存在返回可操作错误；白名单域 `habit` |
| 第 4 步 本地 Relay | ✅ `relay/`（Node 进程，零新增依赖）：`ws-server.mjs` 最小 RFC6455 服务端（node:http 升级握手 + crypto 校验 + 掩码解帧/分片/ping-pong/close）、`mcp-relay.mjs` 标准 MCP 路由（`initialize`/`tools/list`/`tools/call`/`ping`）+ 接入 token 校验 + 一次性 `confirmToken` 台账（5 分钟 TTL、核销即删、防重放）、`index.mjs` 双入口同进程（stdio `--stdio` 与 WS 并存）。只绑 `127.0.0.1:8787`，**只转发、零特权**（不 import repositories） |
| 第 4 步 浏览器侧桥 | ✅ `src/agent/bridge.ts`：浏览器**主动连出** relay（Outbound WS，浏览器无 listen 能力）；`tools/list` 经白名单过滤（关闭的域不出现）、`tools/call` 只走 `dispatchAgentTool` 唯一入口、中风险无 `confirmToken` 只回预览材料；`src/agent/install.ts` 按 settings `ai` 段决定连/断（缺省关，零影响） |
| 第 4 步 CSP | ✅ 已随「同源内嵌」收敛：`vite.config.ts` 现用 `relayPlugin`（`scripts/vite-relay-plugin.mjs`，`apply:'serve'`）把 relay 挂到 dev/preview 的 `/relay`，**不再注入任何 `ws:` 源**；生产 CSP 由 `index.html` 的 `connect-src 'self'` 覆盖同源 WS（`csp.test.ts` 断言产物不含 `ws:`）。历史上的 `cspRelayPlugin` 已删除 |
| 第 4 步 白名单配置页 | ✅ 设置页新增「AI Agent 桥」标签（`settings/AiBridgeSection.tsx`）：启用开关 / relay 地址 / 接入 token（生成·复制·重置）/ 按域能力白名单开关（关闭即对桥不可见）；token 仅存本地 `settings.ai`，不进同步 |
| 第 6 步 skill 文件 | ✅ `docs/skills/`（**27 个工具**各一份 + `README.md` + `mcp-tools.json`），由 `scripts/gen-skills.mjs` 从 **`src/agent/skillSource.ts`（agentOps zod schema）同一份定义**生成；含参数表（`zodToJsonSchema`）/副作用/风险级/幂等语义/实体引用规则/典型说法/确认流程。生成器**复用运行期同一份 `src/agent/jsonSchema.ts`**（此前有内联拷贝与运行期漂移，已修，见下方补录） |
| 第 7 步 E2E 主干验收 | ✅ `src/agent/__tests__/e2e.acceptance.test.ts`（8 例）+ `e2e.harness.ts`：MCP 客户端（真 WS）→ **真实 relay 子进程** → 页面内 `AgentBridge`（原样复用）→ agentOps → repositories → `fake-indexeddb`；harness 仅注入 Node 侧最小 `WebSocket`（Node 无原生实现）。§9.8 场景（resolveEntity 零候选 → 建客户「王五/深蓝科技」预览→确认 → `fin_createLedger` 建默认账本 → 记 2000 支出 `status=待对账` → 按 customerId 读回账目 → 记沟通读回档案 → 建待办「周五回访王五」→ 查待办）跑通 |
| 第 7 步 补强断言 | ✅ ①relay 记一笔/记沟通 vs 手工调 repository，`transaction:created`/`customer:contacted` 载荷键集逐字段一致；②编辑流水**不再**触发 `transaction:created` 且不新增记录；③读工具投影不含 attachments/relations 全量与条数上限；④无/错 token 被拒 + 白名单关闭域在 `tools/list` 中直接不出现且点名调用被闸门拒绝 |
| 第 7 步 relay 缺陷修复 | ✅ E2E 暴露三处（均补 `relay.harness.test.ts` 真机回归，逐条验证「改回即挂」）：①**连接分流缺失**——Agent 端点（无 `role`）落进 browser 分支覆盖 `browserConn`，唤醒请求发回 Agent 自身致**调用永久无响应**，改为显式二分支（`role==='browser'` 走页面桥 / `role===null` 走标准 MCP 路由）；②**回包信封丢 `ok`**——`onBrowserMessage` 只 `resolve(data)`，下游 `res.ok !== true` 恒真，工具执行成功却一律回「执行失败」，改为 `resolve({ok,data})`；③**`listTools` 信封错位**——清单实际在 `data.tools`，取 `r.tools` 会**静默丢光全部工具** |
| 第 7 步 relay 运维增量 | ✅ `--dev`：**仅本地联调/自动化**下预览响应自动附一次性 `confirmToken`（供脚本跑通「预览→确认→执行」；非 dev 不签发，避免架空确认闸门）；`WORKHUB_RELAY_DEBUG=1`：打印浏览器往返回包，供排查「有回包但客户端收不到」 |
| 测试 | ✅ `eventSink.test.ts` 15、`resolver.test.ts` 8、`whitelist.test.ts` 5、`agentOps.alignment.test.ts` 21、`step5.tools.test.ts` 16、**`relay.bridge.test.ts` 17**（token 拒绝/白名单/confirmToken 一次性与超时/协议完备/真实 WS 帧握手）、**`bridge.test.ts` 9**（zod→JSON Schema 单源、预览拦截、白名单闸门、真实 WS 往返）、**`skill.parity.test.ts` 6**（实现↔skill 源↔生成产物三方一致）、**`csp.test.ts` 4**、**`aiSettings.test.ts` 4**、**`e2e.acceptance.test.ts` 8**（§9.8 主干 + 四条补强）、**`relay.harness.test.ts` 7**（relay 真机回归）；agentOps 合计 **112 条全绿**（全仓 128 条） |
| 未开工（后续） | ⏳ 会话历史落 settings、撤销栈、离线规则模板兜底。观察项：`habit` 域无「创建习惯」工具（Agent 只能打卡 / 删除，无法新建）。注：P2 动作扩面（编辑/删除/高风险变更）与白名单配置页**均已交付**，不再属未开工 |

**四轮补充（2026-09-11，Issue #134 「今日到期 / 逾期」分开展示）**：① **首页「今日待办日程」按两段渲染**——此前「今天」口径（`isDueToday` = 今日到期 ∪ 逾期未完成）混在一列按截止时间排序，逾期条目会被「今天还没到点」的条目稀释，而恰恰是逾期最需要被看见。现拆为**两个互斥分组**：**已逾期**置顶（红色组头 + 左侧 danger 竖条 + 浅红底 + 「已逾期 2 天 3 小时」时长文案，提示「先补这些」）、**今日到期**在后（蓝色组头 + `HH:mm 到期` + 「按计划推进」）；顶部加「N 逾期」胶囊（为 0 不显示）。② **口径拆分与互斥保证**——新增 `isTodoOverdue`（未完成 + 截止**时刻**早于此刻，按时刻而非自然日：今天 09:00 的待办过了 09:00 就是逾期，否则「逾期」列在当天永远为空）与 `isTodoDueToday`（未完成 + 截止落在今天 + **未过点**，滤掉 `isTodoOverdue` 以保证与逾期组互斥、同一条待办不会在两列重复计数）；两者并集恒等于 `isDueToday`，即**拆分不改变「今天」总量，只改变呈现粒度**（`isDueToday` 保留为含集口径，供待办中心「今天」视图与指标卡使用）。③ **指标卡同步拆数**——「今日待办 · 还剩 N 项」下补一行副读数「今日到期 X · 逾期 Y」（逾期为 0 时不显示逾期项），与日程卡分组同源。④ **待办中心新增「逾期」入口**——左栏智能清单在「今天」之后插入「逾期」（原「今天」不变，含集口径不变；「逾期」是它的收窄子视图，逾期提醒条点进去仍落在「今天」）；新建待办兜底可见性判断同步补 `overdue` 分支。新增 `src/modules/todo/__tests__/dueOverdue.test.ts` 10 条（含并集等价与互斥断言），测试 238 → **248**；lint / tsc / check:icons / build 全绿。

**五轮补充（2026-09-11，Issue #134 逾期改按天口径）**：四轮的逾期按**时刻**判定（今天 09:00 的待办过了 09:00 就进「逾期」组），但用户口径里的「逾期」是**跨天未完成**（过了期限还没交），不是「当天钟点过了」——当天的钟点过了仍在「今日到期」里按计划推进即可，跨天未完成才叫逾期。① `isTodoOverdue` 改为按天：`dayjs(dueAt).format('YYYY-MM-DD') < todayStr`，参数由 `now: Dayjs` 换成 `todayStr: string`（默认取当天）；`isTodoDueToday` 去掉 `!isTodoOverdue` 过滤——按天口径下两组天然互斥（今天 vs 今天之前），今日已过点条目留在「今日到期」组。② 新增 `overdueDays`（今天 - 截止日，自然日差，恒 >= 1），供「已逾期 N 天」催办文案；首页日程卡去掉原「已逾期 X 天 Y 小时」的时分粒度，统一为「已逾期 N 天」。③ 调用点全部改传 `todayStr`：`DashboardPage` 指标卡副读数、`TodayTodosCard` 两分组、`TodoPage` 逾期清单计数 / `overdue` 视图过滤 / 列表行内「已逾期 N 天」标记 / 新建兜底可见性。修复当天的分组两列来回横跳与逾期天数随时分秒跳动的问题。`dueOverdue.test.ts` 重写为 16 条（按天判定 / 两组互斥 / 并集等价 / `overdueDays` 自然日差 / 终态与无截止不进组），测试 248 → **254**；lint / tsc / check:icons / build 全绿。

**六轮补充（2026-09-12，agentOps 功能性遍历审计 + 两处缺陷修复）**：以「从未适配过本项目的标准 MCP Agent」视角，经**真实 relay（非 `--dev`，强制走「预览 → `confirm_preview` 取票 → 执行」）+ 页面同款 AgentBridge + 真实 IndexedDB** 对 27 个工具逐个遍历，并补 26 条边界用例（新探针 `src/agent/__tests__/functional.sweep.test.ts`，审计报告 `docs/审查报告-agentOps功能遍历-20260912.md`）。① **正向 29/29 全通过**；边界 26 条中 24 条通过，**2 条暴露真缺陷**。② **P1-1 `todo_createTodo` 缺关联校验**：挂靠不存在的客户/项目**静默创建成功**（`executor.ts` 直接 `todoRepo.put`，三项无校验），而 `note_*` / `project_*` 乃至同族的 `todo_updateTodo` 同类场景均正确拒绝 —— create 路径单点遗漏，且 `todo_updateTodo` 自身也漏了 `listId`。修法：抽共用 `assertLinks()`，**6 处关联校验全部收口**（todo_create/update、note_create/update、project_create/update），消灭「每个函数各写一遍」的漂移源。③ **P1-2 生成器与运行期 schema 漂移**：`gen-skills.mjs` 内联了一份「与 `jsonSchema.ts` 同口径」的简化拷贝，运行期修好 union 分支后它没跟，导致 `fin_recordTransaction` 的 6 个关联字段在 skill 文档与 `mcp-tools.json` 里被生成成 `{"type":"number","enum":[null,null]}`（运行期真相是 `anyOf: [string, array]`）。修法：生成器改为复用运行期同一份实现（`skillSource` 再导出 `zodToJsonSchema`），并把 `buildToolsList()` 从 `bridge.ts` 抽出供测试调用，`skill.parity.test.ts` 新增「运行期 schema ↔ `mcp-tools.json` **逐字段深度比对**」与「`listTodos.priority` 不得标必填」两条回归锁 —— 原先只比工具集/风险/域，故此漂移在 464 条全绿下也无人发现。④ **P2-1 `listTodos.priority` 假必填**：zod 为 `.optional().transform(...)`，最外层 `ZodEffects` 被必填判定误判（全量 125 字段仅此 1 处）；后果是 Agent 依 schema 强行传该**过滤器**值，会静默过滤掉本应返回的待办；修法为 `isOptionalField()` 剥包装后再判（`z.string().nullable()` 仍为必填，不误伤）。⑤ 本轮一并补正本文件此前滞后之处（工具数、白名单配置页、`cspRelayPlugin`）。

**七轮补充（2026-09-12，relay 落位 + HTTPS 接入 + 线上验收）**：① **relay 落位（拓扑甲）**：宿主机 nginx 9001 继续托管静态与 `/api`，仅新增 `location /relay` 反代到 `serve.mjs`（systemd `nexus-relay.service`，`127.0.0.1:9100`）。三个不能省的配置：`HOST=127.0.0.1`（`serve.mjs` 默认绑 `0.0.0.0` 且自身没有 host 安全闸门，不设就绕过 nginx 暴露 9100）、`access_log off`（浏览器端点 token 在 URL query，否则凭证落 access.log）、`proxy_read_timeout` 放大到 3600s（relay 无周期性心跳，默认 60s 空闲会被掐断，表现为桥反复重连）。验证：公网 9001/relay 返回 101、`/api/health` 200、站点静态 200。② **HTTPS 接入**：`dev.fpigeon.fun` 经宿主机 80/443 的 docker nginx（容器 `anime-nginx`，宿主机 nginx 只管 9001/9088）接入，**复用既有通配符证书 `*.fpigeon.fun`**（无需重签），全量反代到 `172.18.0.1:9001`。副作用是好的：页面协议变 https 后桥自动推导 `wss://`，此前「relay token 明文过 HTTP」的风险随之消除。③ **验收脚本补 wss 支持**：`scripts/acceptance.mjs` 的 MiniWS 由纯 `node:net` 扩展为按 URL 协议选用 `node:tls`（证书校验保持开启），否则线上上 HTTPS 后验收脚本直接不可用。④ **线上遍历探针**：新增 `src/agent/__tests__/sweep.cases.ts`（本地/线上**同一套**用例与断言，默认走「读工具回读」口径；本地可注入 `records`/`bulkSeedTransactions` 加强为落库级核对）与 `functional.sweep.online.test.ts`（env 驱动，缺 env 则 skip），避免「线上再测一遍」退化成第二套实现。⑤ **前端产物部署 + 线上验收结果**：`wss://dev.fpigeon.fun/relay` 正向 **31/31**、边界 **26/26**、运行期 schema 与静态快照**零差异**，协议层 **11/11**。两个必须记住的教训：**(a)** 只部署 relay 而不重新构建前端，线上跑出的仍是**旧构建**的行为（`B1`/`B5` 照旧失败）—— 探针倒是因此证明了它测的是线上真实产物；**(b)** 探针自身要适配线上：`e2e.harness.ts` 的 `NodeWebSocket` 原本写死 `u.port || 80` 且无 TLS，连 `wss://` 会打到 80 端口拿到 301，需补 TLS（与 `acceptance.mjs` 同款修法）。另外，桥的启用已可用 puppeteer 自动化（桥的执行体在页面进程内，必须走浏览器 —— local-first 的硬边界）。（⚠️ 历史轮次：此处域名 `dev.fpigeon.fun` 已作废，测试环境现为 `http://<TEST_HOST>:9001` 明文 HTTP 无域名）

**八轮补充（2026-09-13，一键接入任意 Agent：`npm run agent:setup`）**：目标是「一条命令把本项目配进任意 Agent 工具」，对标飞书 CLI 的 `npx @larksuite/cli@latest install`（探测 → 写配置 → 提示重启）。① **先补传输层，否则配置写了也白写**：relay 的 Agent 端点是裸 WebSocket，而 Codex / Hermes / opencode / WorkBuddy 的 MCP 客户端只实现 stdio 与 Streamable HTTP —— **没有一家支持裸 WS**，直连方案物理不成立（客户端按 Streamable HTTP 发 POST，relay 只认 Upgrade 握手，426）。新增 `relay/mcp-stdio-shim.mjs`：对 Agent 讲标准 MCP over stdio，对 relay 用 WS 连出，消息原样双向转发；零新增依赖（自实现最小 RFC6455 客户端，与 `acceptance.mjs` / `ws-server.mjs` 同一口径）；**stdout 只走协议**（任何日志进 stdout 都会被上层判为「MCP 协议错误」）、**不冒充鉴权**（token 仅作 `initialize` 的 `accessToken` 透传）。断线策略：入队 + 退避重连，退避到阈值就把队列**逐条回以可操作错误**而不是静默排队（与 relay 侧「桥离线必须回可操作错误」同一纪律）。② **`scripts/agent-setup.mjs` 的通用探测表**：`TARGETS` 一行一个工具（探测依据 = 配置目录或 PATH 命令），七家已覆盖，新工具只加一行、流程不改。**各家格式差异是这一轮最容易写错的地方**：Hermes 用 **YAML 的 `mcp_servers:`**（不是 JSON 的 `mcpServers`）、Codex 用 TOML 的 `[mcp_servers.<name>]`、opencode 有 **V1（名字直接挂 `mcp`）与 V2（`mcp.servers`）两套结构**（从已有配置自动探测，可用 `--opencode-schema` 覆盖）。③ **三件套分工**：MCP 条目 + 规则 + skills。规则只维护一份 —— 新增 `AGENTS.md` 作为**本仓库面向 AI Agent 的唯一入口**（技术栈锁定 / 目录地图 / 常用命令 / 八条硬性工程纪律 / 提交规范 / 禁区 / 协作节奏）；Codex / Hermes / opencode 原生读它，Claude Code / Gemini / Cursor 只写**薄壳**指回去（避免 N 份规则各自漂移）。skills 默认只投一份元技能 `workhub-bridge`（只讲 MCP schema 表达不了的四件事：桥在线是前置条件、中风险「预览→转述→取票→重试」四步、实体消解不许猜 id、读工具会截断），**不默认全投 27 份** —— `tools/list` 已经把工具 schema 给了 Agent，重复投喂只抬高固定成本。④ **三条纪律 + 对应的回归锁**：(a) **不越界** —— JSON 走键合并、TOML/YAML/Markdown 走「托管块」标记，只替换我们写的那一段；Hermes 的 `mcp_servers` 段落合并要**保留用户已有的其它服务器**，遇到行内 flow 写法**宁可报错也不写坏用户文件**（本项目零新增运行时依赖，不引 YAML 库，所以只处理能安全处理的窄形状）；(b) **幂等** —— 内容没变就不落盘（重复运行零 diff，`--dry-run` 因此可信），改前留 `<file>.bak-workhub-agent-setup`；(c) **可回退** —— `--uninstall` 只摘自己写的，不误删用户条目。⑤ **token 只有一个落点**：`~/.workhub/relay.json` 的 `{url, token}`。**项目级配置（`opencode.json` / `.mcp.json`）是可以入库的，往里写 token 等于泄密**，故所有配置里都不出现 token；切环境（本地 ↔ 远程）就是改这一个文件。同时**刻意不设默认地址**：开发/测试阶段站点地址会变，代码里写死等于给所有人埋一个指向临时环境的隐性依赖。⑥ **两个必须说清的口径**：**桥必须人工启用** —— 工具实现在页面进程内（要访问 IndexedDB，relay 零特权不持数据），所以「打开站点 → 设置 → AI Agent 桥 → 启用」这一步自动化不了，`tools/list` 报 `-32001` 时**不是配置错误**，别改参数别重试；**写进配置的 node 路径要耐久** —— 不能直接用 `process.execPath`（可能是包管理器/宿主注入的**带版本号**路径，升级即失效），改为优先挑 `~/.local/bin/node` 这类不带版本号的稳定入口。⑦ **测试**：`stdioShim.test.ts` 7 条（真起 relay 子进程 + 真实 WS 帧，以「普通 MCP 客户端」身份走完握手/清单/调用；断言 stdout 全过程**零条**无法 `JSON.parse` 的行；桥离线与 relay 不可达**都必须有响应**而非挂起；URL 路径写错须**立即失败并指名路径**，不许干等到超时后误报成网络问题）+ `agentSetup.test.ts` 35 条（纯函数：托管块幂等与自愈、YAML 段落合并与保留他人服务器、skills slug 合规、参数解析；集成：临时 HOME + `WORKHUB_PROJECT_ROOT` 下真实落盘，验幂等 / `--dry-run` 不落盘 / `--uninstall` 不误删 / **token 不在可入库文件里** / 缺 `AGENTS.md` 报错）。测试 474 → **516** 全绿；`tsc -b` / `eslint src` / `check:icons` / `vite build` 全绿。详用见 `docs/一键接入-Agent说明.md`。

### 未来项（已定但不急）

- Tauri 2 原生打包三端（repository 层已为 SQLite 预留）
- 灵感闪现接真 LLM（现为规则引擎，评分逻辑已模块化）
- 多工作区数据隔离、成员邀请流程
- 笔记多级子文件夹 / 拖拽移动（现为单层平铺 + 右键/行内移动）
- 笔记版本记录（轻量快照回滚）

## 六、更新规则（重要）

1. **同步时机**：任何改变"状态"的开发动作（完成一个阶段/修复一批问题/新增一个模块/部署变更），必须在**同一个 commit** 更新本文档对应表格与「最后更新」时间
2. **责任主体**：主 agent 与所有子 agent 都遵守；派工时 prompt 中必须包含本要求
3. **与 Changelog 的分工**（2026-10-09 调整）：根目录 `CHANGELOG.md` 按**版本**记摘要、**发版本时**追加；`docs/CHANGELOG-详细流水-*.md` 是历史逐条流水（**已归档、不再追加**）；本文档**原地更新**（当前态快照 + 逐轮记录）。文中「见 README Changelog N」属历史引用，那些条目现位于归档文件
4. **冲突处理**：若发现本文档与代码实际状态不符，以代码为准，并立即修正文档

---

*本文件由 yingshu0218 于 2026-09-07 建立。*
