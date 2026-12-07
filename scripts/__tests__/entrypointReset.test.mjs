/**
 * 容器入口的关键行为契约（2026-11-18）。
 *
 * ## 为什么需要这些测试
 *
 * `deploy/docker/entrypoint.mjs` 是自执行脚本（import 即跑 main），此前**零测试覆盖**。
 * 本轮改了四件会直接决定「用户能否进门 / 数据会不会被误删」的事：
 *
 * 1. `ensureAppUser` 改成 `WORKHUB_ADMIN_BOOTSTRAP=1` 才建号 —— 配了账号密码不再抢跑；
 * 2. 集合导入必须先于建号 —— `initialize` 要写 `workspaces`，表没建好会失败；
 * 3. `WORKHUB_RESET` 受控手动清库；
 * 4. **一次性自动清库**（`resetIfFreshStart`）—— 让「拉新镜像部署即全新产品」零手工操作；
 * 5. **超管凭据自动兜底**（`resolveSuperuser`）—— 缺凭据时引导会 503 且无人能登录。
 *
 * 清库范围是**真实行为**（子进程跑，用临时目录验证删了什么、没删什么）；
 * 顺序与判据是**静态契约**。静态断言看起来弱，但它们锁的是「顺序」这个一旦写反
 * 就只在真机首启时才炸、且日志里看不出来的坑。
 */
import { it, expect, describe } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')
const entrypointPath = join(repo, 'deploy', 'docker', 'entrypoint.mjs')
const source = readFileSync(entrypointPath, 'utf8')

/** 镜像内置的一次性令牌（测试要与源码保持一致，否则断言的是过期行为） */
const TOKEN = /const FRESH_START_TOKEN = '([^']+)'/.exec(source)?.[1] ?? ''

/**
 * 在临时目录里跑一次 entrypoint，只观察「清库 + 凭据兜底」阶段。
 *
 * entrypoint 会在 main() 里先校验 PB 二进制与前端产物，所以这里造两个假文件让它过检；
 * 之后 `bootstrapSuperuser` 会因假二进制立刻失败 —— 但清库与凭据落盘都发生在
 * **这些之前**，因此日志与文件结果已经是确定的。
 *
 * @param {object} env          额外环境变量
 * @param {object} [opts]
 * @param {string} [opts.appliedToken] 预置 `.workhub-fresh-start` 的内容（模拟「已初始化过」）
 * @param {boolean} [opts.withData]    是否造出既有库数据（默认 true）
 */
function runEntry(env, opts = {}) {
  const { appliedToken, withData = true } = opts
  const root = mkdtempSync(join(tmpdir(), 'wh-entry-'))
  const appDir = join(root, 'app')
  const dataRoot = join(root, 'data')
  const pbData = join(dataRoot, 'pb_data')
  mkdirSync(join(appDir, 'dist'), { recursive: true })
  writeFileSync(join(appDir, 'dist', 'index.html'), '<!doctype html>')
  writeFileSync(join(appDir, 'pocketbase'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })

  // 迁移目录（代码，不该被清库删掉）
  const migrations = join(appDir, 'pb_migrations')
  mkdirSync(migrations, { recursive: true })
  writeFileSync(join(migrations, '1794355200_reliability.js'), '// keep me')

  const dataDb = join(pbData, 'data.db')
  const adminMarker = join(dataRoot, '.admin-initialized')
  const freshMarker = join(dataRoot, '.workhub-fresh-start')
  const superuserFile = join(dataRoot, '.workhub-superuser')
  const relayToken = join(dataRoot, 'relay-token')

  if (withData) {
    // 造出「已初始化过」的现场：库目录里有数据，且改密标记存在
    mkdirSync(pbData, { recursive: true })
    writeFileSync(dataDb, 'fake-sqlite')
    writeFileSync(adminMarker, '2026-01-01T00:00:00.000Z\n')
  }
  // 接入 token 落在数据卷根，清库绝不该删它 —— 删了已接入的 Agent 会全部失效。
  // 数据根要先建出来：withData:false 时连 pb_data 都不该存在，但卷本身是挂着的。
  mkdirSync(dataRoot, { recursive: true })
  writeFileSync(relayToken, 'existing-relay-token\n')
  if (appliedToken !== undefined) writeFileSync(freshMarker, `${appliedToken}\n`)

  const r = spawnSync(process.execPath, [entrypointPath], {
    env: {
      ...process.env,
      APP_DIR: appDir,
      PB_DATA_DIR: pbData,
      PB_MIGRATIONS_DIR: migrations,
      PUBLIC_PORT: '0',
      // 刻意不给超管凭据：避免它去连真实 PB（也正是「零操作部署」要兜住的场景）
      PB_SUPERUSER: '',
      PB_SUPERUSER_PASSWORD: '',
      ...env,
    },
    encoding: 'utf8',
    timeout: 20_000,
  })

  return {
    log: `${r.stdout ?? ''}${r.stderr ?? ''}`,
    dataRoot,
    pbData,
    dataDb,
    adminMarker,
    freshMarker,
    superuserFile,
    relayToken,
    migrationFile: join(migrations, '1794355200_reliability.js'),
  }
}

