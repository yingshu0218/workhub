#!/usr/bin/env node
/**
 * 一体化容器入口：PocketBase + 站点/relay + **同源路由**。
 *
 * 为什么要这层：前端用**相对路径**请求 `/api/...`（见 src/sync/pocketbaseAdapter.ts），
 * 所以页面与 PocketBase 必须同源 —— 否则跨域 + 撞 CSP。而 `scripts/serve.mjs` 只托管
 * `dist/` 与 `/relay`，它不代理 `/api`。这里就把三件事收在一个进程里：
 *
 *   ┌ 对外只暴露一个端口（PUBLIC_PORT，默认 80）────────────────────────┐
 *   │  /api 、/api/** 、/_/ 、/_/**   → PocketBase（127.0.0.1:8090）      │
 *   │  其余（含 /relay 与 WebSocket 升级）→ serve.mjs（127.0.0.1:9001）  │
 *   └────────────────────────────────────────────────────────────────────┘
 *
 * 进程模型：node(本文件) 为父进程，拉起 2 个子进程（pocketbase、serve.mjs），
 * 收到 SIGTERM/SIGINT 时一起收掉。**只有 2 个业务进程，不需要 nginx 或进程管理器。**
 *
 * 刻意不依赖任何 npm 包：只用 node: 内置模块 + 全局 fetch（node ≥18）。
 *
 * 环境变量：
 *   PUBLIC_PORT            对外端口（默认 80）
 *   PORT / HOST            内部 serve.mjs 的端口/地址（默认 9001 / 127.0.0.1）
 *   PB_HTTP                PocketBase 监听地址（默认 127.0.0.1:8090）
 *   PB_DATA_DIR            PB 数据库目录（默认 /data/pb_data，**应挂卷**）
 *   PB_HOOKS_DIR           PB hooks 目录（默认 /app/pb_hooks，镜像内自带）
 *   PB_MIGRATIONS_DIR      PB 迁移目录（默认 <PB_DATA_DIR>/../pb_migrations，与库同卷）
 *   PB_SUPERUSER           超管邮箱；与下面的密码**同时提供**时，启动前自动 upsert
 *   PB_SUPERUSER_PASSWORD  超管密码（≥8 位）
 *   PB_IMPORT_COLLECTIONS  设为 "1" 时，**仅在库内还没有任何集合**时导入下面这份 schema
 *   PB_COLLECTIONS         collections.json 路径（默认 /app/pb_setup/collections.json）
 */
import { spawn, spawnSync } from 'node:child_process'
import { applyClientCors } from '../../scripts/client-cors.mjs'
import { forwardHeaders } from './proxy-headers.mjs'
import { createServer, request as httpRequest } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'

// ── 配置 ────────────────────────────────────────────────────────────────────
// APP_DIR 允许覆盖：镜像里是 /app，本机冒烟测试时可以指到别处（否则只能靠 docker 验）。
const APP_DIR = process.env.APP_DIR || '/app'
const PB_BIN = join(APP_DIR, 'pocketbase')

const PUBLIC_PORT = Number(process.env.PUBLIC_PORT || 80)
const WEB_HOST = '127.0.0.1'
const WEB_PORT = Number(process.env.PORT || 9001)

const PB_HTTP = process.env.PB_HTTP || '127.0.0.1:8090'
const [PB_HOST, PB_PORT_RAW] = PB_HTTP.split(':')
const PB_PORT = Number(PB_PORT_RAW)

const PB_DATA_DIR = process.env.PB_DATA_DIR || '/data/pb_data'
const PB_HOOKS_DIR = process.env.PB_HOOKS_DIR || '/app/pb_hooks'
const PB_MIGRATIONS_DIR = process.env.PB_MIGRATIONS_DIR || join(APP_DIR, 'pb_migrations')
/**
 * 超管凭据。**声明为 let**：缺失时由 `resolveSuperuser()` 自动生成并回写这里。
 *
 * 为什么不能是 const：页面首启引导的建号通道（`/setup/status` + `/setup/user`）硬依赖超管凭据，
 * 而 compose 里它是默认留空的。留空 → 引导 503、库里没有任何账号 → 无人能登录，
 * 而用户不该为此去改服务器配置。详见 `resolveSuperuser()`。
 */
