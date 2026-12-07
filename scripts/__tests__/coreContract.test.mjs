/**
 * PB 钩子产物契约锁（2026-11-18）
 *
 * ## 为什么需要它
 *
 * `pb_setup/pb_hooks/command-core.js` / `personal-core.js` 是 `build-commands.mjs` 从
 * `src/commands/*.ts` 生成的**运行时产物**，被手写宿主 `commands.js` / `personal.js`
 * 以 `require(__hooks + '/xxx-core.js')` 的方式调用。
 *
 * 事故背景（`6d9d349`）：清理「零引用导出」时按「全仓仅出现在自身定义行」判定，
 * 漏掉了 `.js` 宿主这类**运行时消费者** —— `checkCommand` / `resolvePersonal` /
 * `financeRows` / `personalLinks` / `otherEndpoint` / `pickFields` 被当成零引用删掉。
 * TS 侧 tsc、eslint、vitest 全绿（没有任何 TS 文件引用它们），但 Docker 构建会跑
 * `npm run build:server` → `build:commands`，产物随之失去这些导出，
 * **PB 钩子运行时会直接崩**（`core.checkCommand is not a function`）。
 *
 * 本测试直接扫描宿主文件的真实 `core.<name>` 用法并断言产物里有对应导出 ——
 * 任何人再删一次「看起来没人用」的导出，这里立刻转红。
 */
import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const require = createRequire(import.meta.url)

/** 宿主 → 它 require 的产物模块 */
const HOSTS = [
  ['pb_setup/pb_hooks/commands.js', 'pb_setup/pb_hooks/command-core.js'],
  ['pb_setup/pb_hooks/personal.js', 'pb_setup/pb_hooks/personal-core.js'],
]

/**
 * 产物是 CJS，但仓库 `package.json` 是 `"type": "module"` —— 直接 require `.js` 会被
 * 当成 ESM 解析而拿不到 `module.exports`。复制成 `.cjs` 再加载，语义不变。
 */
function loadCore(relativePath) {
  const source = readFileSync(join(root, relativePath), 'utf8')
  const tmp = join(root, 'node_modules', `.core-contract-${relativePath.replace(/[^a-z]/gi, '_')}.cjs`)
  const { writeFileSync, unlinkSync } = require('node:fs')
  writeFileSync(tmp, source)
  try {
    return require(tmp)
  } finally {
    unlinkSync(tmp)
  }
}

/** 抽取宿主里所有 `core.<name>` 引用（跳过 `core.js` 这类 require 路径片段） */
function usedCoreSymbols(hostSource) {
  const used = new Set()
  for (const m of hostSource.matchAll(/\bcore\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
    if (m[1] !== 'js') used.add(m[1])
  }
  return [...used]
}

describe('PB 钩子产物契约', () => {
  for (const [hostPath, corePath] of HOSTS) {
    it(`${hostPath} 引用的每个 core 符号在 ${corePath} 里都存在`, () => {
      const host = readFileSync(join(root, hostPath), 'utf8')
      const core = loadCore(corePath)
      const missing = usedCoreSymbols(host).filter((name) => core[name] === undefined)

      // 逐个列名，失败时能直接看到删了哪个
      expect(missing, `${corePath} 缺少宿主 ${hostPath} 仍在调用的导出`).toEqual([])
    })
  }

  it('产物与源码同步：重新构建不产生差异（陈旧产物会让本测试失去意义）', () => {
    const { execFileSync } = require('node:child_process')
    const before = HOSTS.map(([, core]) => readFileSync(join(root, core), 'utf8'))
    execFileSync('node', ['scripts/build-commands.mjs'], { cwd: root, stdio: 'pipe' })
    const after = HOSTS.map(([, core]) => readFileSync(join(root, core), 'utf8'))

    expect(after[0]).toBe(before[0])
    expect(after[1]).toBe(before[1])
  })
})
