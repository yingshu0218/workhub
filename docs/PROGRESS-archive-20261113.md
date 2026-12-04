# 进度历史归档（2026-11-13）

从 PROGRESS 迁入2026-11-08、2026-11-03与2026-11-02共七轮记录（2026-11-17 追加迁入两轮），以下原文保留当时口径，不作为当前状态依据。当前进度见 [PROGRESS](PROGRESS.md)。

**上一轮**：2026-11-08（**一条命令 + 浏览器授权：`/authorize` 设备授权流**）
**背景**：用户要 WorkBuddy 式认证 —— 复制一条命令，弹出页面点当前账户授权，不再手抄 token、也不去翻容器日志。
**① relay**：新增 `/device/code`（无鉴权签 `device_code` + 8 位用户码，10 分钟）、`/device/approve|deny`（**必须站点登录态**，复用 `authorizeMint` 的 PB `auth-refresh` 校验）、`/device/token`（CLI 轮询；批准后**一次性**回 relay token）。设备码只存内存，重启即失效；签发与轮询分别限速。
**② 授权页**：新增 `/authorize`（`AuthorizePage`，放在 Shell 之外、仍在 AuthGate 内）：显示用户码与当前账户，可「授权 / 换个账户」；页面**只提交 `user_code`**，长期 token 不经过页面。
**③ CLI**：`npm run agent:setup -- --url wss://<站点>/relay --login`：请求设备码 → 打印并自动打开授权页 → 轮询 → 把 token 写入 `~/.workhub/relay.json`，再继续原有 MCP 配置写入。可复制的命令里**只有站点地址，没有 token**。
**④ 设置页**：「Agent 侧接入（复制即用）」命令改为 `--login`；`--print-prompt` 的一次性配对码路径保留。dev 的 vite 插件也注入 `authorizeMint`（本机 PB），本地能走通同一条授权链。
**⑤ 构建修复（CNB 实测）**：首次镜像构建在 `vite build` 阶段失败 —— `.dockerignore` 把 `CHANGELOG.md` 排除了，`?raw` 解析不到。已从排除清单移除（它是「关于」页的构建期数据源），并加注释防止再被当大件删掉。
> **本轮验证**：`relayHttp.test.ts` **+5 条**（签发 / 待授权轮询 / 批准兑换且一次性 / 拒绝 / 反代地址）+ `authorizePage.test.tsx` **3 条**（只提交 user_code / 未登录不发请求 / 服务端原话透传）+ `agentSetup.test.ts` **42 条**（+3：`--login`、`ws→http`、`wss→https`）+ `aiBridgePair.test.tsx` **+1 条**（命令含 `--login` 且不含 token）；`npm run check:all` 全绿 —— **1162 passed / 0 failed / 7 skipped**（144 文件 / 1169 用例）；`npm run build` 通过。

**上一轮**：2026-11-08（**修掉「首次配对前不能生成配对码」：后台页面可用登录态直接生成接入 token**）
**背景（用户实际卡点）**：设置页「生成配对码」在 `ai.bridgeToken` 为空时直接报「尚未配对，无法签发配对码」，而 `/pair/new` 又只认 relay token —— 首次接入的人既没有 token、又必须先有 token 才能签，形成死循环，只能去翻容器日志找引导码。
**① relay 增加第二鉴权通道**：`createRelay({ authorizeMint })`。`/pair/new` 仍优先认 `Bearer <relay token>`；未命中时交给宿主注入的回调（`scripts/serve.mjs` 用 PocketBase `users/auth-refresh` 校验**站点登录态**）。relay 本体仍不 import 任何业务代码。
**② 页面流程**：`AiBridgeSection` 取 `getAuthToken()`（AuthGate 写入的 PB 登录态）；本页尚无 relay token 时，「生成接入 token」= 签一次性码 → **立即兑换** → 把 relay 下发的长期 token 写入 `settings.ai.bridgeToken` 并重连。**token 仍由 relay 下发，页面不自造**（2026-10-28 事故的硬约束不变）。已有 token 时按钮仍是原语义：签 5 分钟一次性码给 Agent / 第二台设备。
**③ UI 口径**：按钮按状态显示「生成接入 token / 生成配对码」，说明改为「无需先配对，生成后复制到 MCP 客户端的 `Authorization: Bearer`」；启动日志引导码降级为兜底。
> **本轮验证**：`relayHttp.test.ts` **+2 条**（站点登录态可签码并兑换 / 错误登录态仍 401）+ `aiBridgePair.test.tsx` **7 条**（新增「未配对但已登录：签码并自动兑换写入 token」，改写「未登录时提示引导码兜底」）；`npm run check:all` 全绿。

