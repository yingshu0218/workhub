/**
 * 容器入口的关键行为契约（2026-11-18）。
 *
 * ## 为什么需要这些测试
 *
 * `deploy/docker/entrypoint.mjs` 是自执行脚本（import 即跑 main），此前**零测试覆盖**。
 * 本轮改了三件会直接决定「用户能否进门」的事：
 *
 * 1. `ensureAppUser` 改成 `WORKHUB_ADMIN_BOOTSTRAP=1` 才建号 —— 配了账号密码不再抢跑，
 *    页面首启引导得以出现；
 * 2. 集合导入必须先于建号 —— `initialize` 要写 `workspaces`，表没建好会失败；
 * 3. `WORKHUB_RESET` 受控清库 —— 删错范围或漏删标记文件都会让「重走引导」失效。
 *
 * 前两条是**静态契约**（读源码断言顺序与判据），第三条是**真实行为**（子进程跑，
 * 用临时目录验证删了什么、没删什么）。静态断言看起来弱，但它们锁的是「顺序」这个
 * 一旦写反就只在真机首启时才炸、且日志里看不出来的坑。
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

/**
 * 在临时目录里跑一次 entrypoint，只观察「清库」阶段。
 *
 * entrypoint 会在 main() 里先校验 PB 二进制与前端产物，所以这里造两个假文件让它过检；
 * 之后 `bootstrapSuperuser` 会因缺凭据跳过、PB 子进程会因假二进制立刻失败 ——
 * 但清库发生在**这些之前**，因此日志与删除结果都已经是确定的。
 */
function runReset(env) {
  const root = mkdtempSync(join(tmpdir(), 'wh-reset-'))
  const appDir = join(root, 'app')
  const dataRoot = join(root, 'data')
  const pbData = join(dataRoot, 'pb_data')
  mkdirSync(join(appDir, 'dist'), { recursive: true })
  writeFileSync(join(appDir, 'dist', 'index.html'), '<!doctype html>')
  writeFileSync(join(appDir, 'pocketbase'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })

  // 造出「已初始化过」的现场：库目录里有数据，且标记文件存在
  mkdirSync(pbData, { recursive: true })
  writeFileSync(join(pbData, 'data.db'), 'fake-sqlite')
  const marker = join(dataRoot, '.admin-initialized')
  writeFileSync(marker, '2026-01-01T00:00:00.000Z\n')
  // 迁移目录（代码，不该被清库删掉）
  const migrations = join(appDir, 'pb_migrations')
  mkdirSync(migrations, { recursive: true })
  writeFileSync(join(migrations, '1794355200_reliability.js'), '// keep me')

  const r = spawnSync(process.execPath, [entrypointPath], {
    env: {
      ...process.env,
      APP_DIR: appDir,
      PB_DATA_DIR: pbData,
      PB_MIGRATIONS_DIR: migrations,
      PUBLIC_PORT: '0',
      // 刻意不给超管凭据：避免它去连真实 PB
      PB_SUPERUSER: '',
      PB_SUPERUSER_PASSWORD: '',
      ...env,
    },
    encoding: 'utf8',
    timeout: 20_000,
  })

  return {
    log: `${r.stdout ?? ''}${r.stderr ?? ''}`,
    pbData,
    marker,
    migrations,
    dataDb: join(pbData, 'data.db'),
    migrationFile: join(migrations, '1794355200_reliability.js'),
  }
}

describe('WORKHUB_RESET 受控清库', () => {
  it('两个变量都确认时：删掉 PB 库目录与标记文件，迁移目录保留', () => {
    const r = runReset({ WORKHUB_RESET: '1', WORKHUB_RESET_CONFIRM: 'DELETE-ALL-DATA' })
    expect(r.log).toContain('清库完成')
    // 库目录被删（随后 main 会重建空目录，但旧数据文件必须不在了）
    expect(existsSync(r.dataDb)).toBe(false)
    // 标记文件必须删 —— 留着会让页面以为「已改过初始密码」
    expect(existsSync(r.marker)).toBe(false)
    // 迁移是代码，绝不能删
    expect(existsSync(r.migrationFile)).toBe(true)
  })

  it('只给 WORKHUB_RESET=1（缺确认串）：一个字节都不删，并说明原因', () => {
    const r = runReset({ WORKHUB_RESET: '1' })
    expect(existsSync(r.dataDb)).toBe(true)
    expect(existsSync(r.marker)).toBe(true)
    expect(r.log).toContain('WORKHUB_RESET_CONFIRM 不匹配')
    expect(r.log).toContain('未删除任何数据')
  })

  it('确认串写错（大小写/拼写不同）：同样不删', () => {
    const r = runReset({ WORKHUB_RESET: '1', WORKHUB_RESET_CONFIRM: 'delete-all-data' })
    expect(existsSync(r.dataDb)).toBe(true)
    expect(existsSync(r.marker)).toBe(true)
  })

  it('完全不给开关：默认不清库（防止 compose 残留误触）', () => {
    const r = runReset({})
    expect(existsSync(r.dataDb)).toBe(true)
    expect(existsSync(r.marker)).toBe(true)
    expect(r.log).not.toContain('清库完成')
  })

  it('清库后必须提醒去掉开关，否则每次重启都会清库', () => {
    const r = runReset({ WORKHUB_RESET: '1', WORKHUB_RESET_CONFIRM: 'DELETE-ALL-DATA' })
    expect(r.log).toContain('否则每次重启都会清库')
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
    // ⚠️ 必须匹配**调用处**（行首缩进 + 独立语句），不能裸 indexOf('resetDataIfRequested()') ——
    // 那会先撞上 `function resetDataIfRequested()` 的定义行，断言恒真、变成假绿（本轮实测踩到）。
    const callSite = source.search(/^\s+resetDataIfRequested\(\)\s*$/m)
    const mkdir = source.indexOf('mkdirSync(PB_DATA_DIR')
    expect(callSite).toBeGreaterThan(-1)
    expect(mkdir).toBeGreaterThan(-1)
    expect(callSite).toBeLessThan(mkdir)
  })

  it('缺超管凭据时必须大声告警：引导依赖它，缺了无人能登录', () => {
    expect(source).toContain('页面首启引导将不可用')
    expect(source).toContain('无人能登录')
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
