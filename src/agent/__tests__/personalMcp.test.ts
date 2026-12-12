import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createRelay } from '@relay/server.mjs'
import { setEventInterceptor } from '@/shared/eventBus'
import { resetStorageAdapter } from '@/storage'
import * as core from '@/commands/core'
import * as personal from '@/commands/personal'
import { initServerExecutor, serverToolsList } from '../serverReads'
import { NodeWebSocket } from './e2e.harness'

const generation = 'test-generation'
const shared = 'fixture-shared'
const domains = { read: true, todo: true, fin: true, crm: true, project: true, note: true, link: true, attachment: true, habit: true }
const issued = new Map([
  ['todo-reader', ['todo:read']],
  ['activity-writer', ['activity:read', 'activity:write']],
  ['other-writer', ['activity:read', 'activity:write']],
  ['note-reader', ['note:read']],
  ['source-reader', ['source:read']],
  ['all-domains', [...new Set([...Object.values(core.TABLE_DOMAIN), 'source'])].flatMap(domain => [domain + ':read', domain + ':write'])],
])
const operations = new Map<string, {
  id: string; clientId: string; kind: string; status: string; planFingerprint: string
  receipt?: Record<string, unknown>
}>()
const requests: Array<{ path: string; actor: string | null; ownerAuthorization: boolean }> = []
let receiptsWritten = 0

function pbModule<T>(filename: string, deps: Record<string, unknown>, globals: Record<string, unknown> = {}) {
  const exports = {}
  runInNewContext(readFileSync(new URL('../../../pb_setup/pb_hooks/' + filename, import.meta.url), 'utf8'), {
    exports, __hooks: '', require: (path: string) => deps[path], ...globals,
  })
  return exports as T
}

type Json = Record<string, unknown>
type PbRequest = {
  requestInfo(): { body: Json }; request: { header: Headers }
  json(status: number, body: unknown): Response
}
const authorization = pbModule<{ receipt: (actor: { capabilities: string[] }, value: unknown) => Json }>(
  'personal-auth.js', { '/command-core.js': core },
)
const hook = pbModule<{ commit: (e: PbRequest) => Response }>('personal.js', {
  '/personal-core.js': personal,
  '/personal-auth.js': {
    ...authorization,
    principal: (_: unknown, e: PbRequest) => {
      const key = e.request.header.get('X-Workhub-Agent-Key') ?? ''
      const capabilities = issued.get(key)
      if (!capabilities) throw new Error('UNAUTHORIZED')
      return { owner: 'fixture-owner', clientId: key, capabilities }
    },
  },
  '/command-core.js': core,
  '/commands.js': {
    json: (body: unknown) => body,
    stateOf: () => ({ getString: () => generation }),
    op: (_app: unknown, _owner: string, requestId: string) => {
      const row = operations.get(requestId)
      if (!row) return undefined
      return {
        id: row.id,
        getString: (field: string) => field === 'generation' ? generation : String(row[field as keyof typeof row] ?? ''),
        get: (field: string) => field === 'plan' ? (row.status === 'cancelled' ? null : requestId) : row.receipt,
      }
    },
    apply: (_app: unknown, _e: PbRequest, requestId: string) => {
      const row = operations.get(requestId)!
      const receipt = {
        requestId, generation, operationId: row.id,
        changes: [
          { table: 'activities', id: 'a', row: { id: 'a', title: '合成记录', summary: '长'.repeat(800), sourceText: 'private' } },
          { table: 'notes', id: 'n', row: { id: 'n', markdown: 'hidden' } },
        ],
      }
      row.status = 'committed'
      row.receipt = receipt
      receiptsWritten++
      return receipt
    },
    error: (e: PbRequest, error: Error) => e.json(400, { error: error.message }),
  },
}, { $app: { runInTransaction: (run: (app: unknown) => void) => run({}) } })

