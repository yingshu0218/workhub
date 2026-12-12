// @vitest-environment jsdom
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import 'fake-indexeddb/auto'
const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@/platform/request', () => ({ clientRequest: request }))
import { db } from '@/db/db'
import { activateClientSession, clientSession, suspendClientSession } from '@/storage/clientSession'
import { exportBusinessCopy } from '@/storage/clientExport'
import { applyClientReceipt, publishMirror, MIRROR_CURSOR } from '@/storage/clientMirror'
import { pullClientChanges, startClientSync } from '../clientSync'
let n = 0
beforeEach(() => {
  localStorage.clear()
  request.mockReset()
  activateClientSession('sync-case-' + ++n, 'generation', 6)
})
afterEach(() => vi.useRealTimers())
const row = (id: string, rev: number) => ({ id, name: id, rev, deleted: 0 })
function batch(changes: unknown[] = [], complete = true, nextCursor = 'completed') {
  const s = clientSession()!
  return {
    mode: 'snapshot',
    owner: s.owner,
    generation: s.generation,
    schema: s.schema,
    watermark: 5,
    changes,
    nextCursor,
    complete,
    readCount: changes.length,
  }
}
it('中间页失败不清库、不发布暂存、不推进完成游标', async () => {
  await db.customers.put(row('keep', 3) as never)
  request
    .mockResolvedValueOnce(
      batch([{ table: 'customers', id: 'new', row: row('new', 1) }], false, 'page-1'),
    )
    .mockRejectedValueOnce(new Error('NETWORK_DOWN'))
  await expect(pullClientChanges()).rejects.toThrow('NETWORK_DOWN')
  expect(await db.customers.get('keep')).toBeTruthy()
  expect(await db.customers.get('new')).toBeUndefined()
  expect(await db.meta.get(MIRROR_CURSOR)).toBeUndefined()
  request.mockResolvedValueOnce(batch([{ table: 'customers', id: 'new', row: row('new', 1) }]))
  await pullClientChanges()
  expect(await db.customers.get('keep')).toBeUndefined()
  expect((await db.customers.get('new'))?.rev).toBe(1)
  expect((await db.meta.get(MIRROR_CURSOR))?.value).toBe('completed')
})
it('更高rev、软删和永久清理登记共同阻止旧回执复活', async () => {
  const s = clientSession()!
  await applyClientReceipt({
    generation: s.generation,
    changes: [{ table: 'customers', id: 'a', row: row('a', 3) }],
  })
  await applyClientReceipt({
    generation: s.generation,
    changes: [{ table: 'customers', id: 'a', row: row('a', 2) }],
  })
  expect((await db.customers.get('a'))?.rev).toBe(3)
  await publishMirror(
    [{ table: 'customers', id: 'a', row: { ...row('a', 4), deleted: 1 } }],
    s,
    'c1',
  )
  expect((await db.customers.get('a'))?.deleted).toBe(1)
  await publishMirror([{ table: 'customers', id: 'a', row: null }], s, 'c2')
  await applyClientReceipt({
    generation: s.generation,
    changes: [{ table: 'customers', id: 'a', row: row('a', 99) }],
  })
  expect(await db.customers.get('a')).toBeUndefined()
})
it('空轮询不打断草稿，只有操作水位前进也必须通知待确认列表', async () => {
  const s = clientSession()!,
    changed = vi.fn()
  window.addEventListener('workhub:changed', changed)
  await publishMirror([], s, 'c1')
  expect(changed).toHaveBeenCalledTimes(1)
  await publishMirror([], s, 'c1')
  expect(changed).toHaveBeenCalledTimes(1)
  await db.meta.put({ key: 'query:private', value: { items: [] } })
  await publishMirror([], s, 'c2')
  expect(changed).toHaveBeenCalledTimes(2)
  expect(await db.meta.get('query:private')).toBeUndefined()
  window.removeEventListener('workhub:changed', changed)
})
it('前台恢复触发有界同步，退出后移除所有生命周期和轮询订阅', async () => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  request.mockResolvedValue(batch())
  const stop = startClientSync(100000)
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => expect(db.meta.get(MIRROR_CURSOR)).resolves.toBeTruthy())
  window.dispatchEvent(new Event('workhub:resume'))
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
  await new Promise((r) => setTimeout(r, 20))
  stop()
  const count = request.mock.calls.length
  for (const name of ['workhub:resume', 'pageshow', 'online']) window.dispatchEvent(new Event(name))
  document.dispatchEvent(new Event('visibilitychange'))
  await new Promise((r) => setTimeout(r, 20))
  expect(request).toHaveBeenCalledTimes(count)
})
it('修复快照保留删除登记，已覆盖水位的晚回执不能复活缺失对象', async () => {
  const s = clientSession()!
  await publishMirror(
    [{ table: 'customers', id: 'purged', row: null }],
    s,
    'before',
    false,
    undefined,
    5,
  )
  await publishMirror([], s, 'repaired', true, undefined, 10)
  expect(await db.meta.get('purged:customers/purged')).toBeTruthy()
  await applyClientReceipt({
    generation: s.generation,
    sequence: 4,
    changes: [{ table: 'customers', id: 'purged', row: row('purged', 99) }],
  })
  await applyClientReceipt({
    generation: s.generation,
    sequence: 9,
    changes: [{ table: 'customers', id: 'absent-in-snapshot', row: row('absent-in-snapshot', 1) }],
  })
  expect(await db.customers.get('purged')).toBeUndefined()
  expect(await db.customers.get('absent-in-snapshot')).toBeUndefined()
  await expect(
    applyClientReceipt({
      generation: s.generation,
      changes: [{ table: 'customers', id: 'unknown-receipt', row: row('unknown-receipt', 1) }],
    }),
  ).rejects.toThrow('RECEIPT_WATERMARK_REQUIRED')
  await applyClientReceipt({
    generation: s.generation,
    sequence: 11,
    changes: [{ table: 'customers', id: 'newer', row: row('newer', 1) }],
  })
  expect(await db.customers.get('newer')).toBeTruthy()
})

