// @vitest-environment jsdom
import { it, expect, vi, afterEach } from 'vitest'
import { act, render, screen, cleanup, fireEvent } from '@testing-library/react'
import 'fake-indexeddb/auto'
vi.mock('@/platform/env', () => ({ isServerFirstWeb: () => true, isTauri: () => true }))
import { AuthGate } from '../AuthGate'
import { clientSession, suspendClientSession } from '@/storage/clientSession'
import { saveAuthSession } from '@/shared/authToken'
import { setEndpoint } from '@/platform/endpoint'
afterEach(() => {
  cleanup()
  suspendClientSession()
  localStorage.clear()
  vi.unstubAllGlobals()
})
it('原生首启先配置站点，所有认证/状态请求都到VPS，成功后才打开业务缓存', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/setup/status')) return Response.json({ needsSetup: false })
      if (url.endsWith('/relay/auth-status'))
        return Response.json({ enabled: true, initialized: true })
      if (url.endsWith('/auth-with-password'))
        return Response.json({ token: 'authenticated', record: { id: 'native-owner' } })
      if (url.endsWith('/client-state'))
        return Response.json({
          owner: 'native-owner',
          generation: 'native-generation',
          schema: 6,
          syncProtocol: 1,
        })
      throw new Error('unexpected ' + url)
    }),
  )
  render(
    <AuthGate>
      <p>VERIFIED PRIVATE VIEW</p>
    </AuthGate>,
  )
  const server = await screen.findByLabelText('VPS HTTPS 地址')
  fireEvent.change(server, { target: { value: 'https://vps.example.test' } })
  fireEvent.click(screen.getByRole('button', { name: '连接并登录' }))
  await screen.findByText('用户名或邮箱')
  fireEvent.change(screen.getByLabelText('用户名或邮箱'), { target: { value: 'owner' } })
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'test password' } })
  fireEvent.click(screen.getByRole('button', { name: '登录' }))
  expect(await screen.findByText('VERIFIED PRIVATE VIEW')).toBeTruthy()
  expect(clientSession()?.owner).toBe('native-owner')
  expect(
    (fetch as ReturnType<typeof vi.fn>).mock.calls.every((args) =>
      String(args[0]).startsWith('https://vps.example.test/'),
    ),
  ).toBe(true)
})
it('原生冷启动离线或认证503不能打开私人旧缓存', async () => {
  setEndpoint('https://vps.example.test')
  saveAuthSession('cached', 'owner', 'native-owner')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('offline')
    }),
  )
  render(
    <AuthGate>
      <p>OLD PRIVATE CACHE</p>
    </AuthGate>,
  )
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(screen.queryByText('OLD PRIVATE CACHE')).toBeNull()
})
it('原生端未填写站点地址时不发任何请求、也不展示登录表单，登录校验无法完成', async () => {
  const fetchFn = vi.fn(async (url: string) => {
    if (url.endsWith('/setup/status')) return Response.json({ needsSetup: false })
    if (url.endsWith('/relay/auth-status'))
      return Response.json({ enabled: true, initialized: true })
    throw new Error('unexpected ' + url)
  })
  vi.stubGlobal('fetch', fetchFn)
  render(
    <AuthGate>
      <p>VERIFIED PRIVATE VIEW</p>
    </AuthGate>,
  )
  const server = await screen.findByLabelText('VPS HTTPS 地址')
  // 地址没配好之前：登录表单和业务界面都不可见，且一个请求都不许发出去
  expect(screen.queryByLabelText('用户名或邮箱')).toBeNull()
  expect(screen.queryByText('VERIFIED PRIVATE VIEW')).toBeNull()
  expect(fetchFn).not.toHaveBeenCalled()

  // 空地址不能放行
  fireEvent.click(screen.getByRole('button', { name: '连接并登录' }))
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(screen.queryByLabelText('用户名或邮箱')).toBeNull()
  expect(fetchFn).not.toHaveBeenCalled()

  // 带路径的不是站点根地址，同样被拒
  fireEvent.change(server, { target: { value: 'https://vps.example.test/sub' } })
  fireEvent.click(screen.getByRole('button', { name: '连接并登录' }))
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(screen.queryByLabelText('用户名或邮箱')).toBeNull()
  expect(fetchFn).not.toHaveBeenCalled()

  // 只有合法的站点根地址才放行到登录页
  fireEvent.change(server, { target: { value: 'https://vps.example.test' } })
  fireEvent.click(screen.getByRole('button', { name: '连接并登录' }))
  expect(await screen.findByLabelText('用户名或邮箱')).toBeTruthy()
  expect(fetchFn).toHaveBeenCalled()
})