let PB_SUPERUSER = process.env.PB_SUPERUSER || ''
let PB_SUPERUSER_PASSWORD = process.env.PB_SUPERUSER_PASSWORD || ''
const PB_IMPORT_COLLECTIONS = process.env.PB_IMPORT_COLLECTIONS === '1'
const PB_COLLECTIONS = process.env.PB_COLLECTIONS || '/app/pb_setup/collections.json'

/**
 * 一次性「全新起步」令牌（2026-12-07）。
 *
 * ## 为什么需要它
 *
 * 用户要的是「拉新镜像部署后就是一个全新产品」，且**不做任何手工操作** ——
 * 不改 compose、不删数据卷、不加环境变量。那就不能靠 `WORKHUB_RESET` 开关
 * （它要求手工改配置），只能由镜像自己判断「这个卷上的数据是旧的，该重置了」。
 *
 * 判据就是这个令牌：数据卷里存着**上一次已生效过的令牌**。启动时比对 ——
 * 令牌一致说明这个卷已经按当前口径初始化过，一个字节都不动；不一致（或没有标记）
 * 说明它是旧版本留下的卷，清库一次并写入当前令牌。
 *
 * ## 为什么是「一次性」而不是「每次启动都清」
 *
 * 每次启动都清库 = 每次重启都丢数据，那是灾难。写入标记让清库只发生一次，
 * 之后容器重建、镜像升级、`docker compose up -d` 都不会再动数据。
 *
 * ## 什么时候该改这个常量
 *
 * **只有当你确实想让所有现存部署清库重走引导时才改**。改一个字符就会让
 * 下一个拉取镜像的实例清空全部业务数据。它刻意不暴露成环境变量 ——
 * 部署方改配置时不该有能力在不知情的情况下触发不可恢复的删除。
 */
const FRESH_START_TOKEN = '2026-11-18-onboarding-v1'

/**
 * 「已按哪个令牌初始化过」的标记文件。
 *
 * 放在 `dirname(PB_DATA_DIR)`（数据卷根）而不是 `PB_DATA_DIR` 里：
 * 清库要删的正是 `PB_DATA_DIR`，标记放里面会被自己删掉，导致每次启动都判定为「未初始化」。
 */
const FRESH_START_MARKER = join(dirname(PB_DATA_DIR.replace(/\/+$/, '')), '.workhub-fresh-start')

/** 超管凭据的落盘位置。同样必须在清库范围之外，否则清库后引导会拿到新凭据。 */
const SUPERUSER_FILE = join(dirname(PB_DATA_DIR.replace(/\/+$/, '')), '.workhub-superuser')

/**
 * 恢复环境待核对的拦截。
 *
 * ⚠️ **不能在文件顶层做**：那样它会早于清库执行，而清库正是要删掉这个标记。
 * 顶层检查会让「拉新镜像即全新产品」在曾标记过待核对的卷上直接启动失败。
 * 所以它必须排在清库之后 —— 见 main()。
 */
function assertRestoreReviewed() {
  if (existsSync(join(PB_DATA_DIR, 'RESTORE_REVIEW_REQUIRED')) && process.env.WORKHUB_RESTORE_REVIEWED !== '1') {
    throw new Error('恢复环境待核对，禁止开放访问')
  }
}

const WEB_TARGET = { host: WEB_HOST, port: WEB_PORT, preserveHost: true }
const PB_TARGET = { host: PB_HOST, port: PB_PORT }

const log = (m) => process.stderr.write(`[entry] ${m}\n`)
const children = []
let shuttingDown = false

// ── 同源路由判据 ────────────────────────────────────────────────────────────
// 只把 PB 自己的路径给它；其余一律交给 serve.mjs（它会做 SPA 回退）。
// 注意 `/api` 与 `/_` 的**精确匹配**也要覆盖：少了它们会落到静态站，返回 404 让人误以为 PB 没起。
const PB_PATH_PREFIXES = ['/api/', '/_/']
const PB_PATH_EXACT = ['/api', '/_']

function routeToPb(rawUrl) {
  const path = String(rawUrl || '/').split('?')[0]
  return PB_PATH_EXACT.includes(path) || PB_PATH_PREFIXES.some((p) => path.startsWith(p))
}

