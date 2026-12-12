// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { db } from '@/db/db'
import { dispatchAgentTool } from '@/agent/executor'
import { storage } from '@/storage'
import { planPersonal } from '@/commands/personal'
import { activateClientSession, clientSession, suspendClientSession } from '@/storage/clientSession'
import { publishMirror, mirrorVersion } from '@/storage/clientMirror'
import { customerRepo, deleteCustomerCascade, saveTodoWithList } from '@/repositories'
import { buildLinkId, linkAtoms } from '@/repositories/links'
import { restoreTrashRecord } from '@/repositories/trash'
import { TodoDetailDrawer } from '../TodoDetailDrawer'
import { TodoFormDrawer } from '../TodoFormDrawer'
import { createTodoList, setTodoList } from '../hooks'

const task = { type: 'todos', id: 'todo-fixture' } as const
const contact = (id: string) => ({ type: 'customers', id } as const)
const edgeId = (id: string) => buildLinkId(task, contact(id), 'related')
const active = async (id: string) => (await db.links.get(edgeId(id)))?.deleted === 0
const current = async () => (await db.todos.get(task.id))!

beforeEach(async () => {
  const session = activateClientSession('owner', 'generation', 6)
  await Promise.all(db.tables.map(t => t.clear()))
  for (const id of ['甲', '乙', '丙']) await customerRepo.put({
    id, name: id, company: '', title: '', decisionLevel: '', tags: [],
    phone: '', wechat: '', email: '', address: '', lastContactAt: 0, createdAt: 1,
  })
  const command = planPersonal({
    owner: session.owner, client: 'agent', can: () => true, hash: () => 'fixture', now: Date.parse('2026-11-12'),
    get: (table, id) => table === 'customers' ? { id, rev: 1 } : undefined, select: () => [],
  }, 'capture', { activities: [{
    key: 'meeting', title: '会议', occurredAt: '2026-11-11', contactIds: ['甲', '丙'], tasks: [{ key: 'task', title: '交付' }],
  }] }, session.generation, 'capture_multi')
  await publishMirror(command.writes.map(w => ({
    table: w.table, id: w.id, row: { ...w.value!, rev: 1, updatedAt: 1, deleted: 0 },
  })), session, 'first-delta', false)
})
afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
  suspendClientSession()
})

it('旧式单客户新建、修改仍只需待办写权限', async () => {
  await saveTodoWithList({ ...await current(), id: 'direct', customerId: '甲', rev: 0 })
  await saveTodoWithList({ ...(await db.todos.get('direct'))!, customerId: '乙' })
  expect((await db.todos.get('direct'))?.customerId).toBe('乙')
  expect(await db.links.where('[fromType+fromId]').equals(['todos', 'direct']).count()).toBe(0)
})

it('旧 todo_updateTodo 改派和清空同步主边，未指定的清单与独立关联保持原版', async () => {
  const list = await createTodoList('工作')
  await setTodoList(task.id, list.id)
  const memberId = buildLinkId(task, { type: 'todoLists', id: list.id }, 'member')
  const member = await db.links.get(memberId)
  const extra = await db.links.get(edgeId('丙'))
  const transactions = vi.spyOn(storage, 'transaction')
  const update = (patch: Record<string, unknown>) => dispatchAgentTool('todo_updateTodo', { todoId: task.id, ...patch })
  expect(await update({ customerId: '乙' })).toMatchObject({ ok: true, data: { updated: ['customerId'] } })
  expect(await active('甲')).toBe(false)
  expect(await active('乙')).toBe(true)
  expect((await update({ customerId: '甲' })).ok).toBe(true)
  expect(await active('甲')).toBe(true)
  expect(await active('乙')).toBe(false)
  expect((await update({ customerId: null })).ok).toBe(true)
  expect(await active('甲')).toBe(false)
  expect((await current()).customerId).toBeUndefined()
  expect(await db.links.get(memberId)).toEqual(member)
  expect(await db.links.get(edgeId('丙'))).toEqual(extra)
  expect((await update({ listId: null, customerId: '乙' })).ok).toBe(true)
  expect((await db.links.get(memberId))?.deleted).toBe(1)
  expect(await active('乙')).toBe(true)
  expect(transactions).toHaveBeenCalledTimes(4)
})

