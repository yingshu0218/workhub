// @vitest-environment jsdom
/**
 * 截止时间快捷按钮（2026-12-08）。
 *
 * 需求：创建待办时「今日 / 明日」要能一键点选，而不是每次开日历逐格点。
 * 关键口径：时间落在当天 23:59 —— 全天有效，且创建后不会立刻变成逾期
 * （首页「今日待办」按 dueAt 分组，设成上午会当场落进「已逾期」）。
 */
import { afterEach, expect, it, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import dayjs from 'dayjs'
import 'fake-indexeddb/auto'
import { TodoFormDrawer } from '../TodoFormDrawer'

vi.mock('@/platform/request', () => ({ clientRequest: async () => ({ items: [] }) }))

afterEach(() => {
  cleanup()
  localStorage.clear()
})

function renderDrawer() {
  return render(<TodoFormDrawer open todo={null} onClose={() => {}} />)
}

function dueInput(): HTMLInputElement {
  return screen.getByLabelText('截止时间') as HTMLInputElement
}

it('今日 / 明日 快捷按钮直接可点，一点即填入对应日期', () => {
  renderDrawer()
  expect(dueInput().value).toBe('')

  fireEvent.click(screen.getByRole('button', { name: '今日' }))
  expect(dueInput().value).toBe(dayjs().endOf('day').format('YYYY-MM-DDTHH:mm'))

  fireEvent.click(screen.getByRole('button', { name: '明日' }))
  expect(dueInput().value).toBe(dayjs().add(1, 'day').endOf('day').format('YYYY-MM-DDTHH:mm'))
})

it('已选中的快捷按钮再点一次取消，且可用「清除」清空', () => {
  renderDrawer()
  const today = screen.getByRole('button', { name: '今日' })

  fireEvent.click(today)
  expect(today.getAttribute('aria-pressed')).toBe('true')

  fireEvent.click(today)
  expect(dueInput().value).toBe('')
  expect(today.getAttribute('aria-pressed')).toBe('false')

  fireEvent.click(screen.getByRole('button', { name: '明日' }))
  fireEvent.click(screen.getByRole('button', { name: '清除' }))
  expect(dueInput().value).toBe('')
})

it('手动改过时间后快捷按钮不再显示为选中', () => {
  renderDrawer()
  fireEvent.click(screen.getByRole('button', { name: '今日' }))
  expect(screen.getByRole('button', { name: '今日' }).getAttribute('aria-pressed')).toBe('true')

  fireEvent.change(dueInput(), { target: { value: '2030-01-01T09:00' } })
  expect(screen.getByRole('button', { name: '今日' }).getAttribute('aria-pressed')).toBe('false')
  expect(screen.queryByRole('button', { name: '清除' })).toBeTruthy()
})
