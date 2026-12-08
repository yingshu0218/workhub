// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import type { Todo } from '@/db/types'
import { TodayTodosCard } from '../cards'

vi.mock('@/modules/todo/toggle', () => ({ toggleTodoDone: vi.fn() }))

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

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

it.each(['America/Los_Angeles', 'Asia/Tokyo'])('按上海日界分组并显示时刻（设备 %s）', (zone) => {
  vi.stubEnv('TZ', zone)
  expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone)
  render(
    <MemoryRouter>
      <TodayTodosCard
        todayStr={today}
        todos={[
          todo('次日到期', { dueAt: Date.parse('2026-12-05T00:30:00+08:00') }),
          todo('两天前到期', { dueAt: Date.parse('2026-12-02T23:30:00+08:00') }),
          todo('上海当天凌晨到期', { dueAt: Date.parse('2026-12-04T00:30:00+08:00') }),
          todo('上海当天深夜到期', { dueAt: Date.parse('2026-12-04T23:30:00+08:00') }),
          todo('未设日期', { dueAt: 0 }),
          todo('已作废', { status: 'voided', dueAt: Date.parse('2026-12-02T08:00:00+08:00') }),
        ]}
      />
    </MemoryRouter>,
  )

  // 首页只装「今天到期」：两条今日到期；逾期 / 次日 / 未设日期 / 已作废都不进首页
  expect(screen.getByText('2 待完成')).toBeTruthy()
  expect(screen.getByRole('link', { name: /查看全部待办（5）/ })).toBeTruthy()
  const lists = screen.getAllByRole('list')
  expect(lists).toHaveLength(1)
  expect(within(lists[0]).getByText('00:30 到期')).toBeTruthy()
  expect(within(lists[0]).getByText('23:30 到期')).toBeTruthy()
  expect(screen.queryByText('次日到期')).toBeNull()
  // 逾期条目归待办中心「已过期」预设清单，首页不再展示、也不再有逾期计数胶囊
  expect(screen.queryByText('两天前到期')).toBeNull()
  expect(screen.queryByText('1 逾期')).toBeNull()
  expect(screen.queryByText(/已逾期/)).toBeNull()
  expect(screen.queryByText('已作废')).toBeNull()
})

it.each(['America/Los_Angeles', 'Asia/Tokyo'])(
  '空态只统计上海当天完成的记录（设备 %s）',
  (zone) => {
    vi.stubEnv('TZ', zone)
    render(
      <MemoryRouter>
        <TodayTodosCard
          todayStr={today}
          todos={[
            todo('当天凌晨完成', {
              status: 'done',
              completedAt: Date.parse('2026-12-04T00:30:00+08:00'),
            }),
            todo('当天深夜完成', {
              status: 'done',
              completedAt: Date.parse('2026-12-04T23:30:00+08:00'),
            }),
            todo('次日凌晨完成', {
              status: 'done',
              completedAt: Date.parse('2026-12-05T00:30:00+08:00'),
            }),
            todo('次日凌晨也完成', {
              status: 'done',
              completedAt: Date.parse('2026-12-05T01:30:00+08:00'),
            }),
            todo('前日完成', {
              status: 'done',
              completedAt: Date.parse('2026-12-03T22:30:00+08:00'),
            }),
            todo('无完成时间', { status: 'done', completedAt: 0 }),
          ]}
        />
      </MemoryRouter>,
    )

    expect(screen.getByText('今日已完成 2 项')).toBeTruthy()
  },
)