// ── 子进程 ──────────────────────────────────────────────────────────────────
function startChild(name, cmd, args, env) {
  const child = spawn(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], env })
  children.push(child)
  child.on('exit', (code, signal) => {
    if (shuttingDown) return
    log(`⚠️ 子进程 ${name} 退出（code=${code} signal=${signal}），容器一并退出`)
    shutdown(code === 0 ? 1 : code ?? 1)
  })
  return child
}

/**
 * 实际执行清库。只删「数据」，不碰代码与接入凭据。
 *
 * @param {string} reason 写进日志的原因，便于区分「一次性自动」与「手动开关」
 */
function wipeData(reason) {
  // 标记文件与 pb_data 同级（serve.mjs: dataDir = dirname(PB_DATA_DIR)）
  const dataRoot = PB_DATA_DIR.replace(/\/+$/, '').split('/').slice(0, -1).join('/') || '/'
  const markers = [join(dataRoot, '.admin-initialized')]

  log(`🗑️ ${reason}：开始清空业务数据（不可恢复）…`)
  if (existsSync(PB_DATA_DIR)) {
    rmSync(PB_DATA_DIR, { recursive: true, force: true })
    log(`🗑️ 已删除 PB 库目录：${PB_DATA_DIR}`)
  } else {
    log(`🗑️ PB 库目录不存在（${PB_DATA_DIR}），跳过`)
  }
  for (const marker of markers) {
    if (existsSync(marker)) {
      rmSync(marker, { force: true })
      log(`🗑️ 已删除标记文件：${marker}`)
    }
  }
  log('🗑️ 清库完成：实例已回到全新空库状态，页面将出现首启引导')
}

/**
 * 一次性自动清库：让「拉新镜像部署 = 全新产品」无需任何手工操作（2026-12-07）。
 *
 * ## 判据
 *
 * 数据卷根的 `.workhub-fresh-start` 记着**上次已生效的令牌**。
 * - 标记不存在 → 这是旧版本留下的卷（或全新卷）。旧卷清库；全新卷清库是空操作。
 * - 标记内容 ≠ `FRESH_START_TOKEN` → 同上，清库。
 * - 标记内容 = `FRESH_START_TOKEN` → 已经按当前口径初始化过，**一个字节都不动**。
 *
 * 清库后立刻写入当前令牌，因此它只发生一次：容器重建、`docker compose up -d`、
 * 升级到同令牌的镜像，都不会再动数据。
 *
 * ## 为什么标记要放在数据卷根而不是 pb_data 里
 *
 * 清库删的正是 `pb_data` 本身。标记放里面会被自己删掉，下一次启动又判定为「未初始化」，
 * 于是每次重启都清库 —— 那就成了灾难。
 *
 * ## 与 WORKHUB_RESET 的关系
 *
 * 两者独立：这里管「旧卷自动重置」，那个管「随时手动重置」。手动开关是双变量确认，
 * 保留给「已经初始化过、但想再来一次」的场合。
 */
function resetIfFreshStart() {
  let applied = ''
  try {
    applied = readFileSync(FRESH_START_MARKER, 'utf8').trim()
  } catch {
    /* 标记不存在 = 旧卷或全新卷 */
  }

  if (applied === FRESH_START_TOKEN) {
    log(`一次性初始化标记匹配（${FRESH_START_TOKEN}），保留现有数据`)
    return
  }

  // 全新卷（pb_data 不存在）时不必大动干戈：仍然写标记，把「已初始化过」这个事实固定下来。
  if (existsSync(PB_DATA_DIR)) {
    wipeData(applied ? `检测到旧版数据卷（令牌 ${applied} → ${FRESH_START_TOKEN}）` : '检测到未标记的旧版数据卷')
  } else {
    log('未发现既有数据卷：全新部署，无需清库')
  }

  try {
    mkdirSync(dirname(FRESH_START_MARKER), { recursive: true })
    writeFileSync(FRESH_START_MARKER, `${FRESH_START_TOKEN}\n`, { mode: 0o600 })
    log(`已写入一次性初始化标记：${FRESH_START_MARKER}`)
  } catch (e) {
    // 写不进去很危险：下次启动会再次判定为「未初始化」而重复清库。
    // 宁可让容器起不来，也不能静默地每次重启都删数据。
    throw new Error(`无法写入一次性初始化标记 ${FRESH_START_MARKER}：${e?.message ?? e}（拒绝启动：否则每次重启都会清库）`)
  }
}

