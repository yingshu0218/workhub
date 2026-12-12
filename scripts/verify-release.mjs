/** 对实际构建产物跑回归。只向本次创建的隔离目录写入合成数据，绝不借用宿主的配置或实例。 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
if (!process.env.PB_BIN) throw new Error('PB_BIN 必须显式指向隔离验证用的 PocketBase 0.40.2')
const bin = resolve(process.env.PB_BIN)
const version = spawnSync(bin, ['--version'], { encoding: 'utf8' })
if (version.status !== 0 || !/\b0\.40\.2\b/.test(version.stdout)) throw new Error('需要 PocketBase 0.40.2')

const work = mkdtempSync(resolve(tmpdir(), 'workhub-release-'))
const app = join(work, 'app')
const env = {
  PATH: process.env.PATH,
  HOME: work,
  TMPDIR: work,
  PB_BIN: bin,
  WORKHUB_ROOT: app,
  WORKHUB_TEST_TMP: work,
  PERSONAL_SCALE: process.env.PERSONAL_SCALE === '1' ? '1' : '0',
  ...(process.env.SCALE_SAMPLES ? { SCALE_SAMPLES: process.env.SCALE_SAMPLES } : {}),
}

// 部分 macOS 自带的 SQLite 可以导入，却打不开已完成检查点且没有附属文件的只读 WAL 库。
// 仅用空白样本探测。真实备份仍走原始的只读校验，失败绝不降级或跳过。
function preparePython() {
  const probe = `import pathlib, sqlite3, sys, tempfile
with tempfile.TemporaryDirectory() as d:
    db = sqlite3.connect(d + '/empty.db')
    assert db.execute('pragma journal_mode=wal').fetchone()[0] == 'wal'
    db.execute('create table sample(id integer)')
    db.execute('pragma wal_checkpoint(truncate)')
    db.close()
    path = pathlib.Path(d, 'empty.db').rename(pathlib.Path(d, 'cold.db'))
    check = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)
    assert check.execute('pragma integrity_check').fetchone()[0] == 'ok'
    check.close()
print(sys.executable)`
  const names = process.env.PYTHON ? [process.env.PYTHON] : ['python3', 'python3.14', 'python3.13', 'python3.12', 'python3.11']
  for (const name of names) {
    const result = spawnSync(name, ['-c', probe], { env, encoding: 'utf8' })
    if (result.status !== 0) continue
    if (name === 'python3') return
    console.log(`[release] 冷备份使用 ${process.env.PYTHON ? '指定的 Python' : name}`)
    const dir = join(work, 'bin')
    mkdirSync(dir)
    symlinkSync(result.stdout.trim(), join(dir, 'python3'))
    env.PATH = dir + delimiter + env.PATH
    return
  }
  throw new Error('冷备份验证需要支持只读 SQLite WAL 的 Python 3，可用 PYTHON 指定可执行文件路径')
}

function run(...args) {
  const child = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
  if (child.error) throw child.error
  if (child.status !== 0) throw new Error(`${args[0]} 验证失败（${child.signal || child.status}）`)
}

try {
  preparePython()
  // 与容器内相同的 APP_DIR/pocketbase，避免要求开发者把二进制装在仓库中。
  mkdirSync(join(app, 'dist-server'), { recursive: true })
  for (const dir of ['scripts', 'deploy', 'relay', 'pb_setup', 'dist'])
    symlinkSync(join(root, dir), join(app, dir), 'dir')
  symlinkSync(bin, join(app, 'pocketbase'))
  const executor = join('dist-server', 'server-executor.mjs')
  symlinkSync(join(root, executor), join(app, executor))
  run('scripts/build-integration-harness.mjs', join(app, 'dist-server'))
  // 用户终端和轻量 CI 镜像可能没有 python3，发布验证必须真正执行冷备份用例。
  run('node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=1', 'scripts/__tests__/entrypointReset.test.mjs')
  for (const name of ['reliability', 'migration', 'personal', 'client-sync', 'multiclient', 'feature-retirement', 'gap12']) {
    console.log(`[release] ${name}`)
    run(`scripts/integration/${name}.mjs`)
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
