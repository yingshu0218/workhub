// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useCreateNote } from '../hooks'
import { db } from '@/db/db'
import { activateClientSession, clientSession, scopedClientKey } from '@/storage/clientSession'
import { pendingCommandFor, createServerFirstAdapter } from '@/storage/serverFirst'
import { resetStorageAdapter, setStorageAdapter } from '@/storage'
import { CommandError } from '@/storage/pocketbase'
import type { Command } from '@/commands/core'
import type { CommandTransport, Receipt } from '@/storage/commandPlan'

const { navigate, reportError, personalRequest } = vi.hoisted(() => ({
  navigate: vi.fn(),
  reportError: vi.fn(),
  personalRequest: vi.fn(),
}))
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }))
vi.mock('@/design-system/Toast', () => ({ useToast: () => ({ error: reportError }) }))
vi.mock('@/domain/personal', () => ({ personalRequest }))

let index = 0
beforeEach(() => {
  localStorage.clear()
  vi.resetAllMocks()
  index++
  activateClientSession('note-creator', 'test-gen-' + index, 6)
})
afterEach(() => {
  cleanup()
  resetStorageAdapter()
})

function installTransport(onFirst: (command: Command, receipt: Receipt) => void = () => {}) {
  const receipts = new Map<string, Receipt>()
  const commit = vi.fn(async (command: Command): Promise<Receipt> => {
    const saved = receipts.get(command.requestId)
    if (saved) return saved
    const receipt = {
      operationId: 'operation-' + command.requestId,
      requestId: command.requestId,
      generation: command.generation,
      sequence: 1,
      changes: command.writes.map((write) => ({
        table: write.table, id: write.id, row: write.value || null,
      })),
    }
    if (commit.mock.calls.length === 1) onFirst(command, receipt)
    receipts.set(command.requestId, receipt)
    return receipt
  })
  const lookup = vi.fn<CommandTransport['lookup']>(async (id) => {
    const receipt = receipts.get(id)
    return { committed: !!receipt, receipt }
  })
  setStorageAdapter(createServerFirstAdapter({
    transport: { generation: async () => clientSession()!.generation, commit, lookup },
  }))
  return { commit, lookup, receipts }
}

it.each([true, false])('opens the original note after remount when its response was lost (committed=%s)', async (committed) => {
  const { commit, lookup, receipts } = installTransport((command, receipt) => {
    if (committed) receipts.set(command.requestId, receipt)
    throw new TypeError('response lost')
  })
  const dashboard = renderHook(() => useCreateNote())
  await act(async () => dashboard.result.current.createNote())
  const [original] = commit.mock.calls[0]
  const id = original.writes[0].id
  expect(pendingCommandFor('notes', id)?.requestId).toBe(original.requestId)
  expect(navigate).not.toHaveBeenCalled()
  dashboard.unmount()

  const notesPage = renderHook(() => useCreateNote())
  await act(async () => notesPage.result.current.createNote(null))
  expect(lookup).toHaveBeenCalledWith(original.requestId, original.generation, original.intent)
  expect(commit).toHaveBeenCalledTimes(committed ? 1 : 2)
  expect(commit.mock.calls.at(-1)?.[0]).toEqual(original)
  expect(navigate).toHaveBeenCalledWith(`/notes/${id}?edit=1`)
  expect(await db.notes.count()).toBe(1)
  expect(pendingCommandFor('notes', id)).toBeUndefined()
})

it('uses the original receipt if the pending entry was cleared before the mirror finished', async () => {
  const { commit, receipts } = installTransport((command, receipt) => {
    receipts.set(command.requestId, receipt)
    throw new TypeError('response lost')
  })
  const dashboard = renderHook(() => useCreateNote())
  await act(async () => dashboard.result.current.createNote(null))
  const [original] = commit.mock.calls[0]
  localStorage.removeItem(scopedClientKey('workhub.pending.' + original.requestId))
  personalRequest.mockResolvedValue({ committed: true, receipt: receipts.get(original.requestId) })
  dashboard.unmount()

  const notesPage = renderHook(() => useCreateNote())
  await act(async () => notesPage.result.current.createNote(null))
  expect(personalRequest).toHaveBeenCalledWith('operations/lookup', {
    requestId: original.requestId, generation: original.generation,
  })
  expect(commit).toHaveBeenCalledTimes(1)
  expect(await db.notes.count()).toBe(1)
  expect(navigate).toHaveBeenCalledWith(`/notes/${original.writes[0].id}?edit=1`)
})

it('allows a new request after a definite rejection and ignores a pending editor save', async () => {
  const { commit, lookup } = installTransport(() => {
    throw new CommandError('INVALID_NOTE: 明确拒绝', 400)
  })
  const { result } = renderHook(() => useCreateNote())
  await act(async () => result.current.createNote(null))
  const [rejected] = commit.mock.calls[0]
  const id = rejected.writes[0].id
  const edit = {
    ...rejected, requestId: 'editor-save', reads: [{ table: 'notes', id, rev: 1 }],
  }
  localStorage.setItem(scopedClientKey('workhub.pending.' + edit.requestId), JSON.stringify(edit))

  await act(async () => result.current.createNote(null))
  const [fresh] = commit.mock.calls[1]
  expect(fresh.writes[0].id).not.toBe(id)
  expect(pendingCommandFor('notes', id)).toEqual(edit)
  expect(lookup).not.toHaveBeenCalled()
  expect(navigate).toHaveBeenCalledWith(`/notes/${fresh.writes[0].id}?edit=1`)
})

it('starts a new request under an explicitly activated generation and preserves the old pending plan', async () => {
  const { commit, lookup } = installTransport(() => { throw new TypeError('response lost') })
  const originalEntry = renderHook(() => useCreateNote())
  await act(async () => originalEntry.result.current.createNote(null))
  const [original] = commit.mock.calls[0]
  const pendingKey = scopedClientKey('workhub.pending.' + original.requestId)
  originalEntry.unmount()

  activateClientSession('note-creator', 'restored-generation', 6)
  const newEntry = renderHook(() => useCreateNote())
  await act(async () => newEntry.result.current.createNote(null))
  const [fresh] = commit.mock.calls[1]
  expect(fresh.generation).toBe('restored-generation')
  expect(fresh.writes[0].id).not.toBe(original.writes[0].id)
  expect(lookup).not.toHaveBeenCalled()
  expect(localStorage.getItem(pendingKey)).toBeTruthy()
  expect(navigate).toHaveBeenCalledWith(`/notes/${fresh.writes[0].id}?edit=1`)
})
