/** 容器入口独立执行。用一次性目录实测恢复、重置和首启，禁止触碰任何实际挂载卷。 */
import { it, expect, describe, onTestFinished } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')
const entrypointPath = join(repo, 'deploy', 'docker', 'entrypoint.mjs')
const source = readFileSync(entrypointPath, 'utf8')

/** 兼容标记从入口提取，避免测试手填历史值。 */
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
 * @param {Function} [opts.prepare]    启动前模拟恢复卷或标记异常
 */
function runEntry(env, opts = {}) {
  const { appliedToken, withData = true } = opts
  const root = mkdtempSync(join(tmpdir(), 'wh-entry-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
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
  // 数据根要先建出来：withData:false 时连 pb_data 都不该存在，但卷本身是挂着的。
  mkdirSync(dataRoot, { recursive: true })
  writeFileSync(relayToken, 'existing-relay-token\n')
  if (appliedToken !== undefined) writeFileSync(freshMarker, `${appliedToken}\n`)

  const paths = { root, dataRoot, pbData, dataDb, adminMarker, freshMarker, superuserFile, relayToken,
    migrationFile: join(migrations, '1794355200_reliability.js'),
    review: join(pbData, 'RESTORE_REVIEW_REQUIRED'),
  }
  opts.prepare?.(paths)
  function start(extra) {
    const r = spawnSync(process.execPath, [entrypointPath], {
      // 隔离使用者 shell 的重置开关、凭据和恢复确认。
      env: {
        PATH: process.env.PATH,
        APP_DIR: appDir,
        PB_DATA_DIR: pbData,
        PB_MIGRATIONS_DIR: migrations,
        PUBLIC_PORT: '0',
        ...extra,
      },
      encoding: 'utf8',
      timeout: 20_000,
    })
    if (r.error) throw r.error
    return { status: r.status, log: `${r.stdout ?? ''}${r.stderr ?? ''}` }
  }
  return { ...paths, ...start(env), start }
}

const confirmedReset = { WORKHUB_RESET: '1', WORKHUB_RESET_CONFIRM: 'DELETE-ALL-DATA' }
const restored = { WORKHUB_RESTORE_REVIEWED: '1' }

describe('数据卷保护', () => {
  it.each([undefined, 'obsolete', TOKEN])('兼容标记为 %s 时保护既有库和改密标记', (appliedToken) => {
    const r = runEntry({}, { appliedToken })
    expect(readFileSync(r.dataDb, 'utf8')).toBe('fake-sqlite')
    expect(existsSync(r.adminMarker)).toBe(true)
    expect(r.log).not.toContain('清库完成')
    expect(r.log).toContain('初始化超管')
    expect(readFileSync(r.freshMarker, 'utf8').trim()).toBe(TOKEN)
  })

  it('全新数据卷照常初始化', () => {
    const r = runEntry({}, { withData: false })
    expect(existsSync(r.pbData)).toBe(true)
    expect(r.log).toContain('初始化超管')
    expect(r.log).not.toContain('清库完成')
    expect(readFileSync(r.freshMarker, 'utf8').trim()).toBe(TOKEN)
  })

  it('兼容标记无法读取时拒绝启动，双变量也无法触发删除', () => {
    const r = runEntry(confirmedReset, { prepare: ({ freshMarker }) => mkdirSync(freshMarker) })
    expect(r.status).toBe(1)
    expect(r.log).toContain('数据卷初始化标记异常')
    expect(readFileSync(r.dataDb, 'utf8')).toBe('fake-sqlite')
    expect(existsSync(r.adminMarker)).toBe(true)
    expect(existsSync(r.superuserFile)).toBe(false)
  })

  it.each([undefined, 'obsolete', TOKEN])('恢复检查先于任何卷写入，兼容标记 %s', (appliedToken) => {
    const r = runEntry(confirmedReset, {
      appliedToken,
      prepare: ({ review }) => writeFileSync(review, 'pending'),
    })
    expect(r.status).toBe(1)
    expect(r.log).toContain('恢复环境待核对')
    expect(existsSync(r.superuserFile)).toBe(false)
    expect(existsSync(r.freshMarker) ? readFileSync(r.freshMarker, 'utf8').trim() : undefined).toBe(appliedToken)
    expect(r.start({ ...restored, ...confirmedReset }).log).toContain('恢复卷禁止同时执行清库')
    expect(readFileSync(r.review, 'utf8')).toBe('pending')
    expect(readFileSync(r.dataDb, 'utf8')).toBe('fake-sqlite')
    expect(existsSync(r.adminMarker)).toBe(true)
  })

  it('无法解析的恢复标记仍然拦截', () => {
    const r = runEntry({}, { prepare: ({ review }) => symlinkSync('missing', review) })
    expect(r.status).toBe(1)
    expect(r.log).toContain('恢复环境待核对')
    expect(readFileSync(r.dataDb, 'utf8')).toBe('fake-sqlite')
  })

  // 精简 Node 镜像可能不带 Python，上面的卷保护用例在所有环境都运行。
  it.skipIf(spawnSync('python3', ['--version']).error?.code === 'ENOENT')(
    '真实备份恢复到无标记的新卷，核对前后都保留 SQLite、附件和恢复标记',
    () => {
      const snapshot = join(repo, 'pb_setup', 'snapshot.py')
      const python = (...args) => execFileSync('python3', args, { encoding: 'utf8' })
      let dbBefore
      const r = runEntry({}, {
        withData: false,
        prepare: ({ root, pbData, dataDb }) => {
          const original = join(root, 'original')
          mkdirSync(join(original, 'storage'), { recursive: true })
          writeFileSync(join(original, 'storage', 'sample.txt'), 'fixture')
          python('-c', `import sqlite3,sys
with sqlite3.connect(sys.argv[1]) as db:
    db.executescript("create table command_state(generation text);insert into command_state values ('previous');create table sample(id integer);insert into sample values(7);")`,
            join(original, 'data.db'))
          const { backup } = JSON.parse(python(snapshot, 'backup', '--source', original, '--target', join(root, 'backups')))
          const report = JSON.parse(python(snapshot, 'restore', '--source', backup, '--target', pbData, '--isolated'))
          expect(report.reviewRequired).toBe(true)
          dbBefore = readFileSync(dataDb)
        },
      })
      expect(r.status).toBe(1)
      expect(r.log).toContain('恢复环境待核对')
      expect(existsSync(r.freshMarker)).toBe(false)
      expect(r.start(restored).log).toContain('初始化超管')
      expect(readFileSync(r.dataDb).equals(dbBefore)).toBe(true)
      expect(readFileSync(join(r.pbData, 'storage', 'sample.txt'), 'utf8')).toBe('fixture')
      expect(existsSync(r.review)).toBe(true)
      expect(r.start({}).log).toContain('恢复环境待核对')
    },
  )
})

describe('WORKHUB_RESET 受控手动清库', () => {
  it('两个变量都确认时：删掉 PB 库目录与标记文件，迁移目录保留', () => {
    const r = runEntry(confirmedReset, { appliedToken: TOKEN })
    expect(r.log).toContain('清库完成')
    expect(existsSync(r.dataDb)).toBe(false)
    expect(existsSync(r.adminMarker)).toBe(false)
    expect(existsSync(r.migrationFile)).toBe(true)
    expect(readFileSync(r.relayToken, 'utf8').trim()).toBe('existing-relay-token')
    expect(existsSync(r.pbData)).toBe(true)
    expect(readFileSync(r.freshMarker, 'utf8').trim()).toBe(TOKEN)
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
    const r = runEntry(confirmedReset, { appliedToken: TOKEN })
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
    const r = runEntry({})
    const saved = readFileSync(r.superuserFile, 'utf8')
    expect(r.start(confirmedReset).log).toContain('清库完成')
    expect(readFileSync(r.superuserFile, 'utf8') === saved).toBe(true)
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
