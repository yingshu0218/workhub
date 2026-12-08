// @vitest-environment jsdom
/**
 * 首页今日待办卡的**行退场**回归。
 *
 * ## 为什么单独建这个文件
 * `TodayTodosCard` 此前直接 `overdue.map(renderRow)` —— 打勾完成会让该行立刻从分组成员里
 * 消失，元素被 React 摘掉，`.anim-row-out` 根本没机会播：表现为「啪」地不见、下方行同时上跳。
 * 本文件锁住接入 `useRowExit` 之后的三条不变式：
 *
 *  1. **多条时**：打勾后行仍留在 DOM 上播退场，且**留在原位置**（不跳位）。
 *  2. **单条时**：打勾最后一条**不能整块卸载列表容器** —— 那是「清空今日待办」这个最该
 *     有退场表现的场景（TodoPage 曾踩过同一个坑，见 `todoRowExit.test.tsx` 头注释）。
 *  3. **退场行必须彻底不可交互**：它的数据来自快照（status 仍是 'todo'），此时再点一次
 *     会用过期数据覆盖当前记录 —— 表现为「点了没反应」实则写坏数据。
 *  4. **逾期条目不进首页**：首页只有「今日到期」一组，逾期归待办中心「已过期」预设清单。
 *
 * ## 为什么 jsdom 里会走「保留存活项」分支
 * jsdom 没有 `window.matchMedia` → `isMotionOff()` 返回 false → 不构成降级环境。
 * 而生产传的是 `ROW_EXIT_DURATION_MS = 200`（非 0），所以这里跑的就是线上同一条分支。
 */
import { cleanup, render, screen, fireEvent, waitFor, act, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Todo } from '@/db/types'
import { ROW_EXIT_DURATION_MS } from '@/shared/useRowExit'
import { TodayTodosCard } from '../cards'

const toggleTodoDone = vi.fn()
vi.mock('@/modules/todo/toggle', () => ({ toggleTodoDone: (t: Todo) => toggleTodoDone(t) }))

const today = '2026-12-04'

function todo(title: string, fields: Partial<Todo> = {}): Todo {
  return {
    id: title,
    title,
    desc: '',
    priority: 'none',
    status: 'todo',
    createdAt: 1,
    updatedAt: 1,
    deleted: 0,
    rev: 1,
    ...fields,
  }
}

/** 上海当天 09:00 到期（归入「今日到期」组） */
const dueToday = (title: string) =>
  todo(title, { dueAt: Date.parse('2026-12-04T09:00:00+08:00') })
/** 两天前到期（归入「已逾期」组） */
const overdue = (title: string) =>
  todo(title, { dueAt: Date.parse('2026-12-02T09:00:00+08:00') })

