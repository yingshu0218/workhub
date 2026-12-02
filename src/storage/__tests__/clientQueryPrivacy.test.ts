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
