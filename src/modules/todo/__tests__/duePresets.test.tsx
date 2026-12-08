// @vitest-environment jsdom
/**
 * 截止时间快捷按钮（2026-12-08）。
 *
 * 需求：创建待办时「今日 / 明日」要能一键点选，而不是每次开日历逐格点。
 * 关键口径：时间落在当天 23:59 —— 全天有效，且创建后不会立刻跨天过期
 * （过了今天就会掉进待办中心「已过期」清单）。
 *
 * ⚠️ 「当天」按**上海日界**算，与首页 / 待办中心的「今天」判定同源。
 * 设备时区不是上海时，本地 `endOf('day')` 会落到别的上海日上 —— 点「今日」首页却不显示。
 */
import { afterEach, expect, it, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import dayjs from 'dayjs'
import 'fake-indexeddb/auto'
import { TodoFormDrawer } from '../TodoFormDrawer'
import { todayKey, todoDayKey } from '../domain'

vi.mock('@/platform/request', () => ({ clientRequest: async () => ({ items: [] }) }))

/** 上海日界下「今天 / 明天 23:59」在**本地**输入框里的取值 */
const presetValue = (dayKey: string) =>
  dayjs(Date.parse(`${dayKey}T23:59:00+08:00`)).format('YYYY-MM-DDTHH:mm')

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
  expect(dueInput().value).toBe(presetValue(todayKey()))

  fireEvent.click(screen.getByRole('button', { name: '明日' }))
  expect(dueInput().value).toBe(presetValue(todoDayKey(Date.now() + 86_400_000)))
})

it('「今日」写出的 dueAt 确实落在上海日界的今天（与首页「今天」同口径）', () => {
  renderDrawer()
  fireEvent.click(screen.getByRole('button', { name: '今日' }))
  const local = dueInput().value
  // datetime-local 的值按本地时区解析回时间戳
  const ts = dayjs(local).valueOf()
  expect(todoDayKey(ts)).toBe(todayKey())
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