function holdBatch() {
  let release!: (response: unknown) => void
  const started = new Promise<void>((ready) => {
    request.mockImplementationOnce(() => {
      ready()
      return new Promise((resolve) => { release = resolve })
    })
  })
  return { started, reply: (response: unknown) => release(response) }
}

it('后台增量期间并发重建和导出只补一轮快照，包含本地遗漏且服务器未修改的记录', async () => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  await db.meta.put({ key: MIRROR_CURSOR, value: 'before' })
  const delta = holdBatch()
  const sync = pullClientChanges()
  await delta.started
  const rebuild = pullClientChanges(true)
  const copy = exportBusinessCopy()
  const full = holdBatch()
  delta.reply({ ...batch([], true, 'after-delta'), mode: 'delta' })
  await sync
  await full.started
  expect(request.mock.calls.map(([, body]) => body.mode)).toEqual(['delta', 'snapshot'])
  expect(request.mock.calls[1][1]).not.toHaveProperty('cursor')
  expect((await db.meta.get(MIRROR_CURSOR))?.value).toBe('after-delta')
  const missing = row('server-only', 1)
  full.reply(batch([{ table: 'customers', id: missing.id, row: missing }]))
  await rebuild
  expect((await copy).data.customers).toEqual([missing])
  expect(request).toHaveBeenCalledTimes(2)
})

it('增量结束后快照失败必须中止导出，不能把增量结果当作全量副本', async () => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  await db.meta.put({ key: MIRROR_CURSOR, value: 'before' })
  const delta = holdBatch()
  const sync = pullClientChanges()
  await delta.started
  const copy = exportBusinessCopy()
  request.mockRejectedValueOnce(new Error('SNAPSHOT_FAILED'))
  delta.reply({ ...batch(), mode: 'delta' })
  await sync
  await expect(copy).rejects.toThrow('SNAPSHOT_FAILED')
  expect(request).toHaveBeenCalledTimes(2)
})

it('首轮自动快照可被强制重建复用', async () => {
  const first = holdBatch()
  const sync = pullClientChanges()
  await first.started
  const rebuild = pullClientChanges(true)
  first.reply(batch())
  await Promise.all([sync, rebuild])
  expect(request).toHaveBeenCalledTimes(1)
})