const reply = (status: number, value: unknown) => new Response(JSON.stringify(value), { status })
const fetchHttp = fetch
let base: string
let relay: ReturnType<typeof createRelay>
let server: ReturnType<typeof createServer>
beforeAll(async () => {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname.replace('/api/workhub/', '')
    const header = new Headers(init?.headers)
    const body = JSON.parse(String(init?.body)) as Json
    const actor = header.get('X-Workhub-Agent-Key')
    requests.push({ path, actor, ownerAuthorization: header.has('Authorization') })
    if (path === 'agents/verify') {
      if (body.kind === 'shared-transition') return reply(200, { clientId: 'shared-transition', capabilities: ['*'] })
      const key = String(body.token)
      const capabilities = issued.get(key)
      return capabilities ? reply(200, { clientId: key, capabilities, agentDomains: domains }) : reply(401, {})
    }
    if (path === 'personal/preview') {
      const id = String(body.requestId)
      const planFingerprint = 'fingerprint-' + id
      operations.set(id, { id: 'preview-' + id, clientId: actor!, kind: String(body.kind), status: 'awaiting_confirmation', planFingerprint })
      return reply(200, { preview: true, previewId: 'preview-' + id, risk: body.kind === 'capture' ? 'medium' : 'high', planFingerprint })
    }
    if (path === 'personal/commit') {
      // PB 的 Go HTTP header 缺值时返回空字符串，commit 路径按同一条件读取。
      return hook.commit({ requestInfo: () => ({ body }), request: { header }, json: reply })
    }
    return reply(403, { error: 'FORBIDDEN: operation' })
  })
  const executor = initServerExecutor({ pb: { baseUrl: 'http://fixture.invalid', account: 'unused', password: 'unused' }, domains })
  relay = createRelay({ token: shared, serverExecutor: executor, autoIssueConfirm: true })
  server = createServer((req, res) => { if (!relay.handleHttp(req, res)) res.writeHead(404).end() })
  server.on('upgrade', (req, socket, head) => relay.handleUpgrade(req, socket, head))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
})
afterAll(async () => {
  vi.unstubAllGlobals()
  setEventInterceptor(null)
  resetStorageAdapter()
  relay.close()
  await new Promise<void>(resolve => server.close(() => resolve()))
})

