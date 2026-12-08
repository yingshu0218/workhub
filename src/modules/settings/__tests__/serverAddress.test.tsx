// @vitest-environment jsdom
/**
 * 服务器地址字段的端差异（网页版 = 中台，不需要也不允许填写）。
 *
 * 网页版不隐藏这个字段（保留可见性便于排查），但必须是只读的：
 * 浏览器端地址由当前站点决定，填了也不会生效，所以不能给用户「可以改」的错觉。
 * 其他端（Tauri 桌面 / 移动）必须能填写，否则无法指向 VPS 完成登录校验。
 */
import { it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import 'fake-indexeddb/auto'
import SettingsPage from '../SettingsPage'
import { suspendClientSession } from '@/storage/clientSession'

vi.mock('@/platform/request', () => ({ clientRequest: async () => ({ items: [] }) }))

afterEach(() => {
  cleanup()
  suspendClientSession()
  localStorage.clear()
  delete window.__TAURI_INTERNALS__
})

it('网页版服务器地址只读展示：不可填写，也没有切换站点的入口', async () => {
  // 即使本机残留了其他站点配置，网页版也必须以当前站点为准。
  localStorage.setItem('workhub.server', 'https://stale.example.test')
  render(
    <MemoryRouter>
      <SettingsPage />
    </MemoryRouter>,
  )
  const input = (await screen.findByLabelText('服务器地址')) as HTMLInputElement

  expect(input.readOnly).toBe(true)
  expect(input.value).toBe(location.origin)
  expect(screen.queryByRole('button', { name: '切换服务器并重新验证身份' })).toBeNull()

  // 真实输入必须无效（fireEvent 会绕过 readOnly，所以这里用 user-event 模拟用户键入）
  const user = userEvent.setup()
  await user.type(input, 'https://evil.example.test')
  expect(input.value).toBe(location.origin)
  expect(localStorage.getItem('workhub.server')).toBe('https://stale.example.test')
})

it('其他端服务器地址可填写，并能切换到指定站点', async () => {
  window.__TAURI_INTERNALS__ = {}
  render(
    <MemoryRouter>
      <SettingsPage />
    </MemoryRouter>,
  )
  const input = (await screen.findByLabelText('服务器地址')) as HTMLInputElement

  expect(input.readOnly).toBe(false)
  expect(input.value).toBe('')
  expect(screen.getByRole('button', { name: '切换服务器并重新验证身份' })).toBeTruthy()

  const user = userEvent.setup()
  await user.type(input, 'https://vps.example.test')
  await user.click(screen.getByRole('button', { name: '切换服务器并重新验证身份' }))

  expect(localStorage.getItem('workhub.server')).toBe('https://vps.example.test')
  expect(input.value).toBe('https://vps.example.test')
  expect(screen.queryByRole('alert')).toBeNull()
})