/**
 * 受控手动清库：`WORKHUB_RESET=1` 时删掉业务数据，让实例回到「全新空库」（2026-12-07）。
 *
 * 手工 `rm -rf ./data` 有三个坑：① 容易漏掉数据目录**之外**的标记文件
 * （`.admin-initialized` 在 `dirname(PB_DATA_DIR)`，与 pb_data 同级）；
 * ② 不知道该删哪些、怕误删挂载卷里的其它东西；③ 删完还得记得超管凭据要留着。
 * 这里把「回到空库」这件事收进一个显式开关，日志写清删了什么。
 *
 * ## 为什么必须要求第二个确认值
 *
 * `WORKHUB_RESET=1` 单值太容易误触（compose 里留着一行就每次启动都清库）。
 * 因此要求同时给出 `WORKHUB_RESET_CONFIRM=DELETE-ALL-DATA`。这个串故意取得
 * 刺眼 —— 复制粘贴时人会停下来看一眼。
 */
function resetDataIfRequested() {
  if (process.env.WORKHUB_RESET !== '1') return
  const confirm = process.env.WORKHUB_RESET_CONFIRM || ''
  if (confirm !== 'DELETE-ALL-DATA') {
    log('⚠️ WORKHUB_RESET=1 但 WORKHUB_RESET_CONFIRM 不匹配，已忽略（未删除任何数据）')
    log('⚠️ 确认要清空全部业务数据时，两个变量都要给：')
    log('⚠️   WORKHUB_RESET=1')
    log('⚠️   WORKHUB_RESET_CONFIRM=DELETE-ALL-DATA')
    return
  }

  wipeData('WORKHUB_RESET 已确认')
  log('⚠️ 请立刻从 compose 里去掉 WORKHUB_RESET / WORKHUB_RESET_CONFIRM，否则每次重启都会清库')
}

/**
 * 保证超管凭据一定存在 —— 页面首启引导的硬依赖（2026-12-07）。
 *
 * ## 为什么必须有兜底
 *
 * `/setup/status` 与 `/setup/user` 都要用超管凭据（`users.createRule` 是 Locked，
 * 页面自己建不出账号）。compose 里这两项默认留空，而**留空的直接后果是：引导 503、
 * 库里一个账号都没有、无人能登录** —— 用户被彻底锁在门外，且日志里看不出原因。
 *
 * 部署方不该为了「能进门」去服务器上改配置，所以镜像自己兜住：
 * 未提供时生成一组随机凭据并落盘到数据卷（0600），此后一直复用。
 *
 * ## 落盘位置为什么必须在清库范围之外
 *
 * 清库删的是 `pb_data` 与 `.admin-initialized`。凭据文件与它们同级但不在删除列表里，
 * 因此清库后引导仍能拿到同一组凭据（否则每次重置都会换一次凭据）。
 *
 * ## 安全性
 *
 * 随机 32 字节 base64url，文件权限 0600，只落在数据卷里、不下发页面、不写日志正文。
 * 提供 `PB_SUPERUSER` / `PB_SUPERUSER_PASSWORD` 时完全不介入，行为与既有部署一致。
 */
