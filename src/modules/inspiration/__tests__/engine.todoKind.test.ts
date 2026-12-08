/**
 * 灵感引擎的待办分类口径回归。
 *
 * ## 缺陷背景
 * 引擎此前用 `now - t.dueAt > 0` **按时刻**判定逾期，而待办中心用
 * `isTodoOverdue` **按天**判定。结果：今天上午 09:00 到期的待办，一到下午就在
 * 灵感页报「今天 09:00 截止已过」，而待办中心「已过期」清单按天口径根本不收它
 * —— 同一条待办在两个页面给出互相矛盾的分类，用户在待办中心找不到灵感页推荐的那条。
 *
 * ## 锁死的不变式
 *  1. 今天到期（哪怕钟点已过）→ `due-todo`，**不进** `overdue-todo`；
 *  2. 昨天及更早到期 → `overdue-todo`，天数按自然日差（恒 >= 1）；
 *  3. 明天 / 无截止 / 终态 → 两个候选都不产出。
 *
 * 分类口径必须与 `@/modules/todo/domain` 同源，不允许引擎内再写一套时间比较。
 */
import { describe, it, expect } from 'vitest'
import dayjs from 'dayjs'
import buildCandidates from '../engine'
import type { Todo } from '@/db/types'

const todayStr = dayjs().format('YYYY-MM-DD')
const yesterdayStr = dayjs().subtract(1, 'day').format('YYYY-MM-DD')
const tomorrowStr = dayjs().add(1, 'day').format('YYYY-MM-DD')

function todo(id: string, over: Record<string, unknown> = {}): Todo {
  return {
    id,
    title: id,
    desc: '',
    priority: 'none',
    status: 'todo',
    createdAt: 1,
    updatedAt: 1,
    deleted: 0,
    rev: 1,
    ...over,
  } as Todo
}

function kindsOf(todos: Todo[]) {
  const list = buildCandidates({
    todos,
    transactions: [],
    customers: [],
    notes: [],
    notesByCustomerMention: new Map(),
    txnCustomerIdsById: new Map(),
  })
  return new Map(list.filter((c) => c.todoId).map((c) => [c.todoId!, c]))
}

const empty = {
  transactions: [],
  customers: [],
  notes: [],
  notesByCustomerMention: new Map(),
  txnCustomerIdsById: new Map(),
}

describe('灵感引擎待办分类与待办中心同口径（按天，不按时刻）', () => {
  it('① 今天到期但钟点已过 → due-todo，不是 overdue-todo', () => {
    // 今天 00:01 到期：此刻必然已过点，但按天口径仍是「今日到期」
    const t = todo('t1', { dueAt: Date.parse(`${todayStr}T00:01:00`) })
    const byId = kindsOf([t])
    const c = byId.get('t1')
    expect(c).toBeTruthy()
    expect(c!.kind).toBe('due-todo')
    expect(c!.reason).toContain('今日内完成')
  })

  it('② 今天到期且未到点 → due-todo，带剩余小时', () => {
    const t = todo('t2', { dueAt: Date.parse(`${todayStr}T23:59:00`) })
    const c = kindsOf([t]).get('t2')!
    expect(c.kind).toBe('due-todo')
    expect(c.reason).toContain('剩余')
  })

  it('③ 昨天到期 → overdue-todo，天数按自然日差（恒 >= 1）', () => {
    const t = todo('o1', { dueAt: Date.parse(`${yesterdayStr}T23:59:00`) })
    const c = kindsOf([t]).get('o1')!
    expect(c.kind).toBe('overdue-todo')
    expect(c.reason).toContain('已过期 1 天')
  })

  it('④ 前天到期 → overdue-todo，2 天', () => {
    const twoDaysAgo = dayjs().subtract(2, 'day').format('YYYY-MM-DD')
    const t = todo('o2', { dueAt: Date.parse(`${twoDaysAgo}T12:00:00`) })
    const c = kindsOf([t]).get('o2')!
    expect(c.kind).toBe('overdue-todo')
    expect(c.reason).toContain('已过期 2 天')
  })

  it('⑤ 明天到期 / 无截止 / 已完成 / 已作废 → 不产出任何待办候选', () => {
    const list = buildCandidates({
      ...empty,
      todos: [
        todo('m1', { dueAt: Date.parse(`${tomorrowStr}T09:00:00`) }),
        todo('n1'),
        todo('d1', { status: 'done', dueAt: Date.parse(`${yesterdayStr}T09:00:00`) }),
        todo('v1', { status: 'voided', dueAt: Date.parse(`${yesterdayStr}T09:00:00`) }),
      ],
    })
    expect(list.filter((c) => c.todoId)).toHaveLength(0)
  })

  it('⑥ 分类与领域层同源：引擎结果恒等于 isTodoOverdue / isTodoDueToday 的判定', async () => {
    const { isTodoOverdue, isTodoDueToday } = await import('@/modules/todo/domain')
    const rows = [
      todo('a', { dueAt: Date.parse(`${todayStr}T00:01:00`) }),
      todo('b', { dueAt: Date.parse(`${todayStr}T23:59:00`) }),
      todo('c', { dueAt: Date.parse(`${yesterdayStr}T23:59:00`) }),
      todo('d', { dueAt: Date.parse(`${tomorrowStr}T09:00:00`) }),
    ]
    const byId = kindsOf(rows)
    for (const r of rows) {
      const c = byId.get(r.id)
      expect(c?.kind).toBe(
        isTodoOverdue(r, todayStr) ? 'overdue-todo' : isTodoDueToday(r, todayStr) ? 'due-todo' : undefined,
      )
    }
  })
})
