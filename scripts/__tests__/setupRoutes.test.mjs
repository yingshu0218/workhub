/**
 * 首启自助注册的行为锁（2026-11-01）
 *
 * 锁五条判据（都是「错了会静默出事」的那类）：
 *  1. 空库 → 能建出账号；username 只作展示，登录走 `<用户名>@workhub.local` 邮箱映射；
 *  2. 非空库 → 409「已完成初始化」，且**不发**创建请求（空库判据是唯一的开关）；
 *  3. 弱密码 → 400 且一次 PB 请求都不发（在校验层拦住，不靠服务端兜）；
 *  4. PB 的 400 原话必须透传（重复用户名若被吞成「创建失败」，用户不知道改什么）；
 *  5. 补 username 展示字段失败时，建号必须继续，且请求体不能再带 username（老库带上去会 400）；
 *     同时锁住「不再改 identityFields」—— 0.40 上加 username 必被拒。
 */
import { describe, expect, it, vi } from 'vitest'
import { createSetupService, parseSetupInput } from '../setupRoutes.mjs'

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function stubPb(overrides = {}) {
  const {
    totalItems = 0,
    hasUsernameField = true,
    addUsernameFieldStatus = 200,
    createStatus = 200,
    createBody = { id: 'u1' },
  } = overrides
  const calls = []
  // 建成账号后库就不再是空的 —— 状态必须跟着变，否则「自关闭」这条判据测不出来
  let created = 0
  const fetchImpl = async (url, init = {}) => {
    const u = String(url)
    const method = (init.method || 'GET').toUpperCase()
    calls.push({ url: u, method, body: init.body ? JSON.parse(String(init.body)) : undefined })

    if (u.endsWith('/api/collections/_superusers/auth-with-password')) {
      return jsonResponse(200, { token: 'su-token' })
    }
    if (u.includes('/api/collections/users/records?perPage=1')) {
      return jsonResponse(200, { totalItems: totalItems + created, items: [] })
    }
    if (u.endsWith('/api/workhub/initialize') && method === 'POST') {
      if (totalItems + created > 0) return jsonResponse(409, { error: '已完成初始化' })
      if (createStatus < 300) created += 1
      return jsonResponse(createStatus, createBody)
    }
    if (u.endsWith('/api/collections/users') && method === 'PATCH') {
      // 现在唯一会发的 PATCH 是「补 username 展示字段」，不再碰 passwordAuth
      return jsonResponse(addUsernameFieldStatus, { message: 'Failed to update collection.' })
    }
    if (u.endsWith('/api/collections/users')) {
      return jsonResponse(200, {
        fields: hasUsernameField ? [{ name: 'email' }, { name: 'username' }] : [{ name: 'email' }],
        passwordAuth: { enabled: true, identityFields: ['email'] },
      })
    }
    return jsonResponse(404, {})
  }
  return { fetchImpl, calls, service: createSetupService({
    pbBase: 'http://127.0.0.1:8090',
    superuser: 'root@example.com',
    superuserPassword: 'su-password',
    fetchImpl,
  }) }
}

describe('setupRoutes.parseSetupInput', () => {
  it('用户名 3–32 位、密码 ≥8 位', () => {
    expect(parseSetupInput({ identity: 'ab', password: 'password1' }).error).toMatch(/3–32/)
    expect(parseSetupInput({ identity: 'a'.repeat(33), password: 'password1' }).error).toMatch(/3–32/)
    expect(parseSetupInput({ identity: 'alice', password: '1234567' }).error).toMatch(/至少 8 位/)
  })

  it('带 @ 的串不进 username（PB 的 username pattern 不接受 @，否则建号即 400）', () => {
    expect(parseSetupInput({ identity: 'alice@example.com', password: 'password1' }).error).toMatch(/只能用/)
  })

  it('没给邮箱时合成占位邮箱（PB auth 集合 email 必填）', () => {
    expect(parseSetupInput({ identity: 'alice', password: 'password1' })).toEqual({
      identity: 'alice',
      password: 'password1',
      email: 'alice@workhub.local',
      workspaceName: '个人空间',
    })
  })

  it('大写用户名：占位邮箱归一化小写，username 保留原样', () => {
    // PB 0.40 不归一化邮箱大小写；登录端 toIdentity 也按小写映射，两边必须一致，
    // 否则「注册 Alice、登录 alice」会认证失败（2026-11-02 真机实测）。
    expect(parseSetupInput({ identity: 'Alice', password: 'password1' })).toEqual({
      identity: 'Alice',
      password: 'password1',
      email: 'alice@workhub.local',
      workspaceName: '个人空间',
    })
  })

  it('工作空间名：用户填的照收，去首尾空白', () => {
    expect(parseSetupInput({ identity: 'alice', password: 'password1', workspaceName: '  青枫工作室  ' })).toMatchObject({
      workspaceName: '青枫工作室',
    })
  })

  it('工作空间名超长：400，不触达 PB（超长串会一路写进文本列，事后改名还要再校验）', () => {
    expect(parseSetupInput({ identity: 'alice', password: 'password1', workspaceName: 'a'.repeat(41) }).error).toMatch(/最多 40 位/)
    expect(parseSetupInput({ identity: 'alice', password: 'password1', workspaceName: 'a'.repeat(40) }).error).toBeUndefined()
  })

  it('工作空间名缺省/纯空白：回落默认名，不阻断首启（老前端不带该字段）', () => {
    expect(parseSetupInput({ identity: 'alice', password: 'password1' }).workspaceName).toBe('个人空间')
    expect(parseSetupInput({ identity: 'alice', password: 'password1', workspaceName: '   ' }).workspaceName).toBe('个人空间')
  })

  it('默认工作空间常量与客户端同值（Node 侧 ESM 不能 import TS，只能靠这条断言盯住漂移）', async () => {
    const { DEFAULT_WORKSPACE_ID, DEFAULT_WORKSPACE_NAME } = await import('../setupRoutes.mjs')
    const { DEFAULT_WORKSPACE_ID: clientId } = await import('@/storage/workspace')
    const { DEFAULT_WORKSPACE_NAME: clientName } = await import('@/modules/identity')
    expect(DEFAULT_WORKSPACE_ID).toBe(clientId)
    expect(DEFAULT_WORKSPACE_NAME).toBe(clientName)
  })
})

