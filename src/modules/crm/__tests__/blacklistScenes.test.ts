/** 历史黑名单的可见性行为及消费点，覆盖曾经只保存开关却不执行的回退。 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  filterBlacklisted,
  hiddenCustomerIds,
  isCustomerBlacklisted,
  readContactBlacklistSettings,
  type BlacklistScene,
} from '../blacklist'
import type { Customer } from '@/db/types'

const c = (id: string, level?: NonNullable<Customer['intimacy']>['level']) => ({
  id,
  intimacy: level ? { level, updatedAt: 1 } : undefined,
})

const base = [
  c('a', undefined),
  c('b', 'T1'),
  c('c', 'T4'),
  c('d', 'I6'),
  c('e', 'I7'),
  c('f', 'I7'),
]

const defaultSettings = readContactBlacklistSettings()
const withScene = (scene: BlacklistScene, on = true) => ({ ...defaultSettings, [scene]: on })

describe('① filterBlacklisted：开关关闭直通、开启只滤 I7', () => {
  it('开关关闭时**原样返回同一引用**（不是拷贝，保证 useMemo 依赖稳定）', () => {
    const cfg = withScene('hideInTimeline', false)
    const out = filterBlacklisted(base, cfg, 'hideInTimeline')
    expect(out).toBe(base)
  })

  it('开关打开时只滤掉 I7（I6 / 手动 T 档 / 未设置都不受影响）', () => {
    const cfg = withScene('hideInTimeline', true)
    const out = filterBlacklisted(base, cfg, 'hideInTimeline')
    expect(out.map((x) => x.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(out).not.toBe(base)
  })

  it('场景之间互不串味：打开 A 场景不影响 B 场景', () => {
    const cfg = withScene('hideInSearch', true)
    expect(filterBlacklisted(base, cfg, 'hideInSearch')).toHaveLength(4)
    expect(filterBlacklisted(base, cfg, 'excludeFromPicker')).toBe(base)
    expect(filterBlacklisted(base, cfg, 'hideInTimeline')).toBe(base)
  })

  it('无历史设置时，三个场景都直通', () => {
    for (const scene of ['hideInSearch', 'excludeFromPicker', 'hideInTimeline'] as const) {
      expect(filterBlacklisted(base, defaultSettings, scene)).toBe(base)
    }
  })
})

describe('② hiddenCustomerIds：供按 id 命中过滤的消费面（选择器 / 搜索）', () => {
  it('开关关闭时返回**同一个空集合常量**（引用稳定，可进 useMemo 依赖）', () => {
    const cfg = withScene('excludeFromPicker', false)
    const a = hiddenCustomerIds(base, cfg, 'excludeFromPicker')
    const b = hiddenCustomerIds(base, cfg, 'excludeFromPicker')
    expect(a.size).toBe(0)
    expect(a).toBe(b) // 每次新建 Set 会让下游 useMemo 永远重算
  })

  it('开关打开时只含 I7 的 id', () => {
    const cfg = withScene('excludeFromPicker', true)
    expect([...hiddenCustomerIds(base, cfg, 'excludeFromPicker')].sort()).toEqual(['e', 'f'])
  })

  it('与 filterBlacklisted 同一判定口径（不会出现两套屏蔽结果）', () => {
    const cfg = withScene('hideInSearch', true)
    const bySet = hiddenCustomerIds(base, cfg, 'hideInSearch')
    const byFilter = filterBlacklisted(base, cfg, 'hideInSearch')
    expect(byFilter.every((x) => !bySet.has(x.id))).toBe(true)
    expect(base.length - byFilter.length).toBe(bySet.size)
  })
})

describe('③ 既有判定语义不变（回归）', () => {
  it('isCustomerBlacklisted 只认手动档位恰好为 I7', () => {
    expect(isCustomerBlacklisted({ intimacy: { level: 'I7', updatedAt: 1 } })).toBe(true)
    expect(isCustomerBlacklisted({ intimacy: { level: 'I6', updatedAt: 1 } })).toBe(false)
    expect(isCustomerBlacklisted(undefined)).toBe(false)
  })

  it('只读取历史屏蔽的布尔设置，并忽略回收站中的旧设置', () => {
    const row = {
      id: 'legacy',
      payload: { levels: [], algorithm: { enabled: true }, blacklist: { hideInSearch: true } },
      deleted: 0 as const, updatedAt: 1, rev: 1,
    }
    expect(readContactBlacklistSettings(row)).toEqual(withScene('hideInSearch'))
    expect(readContactBlacklistSettings({ ...row, deleted: 1 })).toEqual(defaultSettings)
  })
})

describe('④【结构层】三个场景各自的消费点必须存在（D15 的形状锁）', () => {
  const SRC = join(process.cwd(), 'src')
  const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8')

  /**
   * 场景 → 消费面文件清单。
   * 现有消费面是否继续执行历史屏蔽设置，由下方文件逐项核对。
   */
  const SCENE_CONSUMERS: Record<BlacklistScene, string[]> = {
    // 全局搜索：⌘K（UI）与 Agent 读工具（桥侧）两条入口
    hideInSearch: ['app/CommandPalette.tsx', 'agent/reads.ts'],
    // 单据选择器：流水 / 待办 / 项目三个表单 + 笔记 @ 提及 + Agent 消解器
    excludeFromPicker: [
      'modules/finance/TransactionFormDrawer.tsx',
      'modules/todo/TodoFormDrawer.tsx',
      'modules/projects/ProjectFormDrawer.tsx',
      'modules/notes/NoteEditorPage.tsx',
      'agent/resolver.ts',
    ],
    // 联系人列表沿用历史设置。服务端时间线行为由 scripts/integration/personal.mjs 固定。
    hideInTimeline: ['modules/crm/CrmPage.tsx'],
  }

  it('每个场景都至少有一个消费点（禁止再出现「定义了却没接线」）', () => {
    for (const [scene, files] of Object.entries(SCENE_CONSUMERS)) {
      expect(files.length, `${scene} 没有任何消费面`).toBeGreaterThan(0)
    }
    expect(Object.keys(SCENE_CONSUMERS).sort()).toEqual(
      ['excludeFromPicker', 'hideInSearch', 'hideInTimeline'].sort(),
    )
  })

  it.each(Object.entries(SCENE_CONSUMERS))(
    '场景 %s 的每个消费面都真的引用了该开关名',
    (scene, files: string[]) => {
      const missing: string[] = []
      for (const f of files) {
        const text = read(f)
        if (!text.includes(scene)) missing.push(f)
      }
      expect(missing, `以下文件引用了场景名但没出现 "${scene}"：${missing.join(', ')}`).toEqual([])
    },
  )

  it.each(Object.entries(SCENE_CONSUMERS))(
    '场景 %s 的每个消费面都走统一入口（filterBlacklisted / hiddenCustomerIds）',
    (_scene, files: string[]) => {
      const missing: string[] = []
      for (const f of files) {
        const text = read(f)
        const usesEntry =
          text.includes('filterBlacklisted(') ||
          text.includes('hiddenCustomerIds(') ||
          text.includes("useContactHeat('hideInTimeline')")
        if (!usesEntry) missing.push(f)
      }
      expect(missing, `未走统一入口：${missing.join(', ')}`).toEqual([])
    },
  )

  it('共享判定入口只此一处（禁止在别处再手写 I7 字面量判断）', () => {
    const offenders: string[] = []
    const walkFiles = [
      'app/CommandPalette.tsx',
      'agent/reads.ts',
      'agent/resolver.ts',
      'modules/finance/TransactionFormDrawer.tsx',
      'modules/todo/TodoFormDrawer.tsx',
      'modules/projects/ProjectFormDrawer.tsx',
      'modules/crm/CrmPage.tsx',
    ]
    for (const f of walkFiles) {
      const text = read(f)
      text.split('\n').forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return
        if (/'I7'/.test(line)) {
          offenders.push(`${f}:${i + 1}  ${line.trim().slice(0, 80)}`)
        }
      })
    }
    expect(offenders).toEqual([])
  })
})