function resolveSuperuser() {
  let source = ''
  if (PB_SUPERUSER && PB_SUPERUSER_PASSWORD) {
    source = '环境变量'
  } else {
    // 已落盘则复用：保证容器重建后引导用的还是同一组凭据。
    let reused = false
    try {
      const saved = JSON.parse(readFileSync(SUPERUSER_FILE, 'utf8'))
      if (saved?.email && saved?.password) {
        PB_SUPERUSER = String(saved.email)
        PB_SUPERUSER_PASSWORD = String(saved.password)
        reused = true
        source = `已落盘凭据（${SUPERUSER_FILE}）`
      }
    } catch {
      /* 首次启动：文件还不存在，走下面的生成分支 */
    }

    if (!reused) {
      PB_SUPERUSER = `workhub-${randomBytes(8).toString('hex')}@workhub.local`
      PB_SUPERUSER_PASSWORD = randomBytes(32).toString('base64url')
      source = '自动生成'
      try {
        mkdirSync(dirname(SUPERUSER_FILE), { recursive: true })
        writeFileSync(SUPERUSER_FILE, `${JSON.stringify({ email: PB_SUPERUSER, password: PB_SUPERUSER_PASSWORD })}\n`, { mode: 0o600 })
        log(`未提供 PB_SUPERUSER / PB_SUPERUSER_PASSWORD，已自动生成并落盘：${SUPERUSER_FILE}`)
        log('  页面首启引导将用它建号；密码不写日志、不下发页面，仅存于数据卷（0600）。')
      } catch (e) {
        // 落不了盘就意味着每次重启凭据都会变。仍继续启动（站点可用优先），但要说清后果。
        log(`⚠️ 超管凭据无法写入 ${SUPERUSER_FILE}：${e?.message ?? e}`)
        log('⚠️ 本次用内存凭据继续启动；容器重建后凭据会变，尚未完成首启的实例可能需要重走引导。')
      }
    }
  }

  // serve.mjs 通过环境变量继承超管凭据（scripts/serve.mjs#createSetupService）。
  // 自动生成/复用的值必须同步进 env，否则引导依然拿不到 —— 这是最容易漏的一步。
  process.env.PB_SUPERUSER = PB_SUPERUSER
  process.env.PB_SUPERUSER_PASSWORD = PB_SUPERUSER_PASSWORD
  log(`超管凭据就绪（来源：${source}）：${PB_SUPERUSER}`)
}

function bootstrapSuperuser() {
  if (!PB_SUPERUSER || !PB_SUPERUSER_PASSWORD) {
    log('未提供 PB_SUPERUSER / PB_SUPERUSER_PASSWORD，跳过超管初始化')
    return
  }
  // 必须在 serve 之前跑：SQLite 同一份库被两个进程同时写不安全
  log(`初始化超管 ${PB_SUPERUSER}（幂等 upsert）`)
  const r = spawnSync(PB_BIN, ['superuser', 'upsert', PB_SUPERUSER, PB_SUPERUSER_PASSWORD, '--dir', PB_DATA_DIR], {
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  if (r.status !== 0) throw new Error(`superuser upsert 失败，退出码 ${r.status}`)
}

async function pbToken() {  const res = await fetch(`http://${PB_HTTP}/api/collections/_superusers/auth-with-password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identity: PB_SUPERUSER, password: PB_SUPERUSER_PASSWORD }),
  })
  if (!res.ok) throw new Error(`超管登录失败：HTTP ${res.status} ${await res.text()}`)
  const body = await res.json()
  if (!body?.token) throw new Error('超管登录成功但响应里没有 token')
  return body.token
}

/**
 * 确保「应用内登录」的管理员账号存在（2026-10-28）。
 *
 * ## 2026-12-07：默认不再自动建号
 *
 * 这条路径原本是「首个账号只能由容器建」时代的产物。它与页面首启引导**互相排斥**：
 * `users` 一非空，`/setup/status` 的判据就不成立，引导直接不出现 —— 用户永远没机会
 * 自己设账号密码，也起不了工作空间名。旧部署的 compose 里还留着 `admin` / `password`
 * 这组公开可知的默认值，清库重装后会被它抢先建号。
 *
 * 因此改成**显式 opt-in**：只有 `WORKHUB_ADMIN_BOOTSTRAP=1` 时才按 env 建号，
 * 默认走页面引导（`scripts/setupRoutes.mjs`）。env 里留着账号密码不再有副作用。
 *
 * 为什么保留开关而不是删掉：env 建号是「引导坏了」时的自救入口，且已配好的部署
 * 不会因为这次改动突然失去管理员。
 *
 * 幂等：账号已存在就跳过。失败只告警不阻断启动 —— 站点起不来比少一道门更糟。
 */
async function ensureAppUser() {
  const user = (process.env.WORKHUB_ADMIN_USER || '').trim()
  const pass = process.env.WORKHUB_ADMIN_PASSWORD || ''
  if (!user || !pass) {
    log('未配置 WORKHUB_ADMIN_USER / WORKHUB_ADMIN_PASSWORD，跳过应用管理员创建（走页面首启引导）')
    return
  }
  if (process.env.WORKHUB_ADMIN_BOOTSTRAP !== '1') {
    // 这条日志刻意写清后果：env 里留着账号密码本身无害，但用户可能以为「配了就会建」。
    log(`检测到 WORKHUB_ADMIN_USER（${user}），但未设 WORKHUB_ADMIN_BOOTSTRAP=1 —— 不自动建号，走页面首启引导`)
    log('  如需按 env 建号（例如引导不可用时自救），显式设置 WORKHUB_ADMIN_BOOTSTRAP=1')
    return
  }
  try {
    const token = await pbToken()
    const headers = { authorization: token, 'content-type': 'application/json' }
    // 只按 email 查：username 只是展示字段，老库/新库都可能还没有这个字段 ——
    // 把它写进 filter 会因 unknown field 直接 400，表现成「应用管理员创建失败」。
    // 占位邮箱统一小写，与 AuthGate.toIdentity / setupRoutes.parseSetupInput 同一规则。
    const email = user.includes('@') ? user : `${user.toLowerCase()}@workhub.local`
    const filter = encodeURIComponent(`email = "${email}"`)
    const res = await fetch(`http://${PB_HTTP}/api/collections/users/records?perPage=1&filter=${filter}`, { headers })
    const list = await res.json().catch(() => ({}))
    if (Array.isArray(list?.items) && list.items.length > 0) {
      log(`应用管理员已存在：${user}`)
      return
    }
    const created = await fetch(`http://${PB_HTTP}/api/workhub/initialize`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        // 登录时 identity 走 email：用户名由前端映射成同一个占位邮箱，这里不再写 username
        //（它不参与登录，且新库可能还没有该字段，写上去反而可能被 PB 拒）。
        identity: user,
        email,
        password: pass,
      }),
    })
    if (!created.ok) throw new Error(`HTTP ${created.status} ${await created.text()}`)
    log(`已创建应用管理员：${user}`)
  } catch (e) {
    log(`⚠️ 应用管理员创建失败：${e?.message ?? e}（页面登录仍会启用，可能无人能登录）`)
  }
}