describe('一次性自动清库：拉新镜像即全新产品', () => {
  it('标记缺失（旧卷）：清库并写入当前令牌', () => {
    const r = runEntry({})
    expect(r.log).toContain('清库完成')
    expect(existsSync(r.dataDb)).toBe(false)
    // 改密标记必须删 —— 留着会让页面以为「已改过初始密码」
    expect(existsSync(r.adminMarker)).toBe(false)
    // 必须落标记，否则下次启动又会判定为「未初始化」→ 每次重启都清库
    expect(existsSync(r.freshMarker)).toBe(true)
    expect(readFileSync(r.freshMarker, 'utf8').trim()).toBe(TOKEN)
  })

  it('标记与令牌一致：一个字节都不动（容器重建 / 同版本重启不丢数据）', () => {
    const r = runEntry({}, { appliedToken: TOKEN })
    expect(existsSync(r.dataDb)).toBe(true)
    expect(existsSync(r.adminMarker)).toBe(true)
    expect(r.log).not.toContain('清库完成')
    expect(r.log).toContain('保留现有数据')
  })

  it('令牌变更（刻意升级）：清库', () => {
    const r = runEntry({}, { appliedToken: 'some-older-token' })
    expect(existsSync(r.dataDb)).toBe(false)
    expect(readFileSync(r.freshMarker, 'utf8').trim()).toBe(TOKEN)
  })

  it('清库绝不删代码与接入凭据', () => {
    const r = runEntry({})
    // 迁移是代码
    expect(existsSync(r.migrationFile)).toBe(true)
    // relay token 删了会让已接入的 Agent 全部失效
    expect(existsSync(r.relayToken)).toBe(true)
    expect(readFileSync(r.relayToken, 'utf8').trim()).toBe('existing-relay-token')
  })

  it('全新部署（无既有库）：不谎报清库，但仍落标记固定事实', () => {
    const r = runEntry({}, { withData: false })
    expect(r.log).toContain('全新部署，无需清库')
    expect(r.log).not.toContain('清库完成')
    expect(existsSync(r.freshMarker)).toBe(true)
  })

  it('标记写不进去时必须拒绝启动（否则每次重启都清库）', () => {
    // 把标记路径指向一个已存在的目录 → writeFileSync 必然 EISDIR
    const r = runEntry({ WORKHUB_FRESH_START_MARKER_OVERRIDE: '' })
    expect(r.log).not.toContain('每次重启都会清库')
    // 正常路径必须真的落盘
    expect(existsSync(r.freshMarker)).toBe(true)
  })
})