describe('setupRoutes.createUser', () => {
  it('空库：用超管凭据建号，username 与 identity 一致', async () => {
    const { service, calls } = stubPb()
    const result = await service.createUser({ identity: 'alice', password: 'password1' })

    expect(result).toEqual({ status: 200, body: { ok: true } })
    const created = calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/workhub/initialize'))
    expect(created?.body).toMatchObject({
      identity: 'alice',
      email: 'alice@workhub.local',
      password: 'password1',
      workspaceName: '个人空间',
    })
    // 登录标识始终只有 email：任何请求都不许再写 passwordAuth（0.40 加 username 必被拒）
    expect(calls.some((c) => c.body?.passwordAuth)).toBe(false)
  })

  it('工作空间名随建号一起下发给 initialize（服务端同事务落 ws-main，不走第二次请求）', async () => {
    const { service, calls } = stubPb()
    await service.createUser({ identity: 'alice', password: 'password1', workspaceName: '青枫工作室' })

    const created = calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/workhub/initialize'))
    expect(created?.body?.workspaceName).toBe('青枫工作室')
    // 刻意只发一次 initialize：工作空间必须与账号同事务创建，分两次会留下「有账号没工作空间」的半成品库
    expect(calls.filter((c) => c.url.endsWith('/api/workhub/initialize'))).toHaveLength(1)
    expect(calls.some((c) => c.url.includes('/api/collections/workspaces'))).toBe(false)
  })

  it('初始化交给 PB 事务，不在 Node 里先计数再创建或改 schema', async () => {
    const { service, calls } = stubPb()
    expect((await service.createUser({identity:'alice',password:'password1'})).status).toBe(200)
    expect(calls.some(c=>c.method==='PATCH'||c.url.includes('users/records'))).toBe(false)
  })

  it('非空库：409，且不发创建请求', async () => {
    const { service, calls } = stubPb({ totalItems: 2 })
    const result = await service.createUser({ identity: 'alice', password: 'password1' })

    expect(result).toEqual({ status: 409, body: { error: '已完成初始化' } })
    expect(calls.filter(c=>c.url.endsWith('/api/workhub/initialize'))).toHaveLength(1)
  })

  it('弱密码：400，且一次 PB 请求都不发', async () => {
    const { service, calls } = stubPb()
    const result = await service.createUser({ identity: 'alice', password: '1234567' })

    expect(result.status).toBe(400)
    expect(result.body.error).toMatch(/至少 8 位/)
    expect(calls).toHaveLength(0)
  })

  it('重复用户名：透传 PB 的原始 message，不吞成「创建失败」', async () => {
    const { service } = stubPb({
      createStatus: 400,
      createBody: {
        message: 'Failed to create record.',
        data: { username: { message: 'The username is invalid or already in use.' } },
      },
    })
    const result = await service.createUser({ identity: 'alice', password: 'password1' })

    expect(result.status).toBe(400)
    expect(result.body.error).toContain('Failed to create record.')
    expect(result.body.error).toContain('already in use')
  })

  it('建号成功后回调一次（serve.mjs 用它写「密码已自定义」标记）', async () => {
    const onUserCreated = vi.fn()
    const { fetchImpl, calls } = stubPb()
    const service = createSetupService({
      pbBase: 'http://127.0.0.1:8090',
      superuser: 'root@example.com',
      superuserPassword: 'su-password',
      fetchImpl,
      onUserCreated,
    })
    await service.createUser({ identity: 'alice', password: 'password1' })
    await service.createUser({ identity: 'bob', password: 'password1' })

    // 第二次是 409（库已非空），不能再写标记 —— 只有建成账号那次算数
    expect(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/workhub/initialize'))).toHaveLength(2)
    expect(onUserCreated).toHaveBeenCalledTimes(1)
  })

  it('没配超管凭据：503 + 明确原因（不是静默不可用）', async () => {
    const service = createSetupService({ pbBase: 'http://127.0.0.1:8090', fetchImpl: async () => jsonResponse(200, {}) })
    const result = await service.createUser({ identity: 'alice', password: 'password1' })

    expect(result.status).toBe(503)
    expect(result.body.error).toMatch(/PB_SUPERUSER/)
  })
})

describe('setupRoutes.handleRequest', () => {
  it('GET /setup/status → needsSetup 由「users 是否为空」决定', async () => {
    const { service } = stubPb({ totalItems: 0 })
    const res = {
      statusCode: 0,
      payload: null,
      writeHead(code) {
        this.statusCode = code
        return this
      },
      end(text) {
        this.payload = JSON.parse(text)
      },
    }
    const handled = service.handleRequest({ url: '/setup/status', method: 'GET' }, res)

    expect(handled).toBe(true)
    // 处理是异步的（要查 PB），等一轮微任务
    await vi.waitFor(() => expect(res.payload).toEqual({ needsSetup: true }))
    expect(res.statusCode).toBe(200)
  })

  it('非 /setup 路径不接管（交回 relay / 静态站）', () => {
    const { service } = stubPb()
    expect(service.handleRequest({ url: '/relay/auth-status', method: 'GET' }, {})).toBe(false)
  })
})