**上上轮**：2026-11-08（**设置页新增「关于」：版本号 + 更新日志**）
**范围**：纯展示，不改业务数据、同步 schema 与任何写库路径。
**① 新 tab**：`SettingsPage` 的 `TABS` 增 `about`（图标 `info`），`AboutTab` 并列展示两个版本号 —— **应用版本**取 `package.json`（构建期 `__APP_VERSION__` 注入，vite / vitest 同源，源码不抄第二份）、**最新发布**取 CHANGELOG 中首个已发布里程碑。两者刻意不合并成一个号（AGENTS §7 的两套版本号）。
**② 更新日志**：新增 `modules/settings/changelog.ts`，`?raw` 引入仓库根 `CHANGELOG.md` 并解析 `##` 段落；只收 `vX.Y.Z` 与「未发布」，跳过「记法约定 / 更早（未打 tag）」；正文复用笔记模块 `renderMarkdown`（marked + DOMPurify）渲染，默认展开最新版本、点行折叠/展开。
**③ 为什么不在前端维护第二份日志**：CHANGELOG 是版本变更唯一事实源，复制一份必漂移；解析器抽成纯函数，边界（正文 `###` 小标题、`---`、非版本章节）由单测锁住。
> **本轮验证**：`changelog.test.ts` **4 条** + `aboutTab.test.tsx` **2 条**；`settingsSmoke` 由 8 tab 扩到 **9 tab**；`npm run check:all` 全绿；`npm run build` 通过（`__APP_VERSION__` 与 `CHANGELOG.md?raw` 均能从构建产物正常注入）。

**上上上轮**：2026-11-03（**停用「团队笔记」概念：速记只通向待办**）
**① 速记卡只留一个出口**：删掉「归入团队笔记」大按钮与暂存区每行的「归笔记」；`convertDraft` / `convertStashed` 收窄成只转待办，`to === 'note'` 的分支与提示语一并删除（不留「看着能用、其实没人调」的暗路）。领域函数 `convertQuickNote(..., 'note')` **保留**（有用例覆盖），将来恢复入口只需把按钮加回来；用户可见的「归入团队笔记」提示与归档链接 title 同步改口。
**② 通知项停用团队 Webhook**：「企业微信 / 钉钉 Webhook 协同同步」从通知设置列表移除；`settings.notifications.webhook` 字段保留，不迁移数据。
**③ 外观预览示例文案中性化**：「团队协作网格 / 在团队协作中」→「信息网格 / 在日常记录中」——那只是排版预览的假文案，但会让人以为真有能力。
**④ 笔记来源留痕改口**：`quickCapture.ts` 的 `noteOrigin` 从「由…转入团队笔记」改为「由…转入笔记」（3 条通道 + 对应用例断言）。这段文本会写进笔记正文，留着「团队」等于概念没删干净；已存在的旧笔记里的历史文本不动。
> **本轮验证**：`npx tsc -b` / `eslint` 干净；`npm run check:all` **全绿 —— 1142 passed / 0 failed / 7 skipped（141 个文件）**（无新增用例：改动是 UI 可见性与调用链收窄）。

**上一轮**：2026-11-03（**仪表盘去掉页面级标题；工作区收成单一「个人空间」**）
**① 删掉首页标题**：`AppLayout` 的 `TITLES['/'] = 'Focus Synchronizer'` 移除，路由为 `/` 时不再渲染页面级标题（仪表盘自己已有「下午好，阿蓝」问候，再挂一行英文名属纯旁白 —— 2026-10-14 已裁过「UI 不做页面级旁白」）。顺带说明：`NAV_ITEMS` 兜底会把 `/` 匹配成「工作台」，所以必须显式置空，不能只删映射。
**② 工作区改为单一「个人空间」**：`WORKSPACES` 从两项（`ws-main` 团队协作者 / `ws-personal` 个人空间）收成一项 `{ id: 'ws-main', sub: '个人空间' }`；`DEFAULT_WORKSPACE_SUB` 同步改为「个人空间」。切换器按 `WORKSPACES.length > 1` 判定：只有一项时不显示下拉箭头、点不开面板、也不再许「加入工作区（即将上线）」的愿 —— 单选项的"切换"是假的。等真有多工作区再放出来。
> **本轮验证**：`npx tsc -b` / `eslint` 干净；`npm run check:all` **全绿 —— 1142 passed / 0 failed / 7 skipped（141 个文件）**（本轮无新增用例：改动是渲染层文案与可见性）。