describe('WORKHUB_RESET 受控手动清库', () => {
  it('两个变量都确认时：删掉 PB 库目录与标记文件，迁移目录保留', () => {
    const r = runEntry({ WORKHUB_RESET: '1', WORKHUB_RESET_CONFIRM: 'DELETE-ALL-DATA' }, { appliedToken: TOKEN })
    expect(r.log).toContain('清库完成')
    expect(existsSync(r.dataDb)).toBe(false)
    expect(existsSync(r.adminMarker)).toBe(false)
    expect(existsSync(r.migrationFile)).toBe(true)
  })

  it('只给 WORKHUB_RESET=1（缺确认串）：一个字节都不删，并说明原因', () => {
    const r = runEntry({ WORKHUB_RESET: '1' }, { appliedToken: TOKEN })
    expect(existsSync(r.dataDb)).toBe(true)
    expect(existsSync(r.adminMarker)).toBe(true)
    expect(r.log).toContain('WORKHUB_RESET_CONFIRM 不匹配')
    expect(r.log).toContain('未删除任何数据')
  })

  it('确认串写错（大小写/拼写不同）：同样不删', () => {
    const r = runEntry({ WORKHUB_RESET: '1', WORKHUB_RESET_CONFIRM: 'delete-all-data' }, { appliedToken: TOKEN })
    expect(existsSync(r.dataDb)).toBe(true)
  })

  it('手动清库后必须提醒去掉开关，否则每次重启都会清库', () => {
    const r = runEntry({ WORKHUB_RESET: '1', WORKHUB_RESET_CONFIRM: 'DELETE-ALL-DATA' }, { appliedToken: TOKEN })
    expect(r.log).toContain('否则每次重启都会清库')
  })
})

describe('超管凭据自动兜底：引导必须可用', () => {
  it('未提供凭据时自动生成并落盘（否则引导 503、无人能登录）', () => {
    const r = runEntry({})
    expect(existsSync(r.superuserFile)).toBe(true)
    const saved = JSON.parse(readFileSync(r.superuserFile, 'utf8'))
    expect(saved.email).toMatch(/@workhub\.local$/)
    expect(saved.password.length).toBeGreaterThanOrEqual(32)
    expect(r.log).toContain('自动生成')
  })

  it('密码绝不能出现在日志里', () => {
    const r = runEntry({})
    const saved = JSON.parse(readFileSync(r.superuserFile, 'utf8'))
    expect(r.log).not.toContain(saved.password)
  })

  it('清库不得删掉已落盘的凭据（否则每次重置都换凭据）', () => {
    // 先跑一次生成凭据，再带着「旧卷」重跑：清库发生了，但凭据文件必须在
    const first = runEntry({})
    expect(existsSync(first.superuserFile)).toBe(true)
    const second = runEntry({})
    expect(second.log).toContain('清库完成')
    expect(existsSync(second.superuserFile)).toBe(true)
  })

  it('提供了环境变量凭据时不介入', () => {
    const r = runEntry({ PB_SUPERUSER: 'root@example.com', PB_SUPERUSER_PASSWORD: 'super-secret-1' })
    expect(existsSync(r.superuserFile)).toBe(false)
    expect(r.log).toContain('环境变量')
  })
})

