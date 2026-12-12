// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import AgentAccessPanel from '../AgentAccessPanel'

vi.mock('@/shared/authToken', () => ({ getAuthToken: () => 'fixture-owner-session' }))

function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((complete) => {
    resolve = complete
  })
  return {
    promise,
    async reply(body: unknown, status = 200) {
      await act(async () => resolve(Response.json(body, { status })))
    },
  }
}

function mockRequests() {
  const pages: {
    offset: number
    signal: AbortSignal | undefined
    response: ReturnType<typeof deferredResponse>
  }[] = []
  const preparePair = deferredResponse()
  const revoke = deferredResponse()
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/relay/agent/pair/status') return Response.json({ pairingSupported: true })
    expect(url).toBe('/api/workhub/agents')
    const body = JSON.parse(String(init?.body))
    if (body.action === 'preparePair') return preparePair.promise
    if (body.action === 'revoke') return revoke.promise
    expect(body.action).toBe('list')
    expect(body.limit).toBe(100)
    const response = deferredResponse()
    pages.push({ offset: body.offset, signal: init?.signal ?? undefined, response })
    return response.promise
  })
  vi.stubGlobal('fetch', fetch)
  return { pages, preparePair, revoke, fetch }
}

const refreshButton = () => screen.getByRole('button', { name: /刷新列表|刷新中/ })
const active = {
  id: 'existing',
  name: '原接入',
  status: 'active',
  capabilities: ['todo:read'],
  pairedAt: 1,
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('首屏可刷新，过时的 HTTP 错误不会覆盖列表或中断会话', async () => {
  const { pages } = mockRequests()
  const authFault = vi.fn()
  window.addEventListener('workhub:auth-fault', authFault)
  try {
    render(<AgentAccessPanel />)
    fireEvent.click(refreshButton())
    expect(pages.map((page) => page.offset)).toEqual([0, 0])
    expect(pages[0].signal?.aborted).toBe(true)

    await pages[1].response.reply({ items: [active], truncated: true, nextOffset: 100 })
    await pages[0].response.reply({ error: '旧列表读取失败' }, 500)
    expect(screen.getByText('原接入 · 已兑换 · 授权有效')).toBeTruthy()
    expect(screen.getByRole('button', { name: '加载更早的接入记录' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(authFault).not.toHaveBeenCalled()
  } finally {
    window.removeEventListener('workhub:auth-fault', authFault)
  }
})

it('撤销后的首页刷新作废旧分页与其后续偏移', async () => {
  const { pages, revoke, fetch } = mockRequests()
  render(<AgentAccessPanel />)
  await pages[0].response.reply({ items: [active], truncated: true, nextOffset: 100 })

  fireEvent.click(screen.getByRole('button', { name: '加载更早的接入记录' }))
  const earlier = { ...active, id: 'earlier', name: '更早接入' }
  await pages[1].response.reply({ items: [active, earlier], truncated: true, nextOffset: 200 })
  expect(screen.getAllByText('原接入 · 已兑换 · 授权有效')).toHaveLength(1)
  expect(screen.getByText('更早接入 · 已兑换 · 授权有效')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: '加载更早的接入记录' }))
  fireEvent.click(screen.getAllByRole('button', { name: '撤销此接入' })[0])
  expect(fetch).toHaveBeenCalledWith(
    '/api/workhub/agents',
    expect.objectContaining({
      body: JSON.stringify({ action: 'revoke', id: active.id }),
    }),
  )
  await revoke.reply({ revoked: true, id: active.id })
  expect(pages.map((page) => page.offset)).toEqual([0, 100, 200, 0])
  expect(pages[2].signal?.aborted).toBe(true)
  expect(screen.getByText('原接入 · 已撤销')).toBeTruthy()

  await pages[3].response.reply({
    items: [{ ...active, status: 'revoked' }],
    truncated: false,
    nextOffset: null,
  })
  await pages[2].response.reply({
    items: [{ ...active, id: 'old', name: '滞后的旧分页' }],
    truncated: true,
    nextOffset: 300,
  })
  expect(screen.getByText('原接入 · 已撤销')).toBeTruthy()
  expect(screen.queryByText(/滞后的旧分页/)).toBeNull()
  expect(screen.queryByRole('button', { name: '加载更早的接入记录' })).toBeNull()
})

it('只有当前列表响应可以结束正在显示的独立配对码', async () => {
  const { pages, preparePair } = mockRequests()
  render(<AgentAccessPanel />)
  await pages[0].response.reply({ items: [], truncated: false, nextOffset: null })
  fireEvent.change(screen.getByRole('textbox', { name: '接入名称' }), {
    target: { value: '测试配对' },
  })
  const generate = screen.getByRole('button', { name: '生成一次性配对码' }) as HTMLButtonElement
  await waitFor(() => expect(generate.disabled).toBe(false))
  fireEvent.click(generate)
  const pending = {
    id: 'new',
    name: '测试配对',
    status: 'pending',
    capabilities: ['todo:read'],
    pairedAt: 0,
  }
  await preparePair.reply({
    id: pending.id,
    code: 'SYNTHETIC-PAIR-CODE',
    expiresAt: Date.now() + 600_000,
  })
  await pages[1].response.reply({ items: [pending], truncated: false, nextOffset: null })
  expect(screen.getByRole('textbox', { name: '一次性配对码' })).toBeTruthy()

  fireEvent.click(refreshButton())
  fireEvent.click(refreshButton())
  expect(pages).toHaveLength(4)
  const redeemed = { ...pending, status: 'active', pairedAt: 1 }
  await pages[3].response.reply({ items: [pending], truncated: false, nextOffset: null })
  await pages[2].response.reply({ items: [redeemed], truncated: false, nextOffset: null })
  expect(screen.getByRole('textbox', { name: '一次性配对码' })).toBeTruthy()

  fireEvent.click(refreshButton())
  await pages[4].response.reply({ items: [redeemed], truncated: false, nextOffset: null })
  expect(screen.queryByRole('textbox', { name: '一次性配对码' })).toBeNull()
  expect(screen.getByText(/服务器已记录短码兑换/)).toBeTruthy()
})

it('可见页面等待兑换时自动收起用过的短码，之后停止刷新', async () => {
  const { pages, preparePair } = mockRequests()
  render(<AgentAccessPanel />)
  await pages[0].response.reply({ items: [], truncated: false, nextOffset: null })
  fireEvent.change(screen.getByRole('textbox', { name: '接入名称' }), {
    target: { value: '等待兑换' },
  })
  const generate = screen.getByRole('button', { name: '生成一次性配对码' }) as HTMLButtonElement
  await waitFor(() => expect(generate.disabled).toBe(false))
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  fireEvent.click(generate)
  await preparePair.reply({ id: active.id, code: 'SYNTHETIC', expiresAt: Date.now() + 600_000 })
  await pages[1].response.reply({ items: [{ ...active, status: 'pending', pairedAt: 0 }], truncated: false })
  expect(screen.getByRole('textbox', { name: '一次性配对码' })).toBeTruthy()
  await act(() => vi.advanceTimersByTimeAsync(5000))
  await pages[2].response.reply({ items: [active], truncated: false })
  expect(screen.queryByRole('textbox', { name: '一次性配对码' })).toBeNull()
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(pages).toHaveLength(3)
})