async function waitFor(url, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let lastErr = ''
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return
      lastErr = `HTTP ${res.status}`
    } catch (e) {
      lastErr = e?.message ?? String(e)
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`${label} 在 ${timeoutMs}ms 内未就绪：${lastErr}`)
}

async function importCollectionsIfFresh() {
  if (!PB_IMPORT_COLLECTIONS) return
  if (!existsSync(PB_COLLECTIONS)) {
    log(`⚠️ 指定了 PB_IMPORT_COLLECTIONS=1，但找不到 ${PB_COLLECTIONS}，跳过`)
    return
  }
  if (!PB_SUPERUSER || !PB_SUPERUSER_PASSWORD) {
    log('⚠️ 导入 collections 需要超管凭据，未提供则跳过')
    return
  }
  const token = await pbToken()
  const headers = { authorization: token }

  const collections = JSON.parse(readFileSync(PB_COLLECTIONS, 'utf8'))
  if (!Array.isArray(collections)) throw new Error('collections.json 顶层应为数组')
  const wanted = collections.map((c) => String(c?.name ?? '')).filter(Boolean)

  const listRes = await fetch(`http://${PB_HTTP}/api/collections?perPage=200`, { headers })
  if (!listRes.ok) throw new Error(`列集合失败：HTTP ${listRes.status}`)
  const listed = await listRes.json()
  const existing = new Set((listed?.items ?? []).map((c) => String(c?.name ?? '')))
  const missing = wanted.filter((n) => !existing.has(n))

  // 空库判据 = **collections.json 里声明的集合一个都不存在**。
  //
  // ⚠️ 不能用「任何不以 `_` 开头的集合」当判据：PocketBase 首次启动会自动建一个
  //    `users` 集合（不以 `_` 开头），那会把**全新空库误判成「已有业务集合」**
  //    从而跳过导入 —— 表现为站点能打开、但一张业务表都没有。
  //    （2026-10-09 正式环境首次部署实测踩到，当时只导入了 PB 自建的 users。）
  if (missing.length === 0) {
    log(`collections.json 里的 ${wanted.length} 个集合均已存在，跳过导入（幂等）`)
    return
  }
  if (missing.length < wanted.length) {
    // 部分存在：**刻意不自动导入** —— import 会按文件定义覆盖已存在集合的字段，
    // 把 UI 上改过的东西重置回去。这种情况应人工确认后手动导入。
    log(`⚠️ 库内已有 ${wanted.length - missing.length} 个集合，缺少 ${missing.length} 个：${missing.join(', ')}`)
    log('⚠️ 为免覆盖 UI 上的改动，不自动导入；确认后请手动调用 PUT /api/collections/import')
    return
  }
  log(`检测到空库（${wanted.length} 个集合均不存在），开始导入…`)
  // deleteMissing:false —— 只增不删。**这个参数不能改**：改成 true 会把线上多出来的
  // 集合（如历史遗留、以及 `users`）一并删掉，属不可逆破坏。
  const res = await fetch(`http://${PB_HTTP}/api/collections/import`, {
    method: 'PUT',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ collections, deleteMissing: false }),
  })
  if (!res.ok) throw new Error(`导入 collections 失败：HTTP ${res.status} ${await res.text()}`)
  log(`✅ 已导入 ${collections.length} 个集合`)
}