function renderCard(todos: Todo[]) {
  return render(
    <MemoryRouter>
      <TodayTodosCard todayStr={today} todos={todos} />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  toggleTodoDone.mockReset()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('首页待办行退场', () => {
  it('打勾后行仍留在 DOM 上播退场，播完才移除（多条场景）', async () => {
    // 父组件按「新数据」重渲染：打勾的那条已不在未完成集合里
    const { rerender } = renderCard([dueToday('甲'), dueToday('乙')])
    expect(screen.getByText('甲')).toBeTruthy()

    fireEvent.click(screen.getAllByTitle('标记完成')[0])
    expect(toggleTodoDone).toHaveBeenCalledTimes(1)

    // 模拟落库后父组件拿到新数据：甲已完成 → 不再属于未完成集合
    rerender(
      <MemoryRouter>
        <TodayTodosCard todayStr={today} todos={[todo('甲', { status: 'done' }), dueToday('乙')]} />
      </MemoryRouter>,
    )

    // 退场窗口内：甲**仍在 DOM**（这就是退场能播的前提）
    expect(screen.getByText('甲')).toBeTruthy()
    const leaving = screen.getByText('甲').closest('li')
    expect(leaving?.className).toContain('anim-row-out')
    expect(leaving?.className).toContain('pointer-events-none')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ROW_EXIT_DURATION_MS + 20)
    })
    await waitFor(() => expect(screen.queryByText('甲')).toBeNull())
    // 乙全程没被动过
    expect(screen.getByText('乙')).toBeTruthy()
  })

  it('逾期条目不进首页：首页只有「今日到期」一组', () => {
    renderCard([overdue('逾期的甲'), dueToday('今日的乙')])
    // 只有一组列表（逾期组已移出首页，归待办中心「已过期」预设清单）
    const lists = screen.getAllByRole('list')
    expect(lists).toHaveLength(1)
    expect(within(lists[0]).getByText('今日的乙')).toBeTruthy()
    expect(screen.queryByText('逾期的甲')).toBeNull()
    expect(screen.queryByText('已逾期')).toBeNull()
  })

  it('打勾后退场行留在原位置淡出，不凭空跳位', () => {
    const { rerender } = renderCard([dueToday('甲'), dueToday('乙')])
    fireEvent.click(screen.getAllByTitle('标记完成')[0])
    rerender(
      <MemoryRouter>
        <TodayTodosCard todayStr={today} todos={[todo('甲', { status: 'done' }), dueToday('乙')]} />
      </MemoryRouter>,
    )

    // 甲仍在唯一列表里、且排在乙之前（原地淡出，没有跳到别处）
    const items = [...screen.getByRole('list').querySelectorAll('li')]
    expect(items).toHaveLength(2)
    expect(within(items[0]).getByText('甲')).toBeTruthy()
    expect(within(items[1]).getByText('乙')).toBeTruthy()
  })

  it('打勾最后一条时列表容器不整块卸载（空态等退场播完才出现）', async () => {
    const { rerender } = renderCard([dueToday('唯一的一条')])
    expect(screen.getByText('唯一的一条')).toBeTruthy()

    fireEvent.click(screen.getByTitle('标记完成'))
    rerender(
      <MemoryRouter>
        <TodayTodosCard todayStr={today} todos={[todo('唯一的一条', { status: 'done' })]} />
      </MemoryRouter>,
    )

    // 退场窗口内：行还在、空态**还没**出现 —— 容器没有被整块卸载
    expect(screen.getByText('唯一的一条')).toBeTruthy()
    expect(screen.queryByText('今日暂无待完成事项')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ROW_EXIT_DURATION_MS + 20)
    })
    await waitFor(() => expect(screen.getByText('今日暂无待完成事项')).toBeTruthy())
  })

  it('退场行彻底不可交互：再点一次不会用快照覆盖当前记录', async () => {
    const { rerender } = renderCard([dueToday('甲'), dueToday('乙')])
    fireEvent.click(screen.getAllByTitle('标记完成')[0])
    rerender(
      <MemoryRouter>
        <TodayTodosCard todayStr={today} todos={[todo('甲', { status: 'done' }), dueToday('乙')]} />
      </MemoryRouter>,
    )

    // 退场中的行：按钮被 disabled（jsdom 不跑 CSS，pointer-events-none 在这里不生效）
    const leaving = screen.getByText('甲').closest('li')!
    const buttons = [...leaving.querySelectorAll('button')]
    expect(buttons.length).toBeGreaterThan(0)
    for (const b of buttons) expect(b.disabled).toBe(true)

    // 强行触发 click 也不该再写库
    for (const b of buttons) fireEvent.click(b)
    expect(toggleTodoDone).toHaveBeenCalledTimes(1)
  })

  it('未打勾的行不受影响：仍是可交互的入场态', () => {
    renderCard([dueToday('甲'), dueToday('乙')])
    const row = screen.getByText('乙').closest('li')!
    expect(row.className).toContain('anim-list-item')
    expect(row.className).not.toContain('anim-row-out')
    expect(row.className).not.toContain('pointer-events-none')
    expect(row.querySelector('button')?.disabled).toBe(false)
  })
})
