import { describe, expect, it, vi } from 'vitest'
import { createPocketBaseAdapter } from '@/storage/pocketbase'
import { stagePlan } from '@/storage/commandPlan'

/**
 * PocketBaseAdapter 单测（agentOps 服务端化 P2，只读）
 *
 * mock fetch 验证协议语义：分页拉全、localId 映射、pb 元数据剥除、json 双重编码还原、
 * 软删真值统一、401 重登一次、get 按 localId 过滤、写原语拒绝（P2 只读边界）。
 */

/** 可编程 fetch stub：按路径前缀分发响应 */
function makeFetch(routes: {
  auth?: { status: number; body?: unknown }
  list?: (url: URL) => { status: number; body: unknown }
}) {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push({ url: url.toString(), init })
    if (url.pathname.endsWith('/auth-with-password')) {
      const r = routes.auth ?? { status: 200, body: { token: 'tok-1' } }
      return new Response(JSON.stringify(r.body ?? {}), { status: r.status })
    }
    const list = routes.list
    if (list) {
      const r = list(url)
      return new Response(JSON.stringify(r.body), { status: r.status })
    }
    return new Response('{}', { status: 200 })
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

const adapterOf = (fetchImpl: typeof fetch) =>
  createPocketBaseAdapter({
    baseUrl: 'http://127.0.0.1:9999',
    account: 'u',
    password: 'p',
    fetchImpl,
  })

describe('PocketBaseAdapter（服务端只读）', () => {
  it('list：分页拉全 + localId 映射 + pb 元数据剥除 + json 双重编码还原', async () => {
    const { fetchImpl, calls } = makeFetch({
      list: (url) => ({
        status: 200,
        body:
          url.searchParams.get('page') === '1'
            ? {
                page: 1,
                totalPages: 2,
                items: [
                  {
                    id: 'pbhash1',
                    localId: 'ws-main:cus:aaa',
                    name: '甲',
                    company: '甲公司',
                    tags: '["重点","老客户"]',
                    relations: '[{"targetId":"b","label":"合作"}]',
                    updatedAt: 100,
                    rev: 3,
                    deleted: 0,
                    server_received_at: 'x',
                    collectionId: 'c1',
                    collectionName: 'customers',
                  },
                ],
              }
            : {
                page: 2,
                totalPages: 2,
                items: [
                  { id: 'pbhash2', localId: 'ws-main:cus:bbb', name: '乙', updatedAt: 200, rev: 1, deleted: '1' },
                ],
              },
      }),
    })
    const adapter = adapterOf(fetchImpl)
    const rows = (await adapter.list('customers')) as unknown as Array<
      Record<string, unknown> & { deleted: number; rev: number; updatedAt: number }
    >
    // 分页拉全（2 页）
    expect(rows).toHaveLength(2)
    // id = localId 映射；pb 系统字段剥除
    expect(rows[0]!.id).toBe('ws-main:cus:aaa')
    expect(rows[0]).not.toHaveProperty('collectionId')
    expect(rows[0]).not.toHaveProperty('server_received_at')
    expect(rows[0]).not.toHaveProperty('localId')
    // json 双重编码还原（字符串 → 数组）
    expect(rows[0]!.tags).toEqual(['重点', '老客户'])
    expect(rows[0]!.relations).toEqual([{ targetId: 'b', label: '合作' }])
    // SyncMeta 透传
    expect(rows[0]!.rev).toBe(3)
    expect(rows[0]!.updatedAt).toBe(100)
    // 软删真值统一（'1' → 1）
    expect(rows[1]!.deleted).toBe(1)
    // 集合名映射（moduleConfigs → module_configs）
    await adapter.list('moduleConfigs')
    expect(calls.some((c) => c.url.includes('/api/collections/module_configs/records'))).toBe(true)
  })

  it('get：按 localId 精确过滤（业务 id 含冒号时 filter 值经转义）', async () => {
    const { fetchImpl, calls } = makeFetch({
      list: () => ({
        status: 200,
        body: { page: 1, totalPages: 1, items: [{ id: 'h1', localId: "ws-main:cus:o'x", name: '引号' }] },
      }),
    })
    const rows = (await adapterOf(fetchImpl).get('customers', "ws-main:cus:o'x")) as
      | Record<string, unknown>
      | undefined
    expect(rows!.name).toBe('引号')
    // filter 里的单引号被转义（URLSearchParams 编码后仍应包含转义形态）
    expect(
      calls.some((c) => decodeURIComponent(c.url).includes("localId='ws-main:cus:o\\'x'")),
    ).toBe(true)
  })

  it('401 自动重登一次重试（token 过期不炸）', async () => {
    let authCount = 0
    let listCount = 0
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/auth-with-password')) {
        authCount++
        return new Response(JSON.stringify({ token: `tok-${authCount}` }), { status: 200 })
      }
      listCount++
      if (listCount === 1) return new Response('expired', { status: 401 })
      return new Response(JSON.stringify({ page: 1, totalPages: 1, items: [] }), { status: 200 })
    }) as unknown as typeof fetch
    const rows = await adapterOf(fetchImpl).list('todos')
    expect(rows).toEqual([])
    expect(authCount).toBe(2)
  })

  it('写路径只提交业务命令，不再逐条 HTTP 写集合', async () => {
    const calls: string[] = []
    let command: Record<string, unknown> | undefined
    const fetchImpl = (async (input, init) => {
      const url = String(input); calls.push(url)
      if (url.endsWith('/auth-with-password')) return Response.json({ token: 'tok' })
      if (url.endsWith('/api/workhub/state')) return Response.json({generation:'g1'})
      if (url.endsWith('/api/workhub/commands')) { command = JSON.parse(String(init?.body)); return Response.json({operationId:'op',changes:[]}) }
      return Response.json({items:[],totalPages:1})
    }) as typeof fetch
    await adapterOf(fetchImpl).transaction(['customers','syncQueue'],async tx=>{
      await tx.put('customers',{id:'new',name:'新建'} as never)
      await tx.put('customers',{id:'new2',name:'第二条'} as never)
    })
    expect(command?.writes).toHaveLength(2)
    expect(calls.filter(u=>u.endsWith('/api/workhub/commands'))).toHaveLength(1)
    expect(calls.some(u=>u.endsWith('/records'))).toBe(false)
  })

  it('鉴权失败抛可操作错误（凭据错 → 明确提示，不静默空结果）', async () => {
    const { fetchImpl } = makeFetch({ auth: { status: 400 } })
    await expect(adapterOf(fetchImpl).list('customers')).rejects.toThrow(/鉴权失败/)
  })

  it('匿名读：不配置凭据时不打鉴权端点，直接带空头请求（公开读规则场景）', async () => {
    const { fetchImpl, calls } = makeFetch({
      list: () => ({
        status: 200,
        body: { page: 1, totalPages: 1, items: [{ id: 'h1', localId: 'ws-main:ldg:1', name: '账本' }] },
      }),
    })
    const adapter = createPocketBaseAdapter({
      baseUrl: 'http://127.0.0.1:9999',
      fetchImpl,
    })
    const rows = await adapter.list('ledgers')
    expect(rows).toHaveLength(1)
    // 零鉴权请求：全程未触 auth-with-password
    expect(calls.every((c) => !c.url.includes('auth-with-password'))).toBe(true)
  })

  it('匿名读被 401 拒：可操作错误指向「读规则未公开，需配凭据」', async () => {
    const { fetchImpl } = makeFetch({
      list: () => ({ status: 401, body: {} }),
    })
    const adapter = createPocketBaseAdapter({ baseUrl: 'http://127.0.0.1:9999', fetchImpl })
    await expect(adapter.list('customers')).rejects.toThrow(/未公开/)
  })

  it('Agent key 遇 401 不登录、不带 owner token，也不重试', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const token = vi.fn(() => 'owner-session-token')
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return Response.json({ error: 'invalid agent key' }, { status: 401 })
    }) as unknown as typeof fetch
    const adapter = createPocketBaseAdapter({
      baseUrl: 'http://127.0.0.1:9999',
      account: 'owner@example.test',
      password: 'old-owner-password',
      token,
      agentKey: 'wh_synthetic_agent_key',
      fetchImpl,
    })

    await expect(adapter.transport.generation()).rejects.toThrow(/不会以拥有者身份重试/)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toMatch(/\/api\/workhub\/state$/)
    const headers = new Headers(calls[0]!.init?.headers)
    expect(headers.get('X-Workhub-Agent-Key')).toBe('wh_synthetic_agent_key')
    expect(headers.has('Authorization')).toBe(false)
    expect(calls.some((call) => call.url.endsWith('/auth-with-password'))).toBe(false)
    expect(token).not.toHaveBeenCalled()
  })

  it('Agent key 只经有界 scoped 路由读授权记录，不访问 PocketBase records 镜像', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return Response.json({ items: [{ id: 'cus-1', name: '合成联系人', tags: ['测试'], rev: 2, deleted: 0 }] })
    }) as unknown as typeof fetch
    const adapter = createPocketBaseAdapter({
      baseUrl: 'http://127.0.0.1:9999', agentKey: 'wh_synthetic_agent_key', fetchImpl,
    })
    const rows = await adapter.list('customers') as unknown as Array<Record<string, unknown>>

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 'cus-1', name: '合成联系人', tags: ['测试'], rev: 2 })
    expect(new URL(calls[0]!.url).pathname).toBe('/api/workhub/scoped')
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ table: 'customers', scope: { where: { deleted: 0 } } })
    expect(new Headers(calls[0]!.init?.headers).get('X-Workhub-Agent-Key')).toBe('wh_synthetic_agent_key')
    expect(calls.every((call) => !call.url.includes('/api/collections/customers/records'))).toBe(true)
  })

  it('note:read 可按限定成员范围读取笔记文件夹链接，不要求 link:read', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return Response.json({ items: [{ id: 'membership-1', fromType: 'notes', toType: 'noteFolders', kind: 'member', deleted: 0 }] })
    }) as unknown as typeof fetch
    const adapter = createPocketBaseAdapter({
      baseUrl: 'http://127.0.0.1:9999',
      agentKey: 'wh_synthetic_agent_key',
      agentCapabilities: ['note:read'],
      fetchImpl,
    })

    await adapter.list('links')

    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      table: 'links',
      scope: { where: { deleted: 0, fromType: 'notes', toType: 'noteFolders', kind: 'member' } },
    })
  })

  it('关系复活计划只按精确 ID 查墓碑，用版本读取替代集合扫描', async () => {
    const calls: unknown[] = []
    const fetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const call = JSON.parse(String(init?.body))
      calls.push(call)
      const id = call.scope.ids?.[0]
      return Response.json({ items: id === 'lk-history' && call.scope.where.deleted === undefined
        ? [{ id, kind: 'relation', deleted: 1, rev: 8 }]
        : [] })
    }) as unknown as typeof fetch
    const adapter = createPocketBaseAdapter({
      baseUrl: 'http://127.0.0.1:9999', agentKey: 'wh_synthetic_agent_key',
      agentCapabilities: ['link:read', 'link:write'], readLinkTombstones: true, fetchImpl,
    })
    const plan = stagePlan(adapter)
    expect(await plan.tx.get('links', 'lk-history')).toMatchObject({ deleted: 1, rev: 8 })
    expect(plan.command('generation', 'request_restore_link')).toMatchObject({
      reads: [{ table: 'links', id: 'lk-history', rev: 8 }], scans: [],
    })
    await adapter.list('links')
    await adapter.get('customers', 'fixture-contact')
    expect(calls).toEqual([
      { table: 'links', scope: { where: {}, ids: ['lk-history'] } },
      { table: 'links', scope: { where: { deleted: 0 } } },
      { table: 'customers', scope: { where: { deleted: 0 }, ids: ['fixture-contact'] } },
    ])
  })

  it('Agent scoped list 超过 1000 条时拒绝，不截断成镜像', async () => {
    const fetchImpl = (async () => Response.json({ items: Array.from({ length: 1001 }, (_, i) => ({ id: `cus-${i}` })) })) as typeof fetch
    const adapter = createPocketBaseAdapter({ baseUrl: 'http://127.0.0.1:9999', agentKey: 'wh_synthetic_agent_key', fetchImpl })
    await expect(adapter.list('customers')).rejects.toThrow(/超过一千条/)
  })
})
