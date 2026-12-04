/** 锁定读工具的投影白名单、软删过滤与返回条数上限。 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { db } from '@/db/db'
import { dispatchAgentTool } from '../executor'
import { READ_LIMITS } from '../reads'
import { storage } from '@/storage'
import type { Customer, Habit, Note, Transaction } from '@/db/types'

function newHabit(id: string, over: Partial<Habit> = {}): Habit {
  return {
    id, name: '晨跑', icon: 'work', color: '#000', category: '健康', schedule: '每日',
    targetMinutes: 0, motivationNote: '', crossModuleSync: false, createdAt: 1,
    updatedAt: 0, deleted: 0, rev: 0, ...over,
  } as Habit
}

function newTxn(id: string, over: Partial<Transaction> = {}): Transaction {
  return {
    id, ledgerId: 'l1', type: 'expense', amount: 120, summary: '晚饭', channel: '',
    occurredAt: Date.now(), tags: [], status: '待对账',
    createdAt: Date.now(), updatedAt: 0, deleted: 0, rev: 0, ...over,
  } as Transaction
}

function newCustomer(id: string, over: Partial<Customer> = {}): Customer {
  return {
    id, name: '王五', company: '深蓝科技', title: '采购经理', decisionLevel: '决策人',
    tags: [], phone: '', wechat: '', email: '', address: '', lastContactAt: 0, createdAt: 1,
    updatedAt: 0, deleted: 0, rev: 0, ...over,
  } as Customer
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
})

describe('读工具：投影白名单 + 条数上限（§2.2 / §10.4）', () => {
  it('listTransactions 投影不含附件/note，返回信封含 count/truncated', async () => {
    await db.transactions.put(newTxn('t1', { note: '机密备注', invoiceNo: 'INV-1' }))
    const r = await dispatchAgentTool('listTransactions', {})
    expect(r.ok).toBe(true)
    const items = r.data!.items as Record<string, unknown>[]
    expect(items[0]).toMatchObject({ id: 't1', amount: 120, status: '待对账' })
    // 白名单外字段不下发
    expect(items[0]).not.toHaveProperty('note')
    expect(items[0]).not.toHaveProperty('invoiceNo')
    expect(r.data!.count).toBe(1)
    expect(r.data!.truncated).toBe(false)
  })


/** 播种「流水 → 目标」related link（v15 起关联在 links 表） */
async function seedRelated(txnId: string, toType: 'customers' | 'todos' | 'projects', toId: string) {
  const { buildLinkId } = await import('@/repositories/linkId')
  await db.links.put({
    id: buildLinkId({ type: 'transactions', id: txnId }, { type: toType, id: toId }, 'related'),
    fromType: 'transactions',
    fromId: txnId,
    toType,
    toId,
    kind: 'related',
    createdAt: 1,
    updatedAt: 0,
    rev: 0,
    deleted: 0,
  } as never)
}

  it('投影输出侧保留 customerId 等单值过渡别名（向后兼容已分发的 Agent 契约）', async () => {
    await db.transactions.put(newTxn('t1'))
    await seedRelated('t1', 'customers', 'c1')
    await seedRelated('t1', 'customers', 'c2')
    await seedRelated('t1', 'todos', 'td1')
    await seedRelated('t1', 'projects', 'p1')
    const r = await dispatchAgentTool('listTransactions', {})
    expect(r.ok).toBe(true)
    const items = r.data!.items as Record<string, unknown>[]
    // 数组是真源；单值键 = 数组首元素的只读别名（不落库）
    expect(items[0].customerIds).toEqual(['c1', 'c2'])
    expect(items[0].customerId).toBe('c1')
    expect(items[0].projectIds).toEqual(['p1'])
    expect(items[0].projectId).toBe('p1')
    expect(items[0].todoIds).toEqual(['td1'])
    expect(items[0].todoId).toBe('td1')
  })

  it('listTransactions 支持 customerId/status/日期范围过滤', async () => {
    // Issue #140：关联字段数组化，且一笔流水可挂多个客户（按数组包含匹配）
    await db.transactions.put(newTxn('t1', { occurredAt: Date.parse('2026-09-01') }))
    await seedRelated('t1', 'customers', 'c1')
    await db.transactions.put(newTxn('t2', { occurredAt: Date.parse('2026-09-20') }))
    await seedRelated('t2', 'customers', 'c2')
    // t3 同时挂 c1 + c2：两个客户视角都应命中（分摊多客户的真实场景）
    await db.transactions.put(newTxn('t3', { occurredAt: Date.parse('2026-09-25') }))
    await seedRelated('t3', 'customers', 'c1')
    await seedRelated('t3', 'customers', 'c2')
    const byCustomer = await dispatchAgentTool('listTransactions', { customerId: 'c1' })
    expect((byCustomer.data!.items as { id: string }[]).map((i) => i.id).sort()).toEqual([
      't1',
      't3',
    ])
    const byCustomer2 = await dispatchAgentTool('listTransactions', { customerId: 'c2' })
    expect((byCustomer2.data!.items as { id: string }[]).map((i) => i.id).sort()).toEqual([
      't2',
      't3',
    ])
    const byRange = await dispatchAgentTool('listTransactions', {
      from: '2026-09-10',
      to: '2026-09-30',
    })
    expect((byRange.data!.items as { id: string }[]).map((i) => i.id).sort()).toEqual(['t2', 't3'])
  })

  it('listTransactions 超上限截断并标记 truncated', async () => {
    for (let i = 0; i < READ_LIMITS.listTransactions + 5; i++) {
      await db.transactions.put(newTxn(`t${i}`))
    }
    const r = await dispatchAgentTool('listTransactions', {})
    expect((r.data!.items as unknown[]).length).toBe(READ_LIMITS.listTransactions)
    expect(r.data!.truncated).toBe(true)
  })

  it('getCustomer 投影不含 relations 全量，仅 relationCount；软删返回空', async () => {
    await db.customers.put(newCustomer('c1'))
    await db.customers.put(newCustomer('c2'))
    const { buildLinkId } = await import('@/repositories/linkId')
    await db.links.put({
      id: buildLinkId(
        { type: 'customers', id: 'c1' },
        { type: 'customers', id: 'c2' },
        'relation',
        { label: '转介绍人' },
      ),
      fromType: 'customers',
      fromId: 'c1',
      toType: 'customers',
      toId: 'c2',
      kind: 'relation',
      meta: { label: '转介绍人' },
      createdAt: 1,
      updatedAt: 0,
      rev: 0,
      deleted: 0,
    } as never)
    const r = await dispatchAgentTool('getCustomer', { id: 'c1' })
    const item = (r.data!.items as Record<string, unknown>[])[0]
    expect(item).toMatchObject({ id: 'c1', name: '王五', company: '深蓝科技', relationCount: 1 })
    expect(item).not.toHaveProperty('relations')

    await db.customers.put(newCustomer('cX', { deleted: 1 }))
    const dead = await dispatchAgentTool('getCustomer', { id: 'cX' })
    expect(dead.data!.count).toBe(0)
  })

  it('listLedgers / listHabits 最小投影', async () => {
    await db.ledgers.put({
      id: 'l1', name: '主账本', currency: 'CNY', openingBalance: 500, closingCycle: '月结',
      isDefault: true, sortOrder: 0, createdAt: 1, updatedAt: 0, deleted: 0, rev: 0,
    })
    const ledgers = await dispatchAgentTool('listLedgers', {})
    expect((ledgers.data!.items as Record<string, unknown>[])[0]).toMatchObject({
      id: 'l1', name: '主账本', currency: 'CNY', isDefault: true,
    })

    await db.habits.put(newHabit('h1'))
    const habits = await dispatchAgentTool('listHabits', {})
    expect((habits.data!.items as Record<string, unknown>[])[0]).toMatchObject({ id: 'h1', name: '晨跑' })
  })

  it('searchEntities 复用 6 实体投影；notes 走字段裁剪（不含 markdown）', async () => {
    await db.notes.put({
      id: 'n1', title: '深蓝科技会议纪要', markdown: '# 机密全文'.repeat(100), tags: ['会议'],
      backlinks: [], mentions: [], createdAt: 1, updatedAt: 0, deleted: 0, rev: 0,
    } as Note)
    await db.customers.put(newCustomer('c1'))
    const r = await dispatchAgentTool('searchEntities', { q: '深蓝' })
    const items = r.data!.items as Record<string, unknown>[]
    expect(items.map((i) => i.id).sort()).toEqual(['c1', 'n1'])
    const note = items.find((i) => i.id === 'n1')!
    expect(note).not.toHaveProperty('markdown')
  })

  it('searchEntities 的待办结果带档位语义（与 query_tasks 共用档位规则，Issue #148 后续）', async () => {
    await db.todos.put({
      id: 'td:p1', title: '深蓝续约', desc: '', priority: 'P1', status: 'todo',
      createdAt: 1, updatedAt: 0, deleted: 0, rev: 0,
    } as never)
    const r = await dispatchAgentTool('searchEntities', { q: '深蓝', types: ['todo'] })
    const todo = (r.data!.items as Record<string, unknown>[])[0] as {
      priority: string
      priorityLabel: string
    }
    // 存量 P1 归一化为 high，并给出四档全称 —— 老 Agent 不再把档位当 P1/P2/P3 解释
    expect(todo.priority).toBe('high')
    expect(todo.priorityLabel).toBe('高 · 重要紧急')
  })

  it('searchEntities 只读取 types 指定的表，并保留原结果', async () => {
    await db.customers.put(newCustomer('c1'))
    await db.notes.put({
      id: 'n1', title: '深蓝科技', markdown: 'x', tags: [], backlinks: [], mentions: [],
      createdAt: 1, updatedAt: 0, deleted: 0, rev: 0,
    } as Note)
    const list = vi.spyOn(storage, 'list')
    try {
      const r = await dispatchAgentTool('searchEntities', { q: '深蓝', types: ['customer'] })
      expect((r.data!.items as { id: string }[]).map((i) => i.id)).toEqual(['c1'])
      expect(list.mock.calls).toEqual([['customers']])
    } finally {
      list.mockRestore()
    }
  })

  it('读工具有域归属（read）且关闭 read 域后不可见', async () => {
    const { visibleToolNames } = await import('../executor')
    const names = visibleToolNames({ read: false })
    for (const n of ['resolveEntity', 'searchEntities', 'getCustomer', 'listTransactions', 'query_tasks', 'listLedgers', 'listHabits']) {
      expect(names).not.toContain(n)
    }
    expect(visibleToolNames()).toContain('listTransactions')
  })
})
