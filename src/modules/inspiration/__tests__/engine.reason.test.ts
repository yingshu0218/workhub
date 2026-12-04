/**
 * 灵感引擎降级原因文案回归（Issue #148 后续 · 上轮审计建议 8）
 *
 * 背景：逾期待办的原因文案里原写死「商业影响最高」——这句话只对「高（重要紧急）」成立，
 * 低/无档照样输出会与档位语义打架（同一行里写着「低 · 不重要紧急，商业影响最高」）。
 * 现改为按档位取一句与象限自洽的影响描述，档位本身仍由 `todoPriorityFullLabel` 展示。
 */
import { describe, it, expect } from 'vitest'
import buildCandidates from '../engine'
import type { Customer, Todo } from '@/db/types'

const DAY = 86_400_000

function overdueTodo(priority: Todo['priority']): Todo {
  return {
    id: `td-${priority}`,
    title: '跟进续约',
    desc: '',
    priority,
    status: 'todo',
    dueAt: Date.now() - 3 * DAY,
    createdAt: 1,
    updatedAt: 1,
    deleted: 0,
    rev: 1,
  } as Todo
}

function reasonOf(priority: Todo['priority']): string {
  const list = buildCandidates({ todos: [overdueTodo(priority)], transactions: [], customers: [], notes: [], notesByCustomerMention: new Map(),
    txnCustomerIdsById: new Map() })
  return list.find((c) => c.kind === 'overdue-todo')!.reason
}

describe('逾期原因文案与档位自洽', () => {
  it('高（重要紧急）：保留「影响最直接」表述', () => {
    const r = reasonOf('high')
    expect(r).toContain('高 · 重要紧急')
    expect(r).toContain('影响最直接')
  })

  it('低（不重要紧急）：不再出现「商业影响最高」这类与档位冲突的措辞', () => {
    const r = reasonOf('low')
    expect(r).toContain('低 · 不重要紧急')
    expect(r).not.toContain('商业影响最高')
    expect(r).toContain('价值有限')
  })

  it('无（不重要不紧急）：文案为「不催办」口径', () => {
    const r = reasonOf('none')
    expect(r).toContain('无 · 不重要不紧急')
    expect(r).not.toContain('商业影响最高')
  })

  it('存量 P1 数据先归一化再取文案，不会因旧档位拿到空描述', () => {
    const legacy = { ...overdueTodo('P1' as Todo['priority']) }
    const list = buildCandidates({ todos: [legacy], transactions: [], customers: [], notes: [], notesByCustomerMention: new Map(),
    txnCustomerIdsById: new Map() })
    const reason = list.find((c) => c.kind === 'overdue-todo')!.reason
    expect(reason).toContain('高 · 重要紧急')
    expect(reason).toContain('影响最直接')
  })
})

/** 久未跟进客户夹具（只有 lastContactAt 参与本组计算） */
function staleCustomer(id: string, daysAgo: number): Customer {
  return {
    id,
    name: id,
    company: '',
    title: '',
    decisionLevel: '决策人',
    tags: [],
    phone: '',
    wechat: '',
    email: '',
    address: '',
    lastContactAt: Date.now() - daysAgo * DAY,
    createdAt: 1,
    updatedAt: 1,
    deleted: 0,
    rev: 1,
  }
}

function customerCandidates(customers: Customer[]) {
  return buildCandidates({
    todos: [],
    transactions: [],
    notes: [],
    notesByCustomerMention: new Map(),
    txnCustomerIdsById: new Map(),
    customers,
  })
}

describe('久未联系的提醒', () => {
  it('排序按未联系天数，历史黑名单继续免打扰', () => {
    const recent = staleCustomer('最近', 2)
    const older = {
      ...staleCustomer('更早', 21),
      intimacy: { level: 'T5', updatedAt: 1 } as const,
    }
    const newer = {
      ...staleCustomer('较近', 10),
      intimacy: { level: 'T1', updatedAt: 1 } as const,
    }
    const isolated = {
      ...staleCustomer('旧档案', 15),
      intimacy: { level: 'I6', updatedAt: 1 } as const,
    }
    const blocked = {
      ...staleCustomer('屏蔽', 99),
      intimacy: { level: 'I7', updatedAt: 1 } as const,
    }
    const rows = customerCandidates([recent, newer, isolated, blocked, older])
    expect(rows.map((item) => item.customerId)).toEqual(['更早', '旧档案', '较近'])
    expect(rows[0].reason).toBe('已 21 天未联系')
    expect(rows[0].context).toEqual([])
  })

  it('没有联系记录时给出单独提示', () => {
    const rows = customerCandidates([{ ...staleCustomer('尚未联系', 10), lastContactAt: 0 }])
    expect(rows[0].reason).toBe('还没有联系记录')
  })
})