**上一轮**：2026-11-03（**Web 端改为「服务端唯一真源」：浏览器不再持有第二份真源**）
**背景（正式站实况）**：镜像部署后服务端 8 个业务集合全 0，浏览器打开却仍是 ¥18.5 万演示数据。根因是 Local-First 下浏览器本地库**本身就是一份真源**，同步只做 LWW 合并、从不删除本地多余行，于是「服务器被清空」在页面上不可见，两端都以为对方错。用户裁决：**Web 版就是服务器上的那一套；离线由桌面端承担，Web 不做离线兜底。**
**① 写入直达 PB**：新增 `storage/serverFirst.ts`（`createServerFirstAdapter`）—— `put/update/delete` 先打 PocketBase，**服务端成功后才落 Dexie**（Dexie 从此只是镜像）；`enqueue` 变 no-op（没有队列，也就没有「攒着等同步」的窗口）。被 LWW 判为过期或远端是墓碑时**不写镜像**，2s 去抖触发一次对齐，让镜像跟随服务端。
**② 启动与周期全量对齐**：新增 `sync/convergeFromServer.ts` —— 逐表拉服务端全量，**远端没有的本地行物理删除**；远端有的行**先删本地再 `mergeRemoteRecord`**（必然走「新建」分支 ⇒ 绕开 LWW 的「本地更新则不覆盖」，实现远端必胜）。复用既有归一化，不自写第二套（json 三形态、墓碑、localId 还原、link 派生都在那里）。`attachments` 一并纳入，但**内容没变就跳过重下**（比对 `updatedAt` + 本地是否已有文件）——否则每 60 秒把所有附件重下一遍。
**③ 只对 Web 生产生效**：`platform/env.ts#isServerFirstWeb()` = `import.meta.env.PROD && !isTauri()`。`main.tsx` 覆盖适配器注册，并跳过 seed / backfillDemoRelations / `autoConfigureSameOriginSync` / `syncEngine.start`；`AuthGate` 放行后动态 import 对齐一次（token 只有登录后才有，启动时对齐必然失败）。**桌面端与 dev 完全不变**。
**④ 摘掉 Web 的离线壳**：`public/sw.js` 导航从「network-first + 回退缓存 `index.html`」改为**只走网络**，断网返回 503 提示页；缓存名 bump 到 `nexus-static-v3`。旧行为是断网也能打开旧页面、再读本地库 —— 正是这次事故的复现路径。
**⑤ token 键收口**：新增 `shared/authToken.ts`（`AuthGate` 与服务端直连适配器共用同一份键与读取口），避免存储层反向依赖 React 组件。
**⑥ 徽章改说人话**：`sync/badge.ts` 增加 `mode: 'server'` 分支 —— Web 生产显示「服务器／无法连接／对齐中」，不再出现「仅本机／待推送 N 条」这种描述不存在对象的文案；`AppLayout` 按 `isServerFirstWeb()` 传 mode。
**⑥′ 对齐兼作连通性探测（真机验收当场发现并修）**：首版上线后徽章**永远停在「检测连接…」**——因为 server-first 下同步引擎没启动，而连通性一直是由引擎心跳写的。新增 `runConverge()`：对齐前写 `checking`，成功写 `online/synced/lastSyncAt`，失败写 `offline/lastError`；生产三处调用点（`main` / `AuthGate` / 设置页）全部改走它，`convergeFromServer` 保持纯函数供测试。
**⑦ 设置页换掉旧的同步表单**：server-first 下「云端同步」页签改为一张卡片（数据在服务器上 + 「以服务器为准重新对齐」按钮），隐藏服务器地址/同步账号/全量推送 —— 那套是「本地库 + 手动接中心」的旧模型。
**⑧ 补齐用例**：新增 `storage/__tests__/serverFirst.test.ts`（8 条）+ `sync/__tests__/convergeFromServer.test.ts`（7 条，含 `runConverge` 的 online/offline 状态上报），锁住「先服务端后镜像／跳过不写镜像／失败抛错不落库／本地专属表不上行／远端必胜／附件未变不重下／未登录抛错／对齐即探测」。⚠️ 两个坑记下来：① 测试里**不能 `vi.mock('@/sync/pocketbaseAdapter')`**（会把同模块其他导出抹成 undefined 拖挂并发用例），改用依赖注入；② **fake-indexeddb 不能可靠往返 Blob**，附件用例用「有 `size` 的对象」这个最小等价形状，实现侧的判据也据此写成鸭子类型（不用 `instanceof Blob`，跨 realm 会假阴性）。
**⑨ 为「桌面端连服务器」补一条前置修正**（用户 2026-11-03 决定：桌面端要连）：`ServerFirstAdapter` 的 `delete` 不再一律物理删——**活记录**先在服务端落墓碑（`deleted:1` + `updatedAt` + `rev+1`）再删镜像；**墓碑记录**才走物理删（说明墓碑已收敛，对应回收站 30 天清理）。不这么改，脱机设备只要还持有活副本，下次 push「查不到远端」就会 POST 新建，把已删记录复活。同时实测服务端对桌面端 origin 放行：`OPTIONS` 预检回 `access-control-allow-origin: *`、`allow-headers: authorization`，`index.html` 的 `connect-src` 已含 `https:` ⇒ **网络层无障碍，桌面端无需改代码即可接入**。
**⑩ 同步登录与页面登录同口径**：新增 `shared/authIdentity.ts#toLoginIdentity`（不含 `@` → `<小写>@workhub.local`），`AuthGate` 与 `pocketbaseAdapter.login` 同时改用它。此前同步登录直接发裸用户名，而 PB 的 `identityFields` 只有 email ⇒ **桌面端接服务器时填「用户名」必然 400**（页面能登、同步登不上，最难查的一类形态）。现在三处（页面 / 首启 / 同步）同一套映射。
> **本轮验证**：`npx tsc -b` 与 `eslint` 干净；新增 15 条用例全过（`serverFirst` 9 条含墓碑/物理删两条分支、`converge` 7 条含 `runConverge` 状态链）+ `authIdentity` 3 条；`npm run check:all` **全绿 —— 1142 passed / 0 failed / 7 skipped（141 个文件）**。
> **真机验收（2026-11-03 03:0x / 10:4x，正式站 `646a171` → `aaf6189`）**：无头 Chrome 持临时账号打开首页 —— 控制台出现 `[server-first] Web 端启用…` 与 `已与服务端对齐：写入 0 条、清理 0 条`；首屏全空（累计收款 ¥0 / 0 位客户 / 今日待办 0 / 暂存区 0），`18.5` 与「仅本机」字样均不出现；非登录页（token 生效）；徽章显示「服务器」。**写入链路也实测通过**：在页面「随手速记」输入并点「转入待办」后，服务端 `todos` 出现 1 条（`localId = ws-main:td:SxDBLyMaOL`，标题与输入一致）、`quickNotes` 1 条 —— 证明「写直达 PB」真的落到服务器，不只是写了浏览器镜像。验收后已删除该临时账号与 2 条测试记录，服务端恢复为空（`users=1` 仅用户本人账号，其余集合 0）。⚠️ 首轮发现徽章停在「检测连接…」，即上文 ⑥′。
⚠️ **仍待办**：`docs/多端App改造方案-Tauri.md` 里「桌面端是否要连服务器」还没定（当前按纯本地实现，**本轮不动桌面**）；server-first 只覆盖业务表，`focusSessions`／`trashBatches` 仍是纯本地（设计如此，不参与对齐）。