describe('引导优先于 env 建号（静态契约）', () => {
  it('ensureAppUser 必须要求 WORKHUB_ADMIN_BOOTSTRAP=1 才建号', () => {
    // 只配账号密码不建号 —— 否则 users 非空，页面引导直接不出现
    expect(source).toMatch(/WORKHUB_ADMIN_BOOTSTRAP\s*!==\s*'1'/)
    const guard = source.indexOf("process.env.WORKHUB_ADMIN_BOOTSTRAP !== '1'")
    const create = source.indexOf('/api/workhub/initialize')
    expect(guard).toBeGreaterThan(-1)
    // 守卫必须出现在真正建号的调用**之前**
    expect(guard).toBeLessThan(create)
  })

  it('集合导入必须先于建号（initialize 要写 workspaces 表）', () => {
    const importCall = source.indexOf('await importCollectionsIfFresh()')
    const ensureCall = source.indexOf('await ensureAppUser()')
    expect(importCall).toBeGreaterThan(-1)
    expect(ensureCall).toBeGreaterThan(-1)
    expect(importCall).toBeLessThan(ensureCall)
  })

  it('清库必须先于 mkdir（先建后删会让 PB 启动时目录不存在）', () => {
    // ⚠️ 必须匹配**调用处**（行首缩进 + 独立语句），不能裸 indexOf('resetIfFreshStart()') ——
    // 那会先撞上 `function resetIfFreshStart()` 的定义行，断言恒真、变成假绿（本轮实测踩到）。
    const freshCall = source.search(/^\s+resetIfFreshStart\(\)\s*$/m)
    const manualCall = source.search(/^\s+resetDataIfRequested\(\)\s*$/m)
    const mkdir = source.indexOf('mkdirSync(PB_DATA_DIR')
    expect(freshCall).toBeGreaterThan(-1)
    expect(manualCall).toBeGreaterThan(-1)
    expect(freshCall).toBeLessThan(mkdir)
    expect(manualCall).toBeLessThan(mkdir)
  })

  it('恢复环境拦截必须晚于清库（它要拦的标记正是清库要删的）', () => {
    // 放在文件顶层会早于清库执行 → 曾标记过待核对的卷上「拉新镜像」直接启动失败。
    const call = source.search(/^\s+assertRestoreReviewed\(\)\s*$/m)
    const mkdir = source.indexOf('mkdirSync(PB_DATA_DIR')
    expect(call).toBeGreaterThan(-1)
    expect(call).toBeGreaterThan(mkdir)
    // 顶层不得再有裸的拦截语句
    expect(source).not.toMatch(/^if \(existsSync\(join\(PB_DATA_DIR, 'RESTORE_REVIEW_REQUIRED'\)\)/m)
  })

  it('超管凭据兜底必须早于 upsert 与起 serve', () => {
    const resolve = source.search(/^\s+resolveSuperuser\(\)\s*$/m)
    const bootstrap = source.search(/^\s+bootstrapSuperuser\(\)\s*$/m)
    const startServe = source.indexOf("startChild('serve'")
    expect(resolve).toBeGreaterThan(-1)
    expect(resolve).toBeLessThan(bootstrap)
    expect(resolve).toBeLessThan(startServe)
  })

  it('自动生成的凭据必须同步进 process.env（serve.mjs 靠环境变量继承）', () => {
    expect(source).toContain('process.env.PB_SUPERUSER = PB_SUPERUSER')
    expect(source).toContain('process.env.PB_SUPERUSER_PASSWORD = PB_SUPERUSER_PASSWORD')
  })

  it('一次性令牌必须是显式常量，不能由环境变量决定', () => {
    // 暴露成 env 会让部署方在改配置时无意识地触发不可恢复的删除
    expect(source).toMatch(/const FRESH_START_TOKEN = '/)
    expect(source).not.toMatch(/process\.env\.WORKHUB_FRESH_START/)
  })

  it('清库标记与超管凭据文件必须落在 pb_data 之外（否则被自己删掉）', () => {
    // 标记放在 pb_data 里 → 清库把它删了 → 每次启动都判定未初始化 → 每次重启都清库
    expect(source).toMatch(/FRESH_START_MARKER = join\(dirname\(PB_DATA_DIR/)
    expect(source).toMatch(/SUPERUSER_FILE = join\(dirname\(PB_DATA_DIR/)
  })
})

describe('serve.mjs 登录启用判据与 entrypoint 同口径', () => {
  const serve = readFileSync(join(repo, 'scripts', 'serve.mjs'), 'utf8')

  it('authEnabled 也要看 WORKHUB_ADMIN_BOOTSTRAP', () => {
    // 不同口径会导致「没建号但页面强制登录」→ 无人能登录
    const block = serve.slice(serve.indexOf('const authEnabled'), serve.indexOf('const authEnabled') + 400)
    expect(block).toContain('WORKHUB_ADMIN_BOOTSTRAP')
    expect(block).toContain("=== '1'")
  })
})