it('旧工具仅改正文不需要关系权限，拒绝无权核对关系的改派且不写入其他字段', async () => {
  const original = storage.transaction.bind(storage)
  const denied = vi.fn(async () => { throw new Error('FORBIDDEN: links') })
  vi.spyOn(storage, 'transaction').mockImplementation((tables, fn) =>
    original(tables, tx => fn({ ...tx, query: denied })),
  )
  expect((await dispatchAgentTool('todo_updateTodo', { todoId: task.id, title: '只改标题' })).ok).toBe(true)
  expect(denied).not.toHaveBeenCalled()
  const result = await dispatchAgentTool('todo_updateTodo', { todoId: task.id, customerId: '乙', title: '应回滚' })
  expect(result.ok).toBe(false)
  expect(result.error).toContain('link:read')
  expect(await current()).toMatchObject({ title: '只改标题', customerId: '甲' })
  expect(await active('甲')).toBe(true)
})

it('改派或清空只解除原主客户，额外关联不丢，图谱仍有新主边', async () => {
  const extra = edgeId('丙')
  const initial = await db.links.get(extra)
  const original = (await db.links.get(edgeId('甲')))!
  expect(original.meta).toMatchObject({ sourceKind: 'todo_primary', sourceActivityId: 'activity-fixture' })
  await saveTodoWithList({ ...await current(), customerId: '乙' })
  // 迟到的旧版本增量不能把转派前的客户重新挂上。
  const before = await mirrorVersion()
  await publishMirror([{ table: 'links', id: original.id, row: { ...original } }], clientSession()!, 'late-delta', false)
  expect(await mirrorVersion()).toBeGreaterThan(before)
  expect(await active('甲')).toBe(false)
  expect(await active('乙')).toBe(true)
  await saveTodoWithList({ ...await current(), customerId: undefined })
  expect(await active('乙')).toBe(false)
  expect(await db.links.get(extra)).toEqual(initial)
  await expect(saveTodoWithList({ ...await current(), customerId: '不存在' })).rejects.toThrow('NOT_FOUND')
  expect((await current()).customerId).toBeUndefined()
})

it('重新人工建联保留原活动来源，改派时不会误删，旧版本解绑会整体回滚', async () => {
  await db.links.update(edgeId('甲'), { meta: { sourceKind: 'todo_primary', sourceActivityId: 'original' } })
  const id = await linkAtoms({ from: task, to: contact('甲'), kind: 'related' })
  const reviewed = (await db.links.get(id))!
  expect(reviewed.meta).toMatchObject({ sourceKind: 'explicit', sourceActivityId: 'original' })
  await db.links.update(id, { rev: reviewed.rev + 1 })
  await expect(saveTodoWithList({ ...await current(), customerId: '乙' }, null, [reviewed])).rejects.toThrow('VERSION_CONFLICT')
  expect((await current()).customerId).toBe('甲')
  expect(await active('乙')).toBe(false)
  await saveTodoWithList({ ...await current(), customerId: '乙' })
  expect(await active('甲')).toBe(true)
})

it('删除客户后若已改派，回收站恢复客户不再恢复过时的主边', async () => {
  await deleteCustomerCascade('甲')
  expect(await active('甲')).toBe(false)
  await saveTodoWithList({ ...await current(), customerId: '乙' })
  await restoreTrashRecord('customers', '甲')
  expect((await current()).customerId).toBe('乙')
  expect(await active('甲')).toBe(false)
  expect(await active('乙')).toBe(true)
  await deleteCustomerCascade('乙')
  await restoreTrashRecord('customers', '乙')
  expect((await current()).customerId).toBe('乙')
  expect(await active('乙')).toBe(true)
})

it('历史边与反向边可见，解除可撤销，保存后才解除指定客户的双向独立关联', async () => {
  await db.links.update(edgeId('甲'), { meta: { sourceActivityId: 'original' } })
  const other = await linkAtoms({ from: contact('甲'), to: task, kind: 'related' })
  await saveTodoWithList({ ...await current(), customerId: '乙' })
  expect(await active('甲')).toBe(true)
  const close = vi.fn()
  const detail = render(<MemoryRouter><TodoDetailDrawer todoId={task.id} onClose={close} onEdit={vi.fn()} onDelete={vi.fn()} /></MemoryRouter>)
  await screen.findByText('独立关联客户')
  await screen.findByText(/甲、丙|丙、甲/)
  detail.unmount()
  render(<TodoFormDrawer open todo={await current()} onClose={close} />)
  fireEvent.click(await screen.findByRole('button', { name: '解除关联 · 甲' }))
  expect(await active('甲')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '取消解除 · 甲' }))
  fireEvent.click(screen.getByRole('button', { name: '解除关联 · 甲' }))
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }))
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(await active('甲')).toBe(false)
  expect((await db.links.get(other))?.deleted).toBe(1)
  expect(await active('乙')).toBe(true)
  expect(await active('丙')).toBe(true)
})