**上一轮**：2026-11-02（**认证口径复核与收尾**：用户名退成展示字段）
**范围**：接下面的「首启自助注册」，只补测试锁、统一文档口径、清理旧脚本，不新增功能。
**① 首启请求必须传原始用户名**：`/setup/user` 收用户输入，后端校验「不能含 @」并自行拼 `<用户名>@workhub.local`；只有登录端做映射（`AuthGate.toIdentity`）。`authGate.test.tsx` 补了请求体断言 —— 此前误传映射值也能全绿（已做变异校验：还原旧写法该用例变红）。
**② username 退成可选展示字段**：`passwordAuth.identityFields` 固定只有 `email`（0.40 文本字段无 UNIQUE，加 username 必被拒）；首启只 best-effort 补字段，**补不上就不往建号请求里带**（否则 PB 以未知字段 400，首启锁死）。旧的 `patch:users-auth` 脚本与 npm 命令已删除，已有部署无需任何 patch。
**③ 占位邮箱统一小写**（真机发现的边界）：PB 0.40 **不归一化邮箱大小写**（实测 `Alice@...` 与 `alice@...` 是两个值）。现在 `parseSetupInput` / `AuthGate.toIdentity` / `entrypoint` 三处都用 `<用户名 小写>@workhub.local`，username 仍按输入展示 —— 注册 `Alice` 后输 `Alice` 或 `alice` 都能登录。
**④ 兜底管理员只按 email 建号**：`entrypoint.mjs` 的 filter 不再引用可能不存在的 `username` 字段（新库查询会 unknown field 400）；建号也不写 username。
**⑤ 顺带**：`AuthGate` 三处表单统一用设计系统 `Button`（补 `type` 透传）；`todoRowDetail` 深链清参断言改为等待导航落地（修全量并发下的假红）。
> **本轮验证**：`setupRoutes.test.mjs` **14 条** + `authGate.test.tsx` **8 条** + `buttonSubmit.test.tsx` **1 条**；`npm run check:all` 全绿 —— **1123 passed / 0 failed / 7 skipped**（138 文件）。**真实 PB 0.40.2 空库冒烟全过**（临时目录、未进仓库）：全新库按 email filter 查询 200 / 兜底管理员建号 200 / `hasUsers=false` / setup 建号 200 / 映射邮箱自动登录 200 / 第二次 409 / 大写用户名归一化后大小写均可登录。
⚠️ **状态**：代码已提交，推送与线上部署以 git / 发布记录为准。
