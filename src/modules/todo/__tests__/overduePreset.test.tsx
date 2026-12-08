// @vitest-environment jsdom
/**
 * 「已过期」预设清单口径回归。
 *
 * 背景：用户要求首页「今日待办」**只看今天**，已过期条目改由待办中心的一个
 * 预设清单承载。本文件锁死三条不变式：
 *
 *  1. **已过期清单存在且可点**：左栏智能清单里有「已过期」入口，计数 = 逾期未完成条数。
 *  2. **已过期只装逾期**：`dueAt` 早于今天的未完成条目；今日到期 / 明天 / 无截止 /
 *     已完成 / 已作废都不进。
 *  3. **「今天」不再含逾期**：与首页同口径 —— 今日到期 ∪ 逾期 改为**只**今日到期，
 *     逾期条目不再混进「今天」和「最近七天」。
 *
 * ⚠️ 断言「不在视图内」必须用 `waitFor`：列表接了 `useRowExit` 存活层，
 * 切视图后旧行会**留在 DOM 上播 200ms 退场**才被摘掉，同步断言必然误判。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import 'fake-indexeddb/auto'
import dayjs from 'dayjs'
import { db } from '@/db/db'
import TodoPage from '../TodoPage'

const todayStr = dayjs().format('YYYY-MM-DD')
const yesterdayStr = dayjs().subtract(1, 'day').format('YYYY-MM-DD')
const tomorrowStr = dayjs().add(1, 'day').format('YYYY-MM-DD')
const twoDaysAgoStr = dayjs().subtract(2, 'day').format('YYYY-MM-DD')

const todo = (id: string, title: string, over: Record<string, unknown> = {}) => ({
  id,
  title,
  desc: '',
  priority: 'none',
  status: 'todo',
  createdAt: 1_700_000_000_000,
  updatedAt: 1,
  deleted: 0,
  rev: 1,
  ...over,
})

/** 左栏智能清单按钮（按文案定位） */
function smartButton(label: string): HTMLElement {
  const el = screen.getAllByText(label).find((n) => n.closest('button'))
  if (!el) throw new Error(`左栏未找到「${label}」入口`)
  return el.closest('button') as HTMLElement
}

/** 等到某条待办彻底离开 DOM（跨过 useRowExit 的 200ms 退场窗口） */
async function expectGone(title: string) {
  await waitFor(() => expect(screen.queryByText(title)).toBeNull())
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('「已过期」预设清单', () => {
  it('① 左栏有「已过期」入口，计数 = 逾期未完成条数', async () => {
    await db.todos.bulkPut([
      todo('o1', '昨天该交的', { dueAt: Date.parse(`${yesterdayStr}T09:00:00`) }),
      todo('o2', '前天该交的', { dueAt: Date.parse(`${twoDaysAgoStr}T09:00:00`) }),
      todo('t1', '今天到期', { dueAt: Date.parse(`${todayStr}T09:00:00`) }),
    ] as never)
    render(
      <MemoryRouter initialEntries={['/todo']}>
        <TodoPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('已过期')).toBeTruthy()
    // 计数胶囊与文案同在按钮内；首帧数据未回填时是 0，必须等 liveQuery 到位
    await waitFor(() => expect(within(smartButton('已过期')).getByText('2')).toBeTruthy())
  })

  it('② 已过期清单只装逾期条目', async () => {
    await db.todos.bulkPut([
      todo('o1', '昨天该交的', { dueAt: Date.parse(`${yesterdayStr}T09:00:00`) }),
      todo('t1', '今天到期', { dueAt: Date.parse(`${todayStr}T09:00:00`) }),
      todo('m1', '明天到期', { dueAt: Date.parse(`${tomorrowStr}T09:00:00`) }),
      todo('n1', '没有截止时间'),
      todo('d1', '已完成且逾期', { status: 'done', dueAt: Date.parse(`${yesterdayStr}T09:00:00`) }),
      todo('v1', '已作废且逾期', { status: 'voided', dueAt: Date.parse(`${yesterdayStr}T09:00:00`) }),
    ] as never)
    render(
      <MemoryRouter initialEntries={['/todo']}>
        <TodoPage />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByText('已过期'))

    expect(await screen.findByText('昨天该交的')).toBeTruthy()
    await expectGone('今天到期')
    await expectGone('明天到期')
    await expectGone('没有截止时间')
    await expectGone('已完成且逾期')
    await expectGone('已作废且逾期')
  })

  it('③ 「今天」不再含逾期条目（与首页同口径）', async () => {
    await db.todos.bulkPut([
      todo('o1', '昨天该交的', { dueAt: Date.parse(`${yesterdayStr}T09:00:00`) }),
      todo('t1', '今天到期', { dueAt: Date.parse(`${todayStr}T09:00:00`) }),
    ] as never)
    render(
      <MemoryRouter initialEntries={['/todo']}>
        <TodoPage />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByText('今天'))

    expect(await screen.findByText('今天到期')).toBeTruthy()
    await expectGone('昨天该交的')
  })

  it('④ 「最近七天」不含逾期条目', async () => {
    await db.todos.bulkPut([
      todo('o1', '昨天该交的', { dueAt: Date.parse(`${yesterdayStr}T09:00:00`) }),
      todo('m1', '明天到期', { dueAt: Date.parse(`${tomorrowStr}T09:00:00`) }),
    ] as never)
    render(
      <MemoryRouter initialEntries={['/todo']}>
        <TodoPage />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByText('最近七天'))

    expect(await screen.findByText('明天到期')).toBeTruthy()
    await expectGone('昨天该交的')
  })

  it('⑤ 没有逾期条目时，已过期清单给出正面空态', async () => {
    await db.todos.bulkPut([
      todo('t1', '今天到期', { dueAt: Date.parse(`${todayStr}T09:00:00`) }),
    ] as never)
    render(
      <MemoryRouter initialEntries={['/todo']}>
        <TodoPage />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByText('已过期'))
    expect(await screen.findByText('没有已过期的待办')).toBeTruthy()
  })
})
