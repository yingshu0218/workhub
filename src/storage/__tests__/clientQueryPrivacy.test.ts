// @vitest-environment jsdom
import { it, expect, vi } from 'vitest'
import 'fake-indexeddb/auto'
const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@/platform/request', () => ({ clientRequest: request }))
import { activateClientSession, scopedClientKey } from '@/storage/clientSession'
import { publishMirror } from '@/storage/clientMirror'
import { queryPersonal } from '@/domain/personal'
import { db } from '@/db/db'
it('a source-purged activity cannot be returned by the old offline query cache', async () => {
  const session = activateClientSession('privacy-owner', 'privacy-generation', 6)
  Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true })
  request.mockResolvedValue({
    generation: session.generation,
    items: [
      {
        id: 'private-activity',
        title: 'private title',
        source: { text: 'erased sensitive source' },
      },
    ],
  })
  const input = { table: 'activities', id: 'private-activity', includeSource: true }
  await queryPersonal('get_record', input)
  await publishMirror(
    [{ table: 'activities', id: 'private-activity', row: null }],
    session,
    'new-cursor',
    false,
  )
  Object.defineProperty(navigator, 'onLine', { get: () => false, configurable: true })
  let result: unknown
  try {
    result = await queryPersonal('get_record', input)
  } catch (e) {
    expect(String(e)).toMatch(/OFFLINE|CACHE|NOT_FOUND|DELETED/)
  }
  expect(JSON.stringify(result || {})).not.toContain('erased sensitive source')
})

it('upgraded activity detail uses the original offline cache only until permanent cleanup', async () => {
  const session = activateClientSession('legacy-privacy-owner', 'legacy-privacy-generation', 6)
  Object.defineProperty(navigator, 'onLine', { get: () => false, configurable: true })
  const legacyInput = { id: 'old-cache-activity', includeSource: true }
  await db.meta.put({
    key: scopedClientKey('query:' + JSON.stringify(['get_activity', legacyInput])),
    value: { generation: session.generation, items: [{ id: legacyInput.id, source: { text: 'older source' } }] },
  })
  const input = { table: 'activities', ...legacyInput }
  await expect(queryPersonal('get_record', input)).resolves.toMatchObject({ cached: true, items: [{ source: { text: 'older source' } }] })
  await publishMirror([{ table: 'activities', id: legacyInput.id, row: null }], session, 'legacy-cleaned', false)
  await expect(queryPersonal('get_record', input)).rejects.toThrow('OFFLINE_CACHE_MISS')
})

function online(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value })
}

function delayQuery() {
  let release!: (result: Record<string, unknown>) => void
  const started = new Promise<void>((ready) => {
    request.mockImplementationOnce(() => {
      ready()
      return new Promise((resolve) => { release = resolve })
    })
  })
  return { started, reply: (result: Record<string, unknown>) => release(result) }
}

it.each(['delta', 'snapshot', 'receipt', 'legacy'])(
  '查询挂起时由 %s 清理来源，旧响应不可呈现也不可写回离线缓存',
  async (kind) => {
    const session = activateClientSession('late-query-' + kind, 'unchanged-generation', 6)
    online(true)
    const input = { table: 'activities', id: 'to-purge', includeSource: true }
    const delayed = delayQuery()
    const before = queryPersonal('get_record', input)
    await delayed.started
    await publishMirror(
      kind === 'snapshot' ? [] : [{ table: 'activities', id: input.id, row: null }],
      session,
      kind === 'receipt' ? undefined : 'after-cleanup',
      kind === 'snapshot',
      undefined,
      kind === 'legacy' ? undefined : 8,
    )
    delayed.reply({
      generation: session.generation,
      ...(kind === 'legacy' ? {} : { watermark: 7 }),
      items: [{ id: input.id, source: { text: 'discarded private text' } }],
    })
    await expect(before).rejects.toThrow('QUERY_REFRESH_REQUIRED')
    online(false)
    await expect(queryPersonal('get_record', input)).rejects.toThrow('OFFLINE_CACHE_MISS')
    expect(await db.meta.where('key').startsWith('query:').count()).toBe(0)
  },
)

it('一次空轮询不拦截在途查询，同水位的服务器响应可正常缓存', async () => {
  const session = activateClientSession('same-watermark-owner', 'stable-generation', 6)
  online(true)
  const input = { table: 'activities', id: 'retained' }
  const delayed = delayQuery()
  const fresh = queryPersonal('get_record', input)
  await delayed.started
  await publishMirror([{ table: 'activities', id: 'other', row: null }], session, 'new', false, undefined, 9)
  delayed.reply({ generation: session.generation, watermark: 9, items: [{ id: input.id }] })
  await expect(fresh).resolves.toMatchObject({ items: [{ id: input.id }] })

  const poll = delayQuery()
  const noWatermark = queryPersonal('get_record', input)
  await poll.started
  await publishMirror([], session, 'new', false, undefined, 9)
  poll.reply({ generation: session.generation, items: [{ id: input.id }] })
  await expect(noWatermark).resolves.toBeTruthy()
  online(false)
  await expect(queryPersonal('get_record', input)).resolves.toMatchObject({ cached: true, items: [{ id: input.id }] })
  expect(await db.meta.get('purged:activities/other')).toBeTruthy()
})

it('脱敏回执序号可能早于旧查询，仍然阻止迟到的来源正文重新入缓存', async () => {
  const session = activateClientSession('redacted-owner', 'redaction-generation', 6)
  online(true)
  const input = { table: 'activities', id: 'removed', includeSource: true }
  const delayed = delayQuery()
  const before = queryPersonal('get_record', input)
  await delayed.started
  await publishMirror(
    [{ table: 'activities', id: input.id, row: null, redacted: true }],
    session, undefined, false, undefined, 2,
  )
  delayed.reply({ generation: session.generation, watermark: 7, items: [{ id: input.id, source: { text: 'lost' } }] })
  await expect(before).rejects.toThrow('QUERY_REFRESH_REQUIRED')
  online(false)
  await expect(queryPersonal('get_record', input)).rejects.toThrow('OFFLINE_CACHE_MISS')
})