const message = (method: string, params = {}) => ({ jsonrpc: '2.0', id: 1, method, params })
function post(token: string, body: unknown, suffix = '') {
  return fetchHttp(base + '/relay/mcp' + suffix, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}
type ListedTool = {
  name: string; description: string; inputSchema: Json
  annotations: { risk: string; domain: string; readOnlyHint?: boolean }
}
async function list(token: string): Promise<ListedTool[]> {
  const response = await post(token, message('tools/list'))
  expect(response.status).toBe(200)
  return (await response.json()).result.tools
}
async function call<T = Json>(token: string, name: string, args: Json): Promise<{ ok: boolean; data: T; text: string }> {
  const response = await post(token, message('tools/call', { name, arguments: args }))
  const { result } = await response.json()
  const text = result.content[0].text
  return { ok: !result.isError, data: result.isError ? undefined : JSON.parse(text), text }
}

describe('MCP 独立配对发现', () => {
  it('每个 HTTP 请求核验一次，清单按本次 token 筛选且独立客户端不走浏览器', async () => {
    const bridge = new NodeWebSocket(base.replace('http:', 'ws:') + '/relay?role=browser&token=' + shared)
    await bridge.waitOpen()
    const onBridgeMessage = vi.fn()
    bridge.onmessage = onBridgeMessage
    try {
      const before = requests.length
      const [todo, note, empty] = await Promise.all(['todo-reader', 'note-reader', 'source-reader'].map(list))
      expect(requests.slice(before).map(request => request.path)).toEqual(Array(3).fill('agents/verify'))
      expect(todo.map(t => t.name).sort()).toEqual(['get_record', 'query_graph', 'query_tasks', 'resolveEntity', 'search_activities'])
      expect(note.map(t => t.name).sort()).toEqual(['get_record', 'listNoteFolders', 'listNotes', 'query_graph', 'resolveEntity'])
      expect(empty).toEqual([])
      expect((await call('todo-reader', 'resolveEntity', { type: 'ledger', query: '账本' })).text).toContain('FORBIDDEN')
      for (const name of ['listTodos', 'get_activity', 'commit_capture', 'commit_amend', 'commit_undo', 'commit_merge', 'commit_delete', 'commit_purge']) {
        expect((await call('activity-writer', name, {})).ok, name).toBe(false)
      }
      expect(onBridgeMessage).not.toHaveBeenCalled()
    } finally { bridge.close() }
  })

  it('HTTP batch 中 initialize 参数不能把同请求的清单换成其它凭据', async () => {
    const before = requests.length
    const res = await post('todo-reader', [
      message('initialize', { accessToken: 'activity-writer' }),
      { ...message('tools/list'), id: 2 },
    ])
    const data = await res.json()
    expect(data[1].result.tools.some((t: { name: string }) => t.name === 'commit_operation')).toBe(false)
    expect(requests.slice(before)).toHaveLength(1)
  })

  it('常用目录保留预览、确认和恢复入口，完整目录开关逐条生效，不能扩大权限', async () => {
    const compact = await list('all-domains')
    expect(compact).toHaveLength(20)
    const names = compact.map(t => t.name)
    expect(names).toEqual(expect.arrayContaining([
      'resolveEntity', 'get_record', 'query_tasks', 'query_finance', 'get_operation', 'list_operations',
      'confirm_preview', 'commit_operation', 'cancel_operation',
    ]))
    expect(names.filter(n => n.startsWith('preview_'))).toHaveLength(6)
    expect(names).not.toContain('note_createNote')
    const full = { _meta: { 'workhub/catalog': 'full' } }
    const batch = await post('all-domains', [message('tools/list', full), { ...message('tools/list'), id: 2 }])
    const [expanded, normal] = await batch.json()
    expect(expanded.result.tools).toHaveLength(49)
    expect(expanded.result.tools.map((t: ListedTool) => t.name)).toContain('note_createNote')
    expect(normal.result.tools).toEqual(compact)
    for (const key of ['todo-reader', 'note-reader', 'source-reader']) {
      const narrow = await post(key, message('tools/list', full), '?catalog=full')
      const tools = (await narrow.json()).result.tools
      expect(tools).toEqual(await list(key))
      expect(tools.some((t: ListedTool) => t.name === 'confirm_preview')).toBe(false)
    }
  })

  it('配对 HTTP 目录与生成快照逐项一致，写入与取票标记为非只读', async () => {
    const snapshot = JSON.parse(readFileSync(new URL('../../../docs/skills/mcp-tools.json', import.meta.url), 'utf8')) as {
      tools: Array<ListedTool & { events: string[] }>
    }
    const response = await post('all-domains', message('tools/list'), '?catalog=full')
    const runtime: ListedTool[] = (await response.json()).result.tools
    const expected = new Map(snapshot.tools.map(({ events: _events, ...tool }) => [tool.name, tool]))
    expect(runtime).toHaveLength(49)
    expect(runtime.some(t => t.name === 'crm_addRelation')).toBe(false)
    for (const tool of runtime) {
      if (tool.name === 'confirm_preview') expect(tool.annotations.readOnlyHint).toBe(false)
      else expect(tool).toEqual(expected.get(tool.name))
    }
    expect(runtime.find(t => t.name === 'query_tasks')?.annotations.readOnlyHint).toBe(true)
    expect(runtime.find(t => t.name === 'preview_capture')?.annotations.readOnlyHint).toBe(false)
    expect(runtime.find(t => t.name === 'commit_operation')?.annotations.readOnlyHint).toBe(false)
  })

  it('部署交集、操作历史、附件、兼容关系与历史习惯按实际能力发现', () => {
    const visible = (capabilities: string[], agentDomains = domains) =>
      serverToolsList(domains, { agentKey: 'fixture', capabilities, agentDomains }).map(t => t.name)
    expect(visible(['operation:read']).sort()).toEqual(['get_operation', 'list_operations'])
    expect(visible(['habit:read']).sort()).toEqual(['listHabits', 'resolveEntity'])
    expect(visible(['crm:read'])).not.toContain('getCustomer')
    expect(visible(['crm:read', 'link:read'])).toContain('getCustomer')
    const relationWriter = ['crm:read', 'link:read', 'link:write']
    expect(visible(relationWriter).filter(name => ['link_link', 'crm_addRelation'].includes(name))).toEqual(['link_link'])
    expect(visible(relationWriter, { ...domains, link: false })).not.toContain('link_link')
    expect(visible(relationWriter, { ...domains, crm: false })).toContain('link_link')
    expect(visible(['attachment:read', 'attachment:write'])).toEqual(expect.arrayContaining(['get_record', 'query_graph', 'commit_operation', 'preview_delete', 'preview_purge']))
    expect(visible(['attachment:read', 'attachment:write'])).not.toContain('preview_amend')
    const closed = visible(['todo:read', 'todo:write'], { ...domains, todo: false })
    expect(closed).toContain('query_tasks')
    expect(closed).not.toContain('todo_createTodo')
    expect(closed).not.toContain('commit_operation')
    const principal = { agentKey: 'fixture', capabilities: issued.get('all-domains'), agentDomains: domains }
    const writes = serverToolsList({ ...domains, read: false }, principal)
    expect(writes.length).toBeGreaterThan(0)
    expect(writes.length).toBeLessThanOrEqual(19)
    expect(writes.some(t => t.risk !== 'low')).toBe(true)
    expect(writes.some(t => t.domain === 'read')).toBe(false)
    expect(serverToolsList({}, principal, true)).toEqual([])
    const shared = serverToolsList(domains)
    expect(shared).toHaveLength(50)
    expect(shared.some(tool => tool.name === 'crm_addRelation')).toBe(true)
    expect(serverToolsList(domains)[0]).toBe(shared[0])
  })
})

describe('MCP 统一提交的票据和窄权限回执', () => {
  it('公开最高风险，传递实际预览风险，核对响应丢失且严守预览、凭据、世代和取消', async () => {
    const key = 'activity-writer'
    const tools = await list(key)
    expect(tools.find(t => t.name === 'commit_operation')?.annotations.risk).toBe('high')
    expect(tools.map(t => t.name)).toContain('confirm_preview')
    expect(tools.map(t => t.name)).not.toContain('get_operation')
    type Preview = { risk: string; confirmToken?: string; confirmHint: { args: { tool: string; args: Json; planFingerprint: string } } }
    const activity = { activities: [{ key: 'event', title: '合成记录', occurredAt: '2026-11-18', timePrecision: 'date' }] }
    const preview = (requestId: string) => call<Preview>(key, 'preview_capture', { requestId, generation, input: activity })
    let result = await preview('narrow_operation')
    expect(result.data).toMatchObject({ risk: 'medium', confirmHint: { args: { tool: 'commit_operation' } } })
    expect(result.data.confirmToken).toBeUndefined()
    const hint = result.data.confirmHint.args
    expect((await call('other-writer', 'confirm_preview', hint)).ok).toBe(false)
    expect((await call(key, 'confirm_preview', { ...hint, planFingerprint: 'wrong-plan' })).ok).toBe(false)
    expect((await call(key, 'commit_operation', hint.args)).text).toContain('CONFIRMATION_REQUIRED')
    expect(receiptsWritten).toBe(0)

    result = await preview('narrow_operation')
    const ticket = await call(key, 'confirm_preview', result.data.confirmHint.args)
    expect(ticket.ok).toBe(true)
    const withTicket = { ...hint.args, confirmToken: ticket.data.confirmToken }
    const wrongPreview = await call(key, 'commit_operation', { ...withTicket, previewId: 'wrong-preview' })
    expect(wrongPreview.text).toContain('PREVIEW_REQUIRED')
    expect(receiptsWritten).toBe(0)

    const renewed = await preview('narrow_operation')
    const fresh = await call(key, 'confirm_preview', renewed.data.confirmHint.args)
    const committed = await call(key, 'commit_operation', { ...hint.args, confirmToken: fresh.data.confirmToken })
    expect(committed.ok).toBe(true)
    const replay = await call(key, 'commit_operation', hint.args)
    expect(replay.data).toMatchObject({ operationId: committed.data.operationId, result: { committed: true }, changes: [{ table: 'activities', id: 'a' }] })
    expect(JSON.stringify(replay.data)).not.toContain('private')
    expect((await call('other-writer', 'commit_operation', hint.args)).text).toContain('PREVIEW_REQUIRED')
    expect((await call(key, 'commit_operation', { ...hint.args, generation: 'older' })).text).toContain('RECOVERY_REVIEW_REQUIRED')
    expect((await call(key, 'get_operation', { requestId: 'narrow_operation', generation })).ok).toBe(false)
    expect(receiptsWritten).toBe(1)

    const cancelled = await preview('cancelled_operation')
    const cancelTicket = await call(key, 'confirm_preview', cancelled.data.confirmHint.args)
    operations.get('cancelled_operation')!.status = 'cancelled'
    expect((await call(key, 'commit_operation', cancelled.data.confirmHint.args.args)).text).toContain('CANCELLED')
    expect((await call(key, 'commit_operation', { ...cancelled.data.confirmHint.args.args, confirmToken: cancelTicket.data.confirmToken })).text).toContain('CANCELLED')
    expect(receiptsWritten).toBe(1)
    expect(requests.every(request => !request.ownerAuthorization)).toBe(true)
  })
})