it('不可达地址重启后能改回正确站点，原站凭据不跟随切换', async () => {
  setEndpoint('https://old.example.test')
  saveAuthSession('old-session', 'old-owner', 'old-owner')
  const requests = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith('https://old.example.test/')) throw new Error('暂时不可达')
    if (new Headers(init?.headers).get('authorization')) throw new Error('旧站凭据被转发')
    if (url.endsWith('/setup/status')) return Response.json({ needsSetup: false })
    if (url.endsWith('/relay/auth-status')) return Response.json({ enabled: true, initialized: true })
    throw new Error('unexpected ' + url)
  })
  vi.stubGlobal('fetch', requests)
  const gate = <AuthGate>private</AuthGate>
  const first = render(gate)
  await screen.findByText('暂时不可达')
  first.unmount()
  render(gate)
  fireEvent.click(await screen.findByRole('button', { name: '更换服务器' }))
  const field = screen.getByLabelText('VPS HTTPS 地址') as HTMLInputElement
  expect(field.value).toBe('https://old.example.test')
  fireEvent.change(field, { target: { value: 'https://new.example.test' } })
  fireEvent.click(screen.getByRole('button', { name: '连接并登录' }))
  const identity = await screen.findByLabelText('用户名或邮箱')
  expect(requests.mock.calls.filter(([url]) => url.endsWith('new.example.test/setup/status'))).toHaveLength(1)
  expect(clientSession()).toBeUndefined()
  expect(screen.queryByText('private')).toBeNull()
  fireEvent.change(identity, { target: { value: 'unsent' } })
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'unsent' } })
  fireEvent.click(screen.getByRole('button', { name: '更换服务器' }))
  fireEvent.change(screen.getByLabelText('VPS HTTPS 地址'), { target: { value: 'https://other.example.test' } })
  fireEvent.click(screen.getByRole('button', { name: '连接并登录' }))
  expect((await screen.findByLabelText('用户名或邮箱') as HTMLInputElement).value).toBe('')
  expect((screen.getByLabelText('密码') as HTMLInputElement).value).toBe('')
})

it('同步鉴权失败后保持私人页面关闭，手动重试只验证一次', async () => {
  setEndpoint('https://vps.example.test')
  saveAuthSession('test-session', 'owner', 'native-owner')
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith('/setup/status')) return Response.json({ needsSetup: false })
    if (url.endsWith('/relay/auth-status')) return Response.json({ enabled: true, initialized: true })
    if (url.endsWith('/auth-refresh')) return Response.json({ token: 'updated-session' })
    if (url.endsWith('/client-state')) return Response.json({
      owner: 'native-owner', generation: 'native-generation', schema: 6, syncProtocol: 1,
    })
    throw new Error('unexpected ' + url)
  })
  vi.stubGlobal('fetch', fetcher)
  render(<AuthGate>private</AuthGate>)
  await screen.findByText('private')
  fetcher.mockClear()
  await act(async () => {
    window.dispatchEvent(new CustomEvent('workhub:auth-fault', { detail: { status: 500 } }))
  })
  expect(screen.queryByText('private')).toBeNull()
  expect(clientSession()).toBeUndefined()
  expect(fetcher).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  await screen.findByText('private')
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/setup/status'))).toHaveLength(1)
})
