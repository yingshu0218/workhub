import dayjs from 'dayjs'
import { Chip } from '@/design-system/ui'
import { Icon } from '@/design-system/Icon'
import type { Customer, Ledger, NoteMention, Project, Todo } from '@/db/types'
import { todoStatusLabel } from '@/modules/todo/domain'
import { todoPriorityFullLabel } from '@/modules/todo/priority'
import { useContactHeatFor } from '@/modules/crm/contactHeat'
import type { NoteAutosaveState } from './noteAutosave'

/** 保存态（主文件与 SaveBadge 共用；定义在此 = 单一事实源，主文件反向导入） */
export type SaveState = NoteAutosaveState

/** 提及类型（等同 NoteMention 的 type 联合） */
export type MentionType = NoteMention['type']

/**
 * 笔记编辑页的展示层零件（**自 NoteEditorPage.tsx 拆出** · 审计 C-7 · 2026-10-21）
 *
 * 抽出的 6 个组件全部是**纯展示、props 驱动**、且**全仓无第二处引用**（实测）：
 * `PreviewSwitch` · `MentionHighlight` · `MentionEntitySummary` · `CardRow` · `EntityMissing` · `SaveBadge`。
 *
 * ⚠️ **刻意不合并到 `design-system/EntityHoverCard`**（虽然二者都在渲染「实体摘要卡」）：
 * - `EntityHoverCard` 通过悬停触发，提供详情跳转。
 * - 本文件的 `MentionEntitySummary` 是 Issue #50 的**原版**（**点击触发**、NoteEditor 内的
 *   `hoverCard` state 驱动）。
 * 两者**交互模型不同**（hover vs 点击）—— 合并必然改动其中一方的交互，属**回归风险**。
 * 故本轮只做「把零件搬出主文件」，**不动实现**；真正的合并需要单独一轮（并补交互测试）。
 *
 * 语义与拆分前逐行一致（仅移动代码 + 补齐 import）。
 */
export function PreviewSwitch({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label="实时预览"
      title={`${on ? '关闭实时预览' : '开启实时预览'}（⌘/Ctrl+Shift+P）`}
      onClick={onToggle}
      className="flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[0.8571rem] text-on-surface-variant transition-colors hover:bg-surface-hover-high hover:text-on-surface"
    >
      <span>预览</span>
      <span
        className={`flex h-4 w-7 shrink-0 items-center rounded-full px-[1px] transition-colors ${
          on ? 'bg-primary' : 'bg-surface-container-high'
        }`}
      >
        <span
          className={`h-3 w-3 rounded-full bg-white shadow-sm transition-transform ${
            on ? 'translate-x-3' : 'translate-x-0'
          }`}
        />
      </span>
    </button>
  )
}

export function MentionHighlight({ label, query }: { label: string; query: string }) {
  const kw = query.trim()
  if (!kw) return <>{label}</>
  const idx = label.toLowerCase().indexOf(kw.toLowerCase())
  if (idx < 0) return <>{label}</>
  return (
    <>
      {label.slice(0, idx)}
      <span className="font-semibold text-primary">{label.slice(idx, idx + kw.length)}</span>
      {label.slice(idx + kw.length)}
    </>
  )
}

/** 悬浮卡片实体摘要（按提及类型），数据缺失（实体已删）显示「已失效」占位 */
export function MentionEntitySummary({
  type,
  eid,
  customers,
  todos,
  ledgers,
  projects,
}: {
  type: MentionType
  eid: string
  customers: Customer[]
  todos: Todo[]
  ledgers: Ledger[]
  projects: Project[]
}) {
  const heat = useContactHeatFor(type === 'customer' ? eid : undefined)
  if (type === 'customer') {
    const c = customers.find((x) => x.id === eid)
    if (!c) return <EntityMissing name="客户" />
    return (
      <>
        <CardRow label="公司" value={c.company || '—'} />
        <CardRow label="职位" value={c.title || '—'} />
        {heat ? <CardRow label="热度" value={`${heat.eventCount} 条事件 · ${heat.tagCount} 枚标签`} /> : null}
      </>
    )
  }
  if (type === 'todo') {
    const t = todos.find((x) => x.id === eid)
    if (!t) return <EntityMissing name="待办" />
    return (
      <>
        <CardRow label="状态" value={todoStatusLabel(t)} />
        <CardRow label="优先级" value={todoPriorityFullLabel(t.priority)} />
        <CardRow label="截止" value={t.dueAt ? dayjs(t.dueAt).format('YYYY-MM-DD') : '无'} />
      </>
    )
  }
  if (type === 'ledger') {
    const l = ledgers.find((x) => x.id === eid)
    if (!l) return <EntityMissing name="账本" />
    return (
      <>
        <CardRow label="币种" value={l.currency} />
        <CardRow label="期初余额" value={String(l.openingBalance)} />
        <CardRow label="封账周期" value={l.closingCycle} />
      </>
    )
  }
  const pj = projects.find((x) => x.id === eid)
  if (!pj) return <EntityMissing name="项目" />
  return (
    <>
      <CardRow
        label="状态"
        value={pj.status === 'archived' ? '已归档' : pj.status === 'paused' ? '已搁置' : '进行中'}
      />
      {pj.customerId && (
        <CardRow
          label="挂靠客户"
          value={customers.find((c) => c.id === pj.customerId)?.name ?? '—'}
        />
      )}
    </>
  )
}

export function CardRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="shrink-0 text-[0.7857rem] text-outline">{label}</span>
      <span className="min-w-0 truncate text-right text-[0.8571rem] text-on-surface">{value}</span>
    </div>
  )
}

export function EntityMissing({ name }: { name: string }) {
  return (
    <div className="flex items-center gap-1.5 text-[0.8571rem] text-outline">
      <Icon name="person_off" size={14} />原{name}已删除或不存在
    </div>
  )
}

export function SaveBadge({ state, at }: { state: SaveState; at: number }) {
  if (state === 'saving')
    return (
      <Chip tone="blue" icon="sync">
        保存中…
      </Chip>
    )
  if (state === 'dirty')
    return (
      <Chip tone="gray" icon="edit">
        编辑中…
      </Chip>
    )
  if (state === 'failed')
    return (
      <Chip tone="red" icon="warning">
        保存失败
      </Chip>
    )
  if (state === 'unknown')
    return (
      <Chip tone="amber" icon="sync">
        结果待核对
      </Chip>
    )
  if (state === 'conflict')
    return (
      <Chip tone="red" icon="warning">
        版本冲突
      </Chip>
    )
  return (
    <Chip tone="green" icon="cloud_done">
      已保存 {dayjs(at).format('HH:mm')}
    </Chip>
  )
}
