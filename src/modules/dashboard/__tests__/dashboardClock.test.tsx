// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import DashboardPage from '../DashboardPage'

const { renderHeatmap } = vi.hoisted(() => ({ renderHeatmap: vi.fn(() => null) }))
vi.mock('../ActivityHeatmap', () => ({ default: renderHeatmap }))
vi.mock('../cards', () => ({ TodayTodosCard: () => null }))
vi.mock('@/queries/hooks', () => ({ useCollection: () => [] }))
vi.mock('@/modules/identity', () => ({ useUserName: () => '测试' }))
vi.mock('@/modules/notes/hooks', () => ({ useCreateNote: () => ({ createNote: vi.fn(), creating: false }) }))
vi.mock('../overview', () => ({
  useNoteOverview: () => undefined,
  useRecentTransactions: () => undefined,
  useRecentContacts: () => undefined,
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('上海日期和问候时段内的轮询不重绘，跨日和页面恢复时更新', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-03T23:58:30+08:00'))
  render(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  )
  expect(screen.getByRole('heading', { name: '晚上好，测试' })).toBeTruthy()

  act(() => vi.advanceTimersByTime(60_000))
  expect(renderHeatmap).toHaveBeenCalledTimes(1)

  act(() => vi.advanceTimersByTime(30_000))
  expect(screen.getByRole('heading', { name: '凌晨好，测试' })).toBeTruthy()
  expect(screen.getByText('12月4日星期五')).toBeTruthy()
  expect(renderHeatmap).toHaveBeenCalledTimes(2)

  vi.setSystemTime(new Date('2026-12-04T06:00:00+08:00'))
  act(() => window.dispatchEvent(new Event('pageshow')))
  expect(screen.getByRole('heading', { name: '早上好，测试' })).toBeTruthy()
})