// ── 反代 ────────────────────────────────────────────────────────────────────

function proxyHttp(req, res, target) {
  // 独立 Agent 的 raw key 只用于同容器内 Relay→PB 的逐请求校验。
  // 公网 /api 是 owner 网页入口；若把 key 透传，调用方可绕开 Relay 的一次性确认票。
  // 以“头是否出现”判断，保证 owner JWT + 空/坏 Agent 头也 fail closed。
  if (target === PB_TARGET && Object.hasOwn(req.headers, 'x-workhub-agent-key')) {
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify({ code: 'UNAUTHORIZED', error: 'Agent 凭据仅允许服务端执行器经内部通道使用' }))
    return
  }
  const up = httpRequest(
    { host: target.host, port: target.port, method: req.method, path: req.url, headers: forwardHeaders(req, target) },
    (upRes) => {
      res.writeHead(upRes.statusCode || 502, upRes.headers)
      upRes.pipe(res)
    }
  )
  up.on('error', (e) => {
    log(`⚠️ 转发失败 ${req.method} ${req.url} → ${target.host}:${target.port}：${e.message}`)
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(`502 Bad Gateway：上游 ${target.host}:${target.port} 不可达\n`)
  })
  req.pipe(up)
}

function proxyUpgrade(req, socket, head, target) {
  if (target === PB_TARGET && Object.hasOwn(req.headers, 'x-workhub-agent-key')) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    return
  }
  const up = httpRequest({
    host: target.host,
    port: target.port,
    method: req.method,
    path: req.url,
    headers: forwardHeaders(req, target),
  })
  up.on('upgrade', (upRes, upSocket, upHead) => {
    const lines = Object.entries(upRes.headers).flatMap(([k, v]) =>
      Array.isArray(v) ? v.map((x) => [k, x]) : [[k, v]]
    )
    socket.write('HTTP/1.1 101 Switching Protocols\r\n' + lines.map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n')
    if (upHead?.length) socket.unshift(upHead)
    upSocket.pipe(socket)
    socket.pipe(upSocket)
    const kill = () => {
      upSocket.destroy()
      socket.destroy()
    }
    upSocket.on('error', kill)
    upSocket.on('close', kill)
    socket.on('error', kill)
    socket.on('close', () => upSocket.destroy())
  })
  up.on('error', (e) => {
    log(`⚠️ WebSocket 转发失败 ${req.url} → ${target.host}:${target.port}：${e.message}`)
    socket.destroy()
  })
  if (head?.length) up.write(head)
  up.end()
}

// ── 收尾 ────────────────────────────────────────────────────────────────────
function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  log('正在停止子进程…')
  for (const c of children) {
    try {
      c.kill('SIGTERM')
    } catch {
      /* 已退出 */
    }
  }
  setTimeout(() => {
    for (const c of children) {
      try {
        c.kill('SIGKILL')
      } catch {
        /* 已退出 */
      }
    }
    process.exit(code)
  }, 5000).unref()
}