it('退出后以同一身份重新登录，不再接收上个连接的同步及排队修复请求', async () => {
  const session = clientSession()!
  await db.meta.put({ key: MIRROR_CURSOR, value: 'before' })
  const delta = holdBatch()
  const sync = pullClientChanges()
  await delta.started
  const rebuild = pullClientChanges(true)
  suspendClientSession()
  activateClientSession(session.owner, session.generation, session.schema)
  request.mockResolvedValueOnce(batch([], true, 'new-login'))
  await pullClientChanges(true)
  delta.reply({ ...batch([], true, 'old-login'), mode: 'delta' })
  await Promise.all([
    expect(sync).rejects.toThrow('SESSION_CHANGED'),
    expect(rebuild).rejects.toThrow('SESSION_CHANGED'),
  ])
  expect(request).toHaveBeenCalledTimes(2)
  expect((await db.meta.get(MIRROR_CURSOR))?.value).toBe('new-login')
})

it('脱敏回执不把同源流水和待办误标为永久删除，全量导出只含仍有效的权威行', async () => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  const s = clientSession()!
  const activity = { id: 'source', rev: 1, title: 'erased source', deleted: 0 }
  const payment = { id: 'payment', rev: 1, amountMinor: 10000, deleted: 0 }
  const todo = { id: 'todo', rev: 1, title: 'follow up', deleted: 0 }
  const old = [
    { table: 'activities', id: activity.id, row: activity },
    { table: 'transactions', id: payment.id, row: payment },
    { table: 'todos', id: todo.id, row: todo },
  ]
  await publishMirror(old, s, 'low', false, undefined, 1)
  await db.meta.put({ key: 'query:source', value: activity })
  await applyClientReceipt({
    generation: s.generation, sequence: 2,
    changes: old.map(({ table, id }) => ({ table, id, row: null, redacted: true })),
  })
  expect(await db.meta.get('query:source')).toBeUndefined()
  expect(await db.meta.get('purged:transactions/payment')).toBeUndefined()
  expect(await db.meta.get('purged:todos/todo')).toBeUndefined()
  await applyClientReceipt({ generation: s.generation, sequence: 3, changes: old })
  expect(await db.activities.get(activity.id)).toBeUndefined()
  expect(await db.transactions.get(payment.id)).toBeUndefined()
  request.mockResolvedValueOnce(batch(old.slice(1)))
  const copy = await exportBusinessCopy()
  expect(copy.data.transactions).toEqual([payment])
  expect(copy.data.todos).toEqual([todo])
  expect(copy.data.activities).toEqual([])
  expect(JSON.stringify(copy)).not.toContain('erased source')
  await applyClientReceipt({ generation: s.generation, sequence: 3, changes: old })
  expect(await db.activities.get(activity.id)).toBeUndefined()
})

it('脱敏前发出的增量不得回填，重拉后按当前权威结果分别确认删除和补齐', async () => {
  const s = clientSession()!
  await publishMirror([], s, 'low', false, undefined, 1)
  const pending = holdBatch()
  const syncing = pullClientChanges()
  await pending.started
  const payment = { table: 'transactions', id: 'pay', row: row('pay', 1) }
  const event = { table: 'activities', id: 'act', row: row('act', 1) }
  await applyClientReceipt({
    generation: s.generation, sequence: 2,
    changes: [payment, event].map(({ table, id }) => ({ table, id, row: null, redacted: true })),
  })
  pending.reply({ ...batch([payment, event]), mode: 'delta', watermark: 3 })
  await expect(syncing).rejects.toThrow('SYNC_RESTART_REQUIRED')
  expect(await db.activities.get('act')).toBeUndefined()
  expect((await db.meta.get(MIRROR_CURSOR))?.value).toBe('low')
  request.mockResolvedValueOnce({ ...batch([payment, { ...event, row: null }]), mode: 'delta' })
  await pullClientChanges()
  expect(await db.transactions.get('pay')).toEqual(payment.row)
  expect(await db.meta.get('purged:activities/act')).toBeTruthy()
  expect(await db.meta.get('purged:transactions/pay')).toBeUndefined()
})

it('旧永久清理登记来源不明且与快照冲突时中止导出，保留登记和原游标', async () => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  await db.meta.put({ key: 'purged:transactions/ambiguous', value: true })
  await db.meta.put({ key: MIRROR_CURSOR, value: 'before' })
  request.mockResolvedValueOnce(batch([{ table: 'transactions', id: 'ambiguous', row: row('ambiguous', 2) }]))
  await expect(exportBusinessCopy()).rejects.toThrow('MIRROR_PURGE_CONFLICT')
  expect(await db.transactions.get('ambiguous')).toBeUndefined()
  expect(await db.meta.get('purged:transactions/ambiguous')).toBeTruthy()
  expect((await db.meta.get(MIRROR_CURSOR))?.value).toBe('before')
})
