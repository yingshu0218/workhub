import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { Icon } from '@/design-system/Icon'
import { Card, Chip } from '@/design-system/ui'
import { toggleTodoDone } from '@/modules/todo/toggle'
import { hasTime, isTodoDone, isTodoOpen } from '@/modules/todo/domain'
import { todoBodyPreview } from '@/modules/todo/title'
import { isHighPriority } from '@/modules/todo/priority'
import { ROW_EXIT_DURATION_MS, useRowExit } from '@/shared/useRowExit'
import { staggerStyle } from '@/shared/stagger'
import type { Todo } from '@/db/types'
import { SHANGHAI_TIME_ZONE, shanghaiDayKey } from './calendar'

const DAY_MS = 86_400_000
const clockLabel = new Intl.DateTimeFormat('zh-CN', {
  timeZone: SHANGHAI_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

type DueTodo = { todo: Todo; at: number; day: string }
const byDueTime = (a: DueTodo, b: DueTodo) => a.at - b.at

/** 退场存活层的稳定取键（`useRowExit` 的 keyOf 必须是稳定引用，不能每次渲染新建） */
const dueTodoKey = (entry: DueTodo) => entry.todo.id

function todoDay(timestamp: number | undefined): string | undefined {
  // 老数据可能超过 Date 的范围。首页把它当作未设日期，保留未完成总数。
  if (hasTime(timestamp) && timestamp <= 8.64e15) return shanghaiDayKey(timestamp)
}

function summarizeTodos(todos: readonly Todo[], today: string) {
  const overdue: DueTodo[] = []
  const dueToday: DueTodo[] = []
  let openCount = 0
  let doneTodayCount = 0
  for (const todo of todos) {
    if (!isTodoOpen(todo)) {
      if (isTodoDone(todo) && todoDay(todo.completedAt) === today) doneTodayCount++
      continue
    }
    openCount++
    const at = todo.dueAt
    const day = todoDay(at)
    if (at === undefined || !day || day > today) continue
    const group = day === today ? dueToday : overdue
    group.push({ todo, at, day })
  }
  return {
    overdue: overdue.sort(byDueTime),
    dueToday: dueToday.sort(byDueTime),
    openCount,
    doneTodayCount,
  }
}

/** 空态占位：统一「图标 + 主文案 + 副文案」三层，避免各卡各写一套 */
function EmptyState({ icon, title, hint }: { icon: string; title: string; hint?: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-0.5 py-1 text-center lg:gap-1 lg:py-6">
      <Icon name={icon} size={22} className="text-outline/70" />
      <div className="text-[0.8571rem] text-outline">{title}</div>
      {hint && <div className="text-[0.7857rem] text-outline/80">{hint}</div>}
    </div>
  )
}

export function TodayTodosCard({ todos, todayStr }: { todos: readonly Todo[]; todayStr: string }) {
  const { overdue, dueToday, openCount, doneTodayCount } = useMemo(
    () => summarizeTodos(todos, todayStr),
    [todos, todayStr],
  )
  const total = overdue.length + dueToday.length
  const todayStart = Date.parse(`${todayStr}T00:00:00Z`)

  /**
   * 行退场存活层：打勾完成会让该行**立刻从分组成员里消失**，不接这一层的话
   * `.anim-row-out` 永远没机会播（元素已被 React 摘掉），表现为「啪」地不见、
   * 下方行同时上跳。
   *
   * 两组各接一个实例（数量固定，符合 Hooks 规则）：退场行留在**它原本所在的组**
   * 与原位置淡出，不会因为跨组而跳到另一组去。
   */
  const overdueRows = useRowExit(overdue, dueTodoKey, ROW_EXIT_DURATION_MS, 'dashboard-overdue')
  const todayRows = useRowExit(dueToday, dueTodoKey, ROW_EXIT_DURATION_MS, 'dashboard-today')
  /** 含正在退场的行 —— 判空必须用它，否则清空最后一条时容器会被整块卸载、动画没机会播 */
  const visibleCount = overdueRows.length + todayRows.length

  function renderRow({ item, leaving }: { item: DueTodo; leaving: boolean }, index: number) {
    const { todo: t, at, day } = item
    const isOver = day < todayStr
    const body = todoBodyPreview(t)
    const clock = clockLabel.format(at)
    // 日历日期用 UTC 做减法，避免设备进入或退出夏令时时改变逾期天数。
    const display = isOver
      ? `${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日 ${clock} · 已逾期 ${(todayStart - Date.parse(`${day}T00:00:00Z`)) / DAY_MS} 天`
      : `${clock} 到期`
    return (
      <li
        key={t.id}
        /* 退场行改用 `.anim-row-out`（原地淡出 + 高度收拢），其余行走错峰入场。
           两者都只挂 `transform` / `opacity`（收拢是语义豁免），不触发布局抖动。 */
        className={`flex items-start gap-3 rounded-lg px-2 py-2 ${
          leaving ? 'anim-row-out' : 'anim-list-item'
        } ${isOver ? 'border-l-2 border-danger/60 bg-danger/5' : 'hover:bg-surface-hover-low'} ${
          leaving ? 'pointer-events-none' : ''
        }`}
        style={leaving ? undefined : staggerStyle(index)}
        /* ⚠️ 退场行**必须彻底不可交互**：它的数据来自 useRowExit 的快照（打勾前抓的，
           status 仍是 'todo'）。此时再点一次 → `toggleTodoDone(快照)` 走「未完成→完成」
           分支，把已完成的记录又写一遍 —— 表现为「点了没反应」实则写坏数据。
           `pointer-events-none` 是真浏览器主防线；下面按钮的 `disabled` 是 jsdom 兜底。 */
        aria-hidden={leaving || undefined}
      >
        <button
          onClick={() => void toggleTodoDone(t)}
          disabled={leaving}
          className="mt-0.5 shrink-0"
          title={leaving ? undefined : '标记完成'}
        >
          <Icon
            name={leaving ? 'check_circle' : 'radio_button_unchecked'}
            fill={leaving}
            size={20}
            className={leaving ? 'anim-check-pop text-primary' : 'text-outline'}
          />
        </button>
        <div className="min-w-0 flex-1">
          <div className={`truncate text-[0.9643rem] font-medium ${leaving ? 'line-through text-outline' : ''}`}>
            {t.title}
          </div>
          {body && <div className="truncate text-[0.7857rem] text-outline">{body}</div>}
          <div className={`text-[0.7857rem] ${isOver ? 'text-danger' : 'text-outline'}`}>
            {display}
            {isHighPriority(t) && (
              <span className="ml-1.5 font-medium text-danger">高 · 重要紧急</span>
            )}
          </div>
        </div>
        <button
          className="shrink-0 text-[0.7857rem] text-primary hover:underline disabled:no-underline disabled:text-outline"
          onClick={() => void toggleTodoDone(t)}
          disabled={leaving}
        >
          完成
        </button>
      </li>
    )
  }

  /** 分组标题：数量 + 行动提示；逾期组用 danger 色，与今日到期组拉开层级 */
  function GroupHeader({
    tone,
    icon,
    label,
    count,
    hint,
  }: {
    tone: 'danger' | 'primary'
    icon: string
    label: string
    count: number
    hint: string
  }) {
    return (
      <div
        className={`flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-[0.7857rem] font-semibold ${
          tone === 'danger' ? 'text-danger' : 'text-primary'
        }`}
      >
        <Icon name={icon} size={14} />
        {label}
        <span className="font-bold tabular-nums">{count}</span>
        <span className="ml-auto font-normal text-outline">{hint}</span>
      </div>
    )
  }

  return (
    <Card className="flex h-full min-w-0 flex-col p-2.5 md:p-4 lg:p-5">
      <div className="mb-1.5 flex shrink-0 items-center justify-between gap-2 lg:mb-3">
        {/* flex-wrap：窄屏（含 320px 级）标题 + 两枚计数胶囊放不下一行时让胶囊换行，
            否则胶囊的最小内容宽度会顶破卡片、把页面撑出横向滚动 */}
        <div className="flex flex-wrap items-center gap-1.5">
          <h2 id="dashboard-todos" className="text-[1.0714rem] font-semibold">
            今日待办事项
          </h2>
          <Chip tone="blue">{total} 待完成</Chip>
          {overdue.length > 0 && <Chip tone="red">{overdue.length} 逾期</Chip>}
        </div>
        <Link
          className="shrink-0 text-outline hover:text-primary"
          aria-label="新建待办"
          to="/todo?new=1"
        >
          <Icon name="add" size={20} />
        </Link>
      </div>

      {/* ⚠️ 判空用 visibleCount（含退场行）而不是 total：打勾**最后一条**时 total 立刻归零，
          若据此走空态分支，整个列表容器连同 useRowExit 一起被卸载，退场动画根本没机会播 ——
          而「清空今日待办」恰恰是最该有退场表现的场景。用 visibleCount 则空态等退场播完
          （200ms）后才出现，语义也对。 */}
      {visibleCount === 0 ? (
        <EmptyState
          icon="task_alt"
          title="今日暂无待完成事项"
          hint={doneTodayCount > 0 ? `今日已完成 ${doneTodayCount} 项` : undefined}
        />
      ) : (
        <div
          role="region"
          aria-labelledby="dashboard-todos"
          tabIndex={0}
          className="min-h-0 flex-1 space-y-2 overflow-y-auto focus-visible:outline-2 focus-visible:outline-primary"
        >
          {/* 逾期组：已欠下的账，置顶催办 */}
          {overdueRows.length > 0 && (
            <div>
              <GroupHeader
                tone="danger"
                icon="warning"
                label="已逾期"
                count={overdue.length}
                hint="先补这些"
              />
              <ul className="space-y-1">{overdueRows.map(renderRow)}</ul>
            </div>
          )}
          {/* 今日到期组：今日尚未到点（或刚到期）的按计划事项 */}
          {todayRows.length > 0 && (
            <div>
              <GroupHeader
                tone="primary"
                icon="today"
                label="今日到期"
                count={dueToday.length}
                hint="按计划推进"
              />
              <ul className="space-y-1">{todayRows.map(renderRow)}</ul>
            </div>
          )}
        </div>
      )}

      <Link
        to="/todo"
        className="mt-1.5 shrink-0 border-t border-outline-variant/40 pt-1.5 text-[0.8571rem] text-primary hover:underline lg:mt-3 lg:pt-3"
      >
        查看全部待办（{openCount}） →
      </Link>
    </Card>
  )
}