// ── 主流程 ──────────────────────────────────────────────────────────────────
async function main() {
  if (!existsSync(PB_BIN)) throw new Error(`找不到 PocketBase 二进制：${PB_BIN}`)
  if (!existsSync(join(APP_DIR, 'dist', 'index.html'))) throw new Error('找不到前端产物 /app/dist/index.html')

  // ⚠️ 顺序（每一环都有先后依赖，改动前先读清）：
  //   ① 一次性自动清库 —— 令牌不匹配才动数据；匹配则一个字节都不碰
  //   ② 手动开关清库  —— 双变量确认，给「已初始化过但想再来一次」用
  //   ③ mkdir          —— 必须在清库**之后**：先建后删等于白删
  //   ④ 恢复环境拦截   —— 必须在清库**之后**：它要拦的标记正是清库要删的
  //   ⑤ 超管凭据兜底   —— 必须在 upsert 与起 serve **之前**
  resetIfFreshStart()
  resetDataIfRequested()

  mkdirSync(PB_DATA_DIR, { recursive: true })
  mkdirSync(PB_MIGRATIONS_DIR, { recursive: true })

  assertRestoreReviewed()

  // 超管凭据是页面首启引导的**硬依赖**：`/setup/status` 与 `/setup/user` 都要用它
  // （users.createRule 是 Locked，页面建不出账号）。这里兜底保证它一定存在 ——
  // 缺了会 503 + 库里没有账号，无人能登录，而用户不该为此去改服务器配置。
  resolveSuperuser()

  bootstrapSuperuser()

  log(`启动 PocketBase：${PB_HTTP}（数据 ${PB_DATA_DIR}）`)
  startChild('pocketbase', PB_BIN, [
    'serve',
    `--http=${PB_HTTP}`,
    `--dir=${PB_DATA_DIR}`,
    `--hooksDir=${PB_HOOKS_DIR}`,
    `--migrationsDir=${PB_MIGRATIONS_DIR}`,
  ], process.env)

  log(`启动站点 + relay：${WEB_HOST}:${WEB_PORT}`)
  startChild('serve', process.execPath, [join(APP_DIR, 'scripts', 'serve.mjs')], {
    ...process.env,
    HOST: WEB_HOST,
    PORT: String(WEB_PORT),
  })

  await waitFor(`http://${PB_HTTP}/api/health`, 60_000, 'PocketBase')
  log('PocketBase 已就绪')

  // ⚠️ 顺序不能改：集合导入必须在任何建号之前。
  // `/api/workhub/initialize`（建号 + 落默认工作空间）要读写 `users` / `command_state` /
  // `workspaces`；这些表由 PB 迁移链创建，而 `importCollectionsIfFresh` 负责把
  // collections.json 里的规则补齐。空库首启时若先建号，会撞上「表还没建好」。
  await importCollectionsIfFresh()

  await ensureAppUser()
  await waitFor(`http://${WEB_HOST}:${WEB_PORT}/`, 30_000, '站点')
  log('站点已就绪')

  const server = createServer((req, res) => {
    if(applyClientCors(req,res))return
    proxyHttp(req, res, routeToPb(req.url) ? PB_TARGET : WEB_TARGET)
  })
  server.on('upgrade', (req, socket, head) => {
    proxyUpgrade(req, socket, head, routeToPb(req.url) ? PB_TARGET : WEB_TARGET)
  })
  server.listen(PUBLIC_PORT, process.env.PUBLIC_HOST || '0.0.0.0', () => {
    log(`对外监听 ${process.env.PUBLIC_HOST || '0.0.0.0'}:${PUBLIC_PORT}`)
    log(`  /api 、/_/            → ${PB_TARGET.host}:${PB_TARGET.port}（PocketBase，管理台在 /_/）`)
    log(`  其余（含 /relay、WS） → ${WEB_TARGET.host}:${WEB_TARGET.port}（静态站 + relay）`)
  })

  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => {
      server.close()
      shutdown(0)
    })
  }
}

main().catch((e) => {
  log(`❌ 启动失败：${e?.stack ?? e}`)
  shutdown(1)
})
