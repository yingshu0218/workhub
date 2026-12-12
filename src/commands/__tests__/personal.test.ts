import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { buildLinkId } from '@/repositories/linkId'
import { sha256ToBase36_15 } from '@/sync/remoteNormalize'
import { planPersonal, parseTime, eventFeed, financeSelection, financeSummary, taskRows, type PersonalHost, type Select } from '../personal'
import { inScope, scopeFilter } from '../scope'
import type { Row } from '../core'

function fixture(rows: Record<string, Row[]> = {}): PersonalHost {
  return {
    now: Date.parse('2026-11-11T18:00:00+08:00'), owner: 'owner', client: 'client', can: () => true,
    hash: s => createHash('sha256').update(s).digest('hex'),
    get: (table, id) => rows[table]?.find(r => r.id === id),
    select: (table, q: Select) => (rows[table] || []).filter(r => !q.excludeIds?.includes(r.id) && (!q.q || String(r.title || r.summary || r.name || '').includes(q.q)) && inScope({deleted:0,...r}, q) && (!q.ids || q.ids.includes(String(q.idField === 'recordId' ? r.recordId : r.id))) && (q.from === undefined || Number(r[q.timeField || 'occurredAt']) >= q.from) && (q.to === undefined || Number(r[q.timeField || 'occurredAt']) <= q.to)).sort((a, b) => Number(b[q.timeField || 'occurredAt'] || 0) - Number(a[q.timeField || 'occurredAt'] || 0)).slice(q.offset || 0, (q.offset || 0) + (q.limit || 50)),
  }
}
describe('个人记忆共享核心', () => {
  it('跨宿主哈希保持既有 link 身份，含中文和补充平面字符', () => {
    for (const value of ['A:a-z_0', '中文', '🙂𠮷', 'e\u0301', '\ud800', 'x'.repeat(240)]) expect(sha256ToBase36_15(value)).toBe(BigInt('0x' + createHash('sha256').update(value).digest('hex')).toString(36).padStart(15, '0').slice(0, 15))
  })
  it('拒绝归整日期和错误偏移，保留真实日期', () => {
    for (const value of ['2026-02-30', '2026-02-29', '2026-04-31', '2026-11-11T25:00:00+08:00', '2026-11-11T12:00:00+14:30']) expect(() => parseTime(value)).toThrow(/INVALID_DATE/)
    expect(parseTime('2024-02-29')).toBe(Date.parse('2024-02-29T00:00:00+08:00'))
  })
  it('无联系人活动和多联系人收款承诺使用同一组权威对象', () => {
    const h = fixture({ ledgers: [{ id: 'ledger', currency: 'CNY' }] })
    const c = planPersonal(h, 'capture', { contacts: [{ key: 'a', name: '王' }, { key: 'b', name: '王' }], activities: [{ key: 'work', title: '独立工作', occurredAt: '2026-11-10', timePrecision: 'date' }, { key: 'talk', title: '改版沟通', occurredAt: '2026-11-11', timePrecision: 'date', contactIds: ['a', 'b'], transactions: [{ key: 'payment', fact: 'occurred', amountMinor: 200000, currency: 'CNY', ledgerId: 'ledger', type: 'income' }], tasks: [{ key: 'promise', title: '交方案', dueAt: '2026-11-13' }] }] }, 'generation', 'request_capture')
    expect(c.writes.filter(w => w.table === 'activities')).toHaveLength(2)
    expect(c.writes.filter(w => w.table === 'customers')).toHaveLength(2)
    expect(c.writes.filter(w => w.table === 'transactions')).toHaveLength(1)
    expect(c.writes.filter(w => w.table === 'todos')).toHaveLength(1)
    for (const w of c.writes.filter(w => w.table === 'links')) expect(w.id).toBe(buildLinkId({ type: w.value!.fromType as 'activities', id: String(w.value!.fromId) }, { type: w.value!.toType as 'customers', id: String(w.value!.toId) }, 'related', w.value!.meta as never))
    expect(c.writes.filter(w => w.table === 'activities')[0].value?.recordedAt).toBe(h.now)
  })
  it('新待办只标记主客户边，修正归属后原事件和其他客户关联仍可查', () => {
    const records: Record<string, Row[]> = { customers: ['a', 'b', 'c'].map(id => ({ id })) }
    const h = fixture(records)
    const apply = (command: ReturnType<typeof planPersonal>) => {
      for (const w of command.writes) {
        const rows = records[w.table] ??= []
        const previous = rows.find(row => row.id === w.id)
        const row = { ...w.value!, rev: Number(previous?.rev || 0) + 1 }
        if (previous) Object.assign(previous, row)
        else rows.push(row)
      }
    }
    apply(planPersonal(h, 'capture', { activities: [{
      key: 'meeting', title: '会议', occurredAt: '2026-11-10', contactIds: ['a', 'b'],
      tasks: [{ key: 'task', title: '交付' }],
    }] }, 'gen', 'capture_customer'))
    const id = records.todos[0].id, activityId = records.activities[0].id
    const customerLink = (target: string) => records.links.find(l => l.fromId === id && l.toId === target)
    expect(customerLink('a')?.meta).toMatchObject({ sourceKind: 'todo_primary', sourceActivityId: activityId })
    expect(customerLink('b')?.meta).not.toHaveProperty('sourceKind', 'todo_primary')
    apply(planPersonal(h, 'amend', {
      changes: [{ table: 'todos', id, expectedRev: 1, patch: { customerId: 'c' } }],
    }, 'gen', 'move_todo_customer'))
    expect(customerLink('a')?.deleted).toBe(1)
    expect(customerLink('c')?.meta).toEqual({ sourceKind: 'todo_primary' })
    expect(records.links.find(l => l.fromId === activityId && l.toId === 'a')?.deleted).toBe(0)
    expect(records.links.find(l => l.fromId === activityId && l.toId === id)?.deleted).toBe(0)
    expect(taskRows(h, { contactId: 'a' })).toEqual([])
    for (const contactId of ['b', 'c']) expect(taskRows(h, { contactId }).map(t => t.id)).toEqual([id])
    // 再次独立提及同一客户与既有待办时，不能随下一次主客户变更删除额外证据。
    apply(planPersonal(h, 'capture', { activities: [{
      key: 'call', title: '沟通', occurredAt: '2026-11-11', contactIds: ['c'], tasks: [{ existingId: id }],
    }] }, 'gen', 'additional_contact'))
    expect(customerLink('c')?.meta).toMatchObject({ sourceKind: 'explicit' })
    apply(planPersonal(h, 'amend', {
      changes: [{ table: 'todos', id, expectedRev: 2, patch: { customerId: null } }],
    }, 'gen', 'clear_todo_customer'))
    expect(taskRows(h, { contactId: 'c' }).map(t => t.id)).toEqual([id])
  })
  it('同一次修正拒绝重复目标，避免留下两个待办主客户', () => {
    const h = fixture({ todos: [{ id: 'todo', rev: 1, customerId: 'a' }], customers: ['a', 'b', 'c'].map(id => ({ id })) })
    const changes = ['b', 'c'].map(customerId => ({ table: 'todos', id: 'todo', expectedRev: 1, patch: { customerId } }))
    expect(() => planPersonal(h, 'amend', { changes }, 'gen', 'duplicate_target')).toThrow('DUPLICATE_TARGET')
  })
  it('全量修正双向解除且预览去重，已保留的反向边无需再造一条正向边', () => {
    const todo = { id: 'task', rev: 1, status: 'todo', customerId: 'a' }
    const edge = { kind: 'related', deleted: 0, rev: 1 }
    const links = [
      { ...edge, id: 'reverse-a', fromType: 'customers', fromId: 'a', toType: 'todos', toId: 'task' },
      { ...edge, id: 'forward-a', toType: 'customers', toId: 'a', fromType: 'todos', fromId: 'task' },
      { ...edge, id: 'reverse-b', fromType: 'customers', fromId: 'b', toType: 'todos', toId: 'task' },
    ]
    const h = fixture({ todos: [todo], customers: ['a', 'b'].map(id => ({ id })), links })
    const amend = (contactIds: string[]) => planPersonal(h, 'amend', {
      changes: [{ table: 'todos', id: todo.id, expectedRev: 1, patch: {}, contactIds }],
    }, 'gen', 'amend_contacts')
    const keep = amend(['b', 'b'])
    expect(keep.result).toMatchObject({ differences: [
      { after: { customerId: 'b' } },
      { relation: 'contactIds', before: ['a', 'b'], after: ['b'] },
    ] })
    expect(keep.writes.filter(w => w.table === 'links').map(w => w.id).sort()).toEqual(['forward-a', 'reverse-a'])
    const clear = amend([])
    const after = clear.writes.filter(w => w.table === 'links').map(w => w.value!)
    expect(after).toHaveLength(3)
    expect(after.every(l => l.deleted === 1)).toBe(true)
    const applied = fixture({ todos: [clear.writes.find(w => w.table === 'todos')!.value!], links: after })
    for (const contactId of ['a', 'b']) expect(taskRows(applied, { contactId })).toEqual([])
  })
  it('报价不能成为收入；明确新增与疑似重复分别处理', () => {
    const h = fixture({ ledgers: [{ id: 'ledger', currency: 'CNY' }], transactions: [{ id: 'existing', ledgerId: 'ledger', type: 'income', amountMinor: 100, currency: 'CNY', occurredAt: parseTime('2026-11-11') }] })
    const input = (fact: string, duplicateDecision?: string) => ({ activities: [{ key: 'a', title: '报价', occurredAt: '2026-11-11', timePrecision: 'date', transactions: [{ key: 't', fact, amountMinor: 100, currency: 'CNY', ledgerId: 'ledger', type: 'income', duplicateDecision }] }] })
    expect(() => planPersonal(h, 'capture', input('invoice'), 'gen', 'request_quote')).toThrow(/NOT_OCCURRED/)
    expect(() => planPersonal(h, 'capture', input('occurred'), 'gen', 'request_dupe')).toThrow(/DUPLICATE_REVIEW_REQUIRED/)
    expect(planPersonal(h, 'capture', input('occurred', 'new'), 'gen', 'request_new').writes.some(w => w.table === 'transactions')).toBe(true)
  })
  it('补录按实际入账时间查重，活动同日的其他收款不会误报', () => {
    const payment = { ledgerId: 'ledger', type: 'income', amountMinor: 10000, currency: 'CNY' }
    const h = fixture({
      ledgers: [{ id: 'ledger', currency: 'CNY' }],
      transactions: [{ ...payment, id: 'existing', occurredAt: parseTime('2026-11-05') }],
    })
    const capture = (event: string, occurredAt: string, duplicateDecision?: 'new') =>
      planPersonal(h, 'capture', { activities: [{
        key: 'activity', title: '核对收款', occurredAt: event,
        transactions: [{ key: 'txn', fact: 'occurred', ...payment, occurredAt, duplicateDecision }],
      }] }, 'gen', 'request_receipt')
    expect(() => capture('2026-11-10', '2026-11-05')).toThrow(/DUPLICATE_REVIEW_REQUIRED.*existing/)
    expect(() => capture('2026-11-10', '2026-11-04T16:00:00Z')).toThrow(/DUPLICATE_REVIEW_REQUIRED/)
    expect(() => capture('2026-11-10', '2026-11-15')).toThrow(/NOT_OCCURRED/)
    const override = capture('2026-11-10', '2026-11-05', 'new')
    expect(override.result).toMatchObject({ duplicateEvidence: [{ candidates: [{ id: 'existing' }] }] })
    const separate = capture('2026-11-05', '2026-11-10')
    expect(separate.result).toMatchObject({ duplicateEvidence: [] })
    expect(separate.writes.find(w => w.table === 'transactions')?.value?.occurredAt).toBe(parseTime('2026-11-10'))
  })
  it('先按分币种金额筛选，千条其他流水不会遮挡重复项，只取十条证据和一条截断哨兵', () => {
    const payment = { ledgerId: 'ledger', type: 'income', amountMinor: 125, currency: 'USD', occurredAt: parseTime('2026-11-05') }
    const h = fixture({
      ledgers: [{ id: 'ledger', currency: 'USD' }],
      transactions: [
        ...Array.from({ length: 1001 }, (_, i) => ({ ...payment, id: 'other' + i, amountMinor: 200 })),
        { ...payment, id: 'other-currency', currency: 'CNY' },
        { ...payment, id: 'deleted', deleted: 1 },
        ...Array.from({ length: 20 }, (_, i) => ({ ...payment, id: 'duplicate' + i, rev: 2 })),
      ],
    })
    const select = h.select
    h.select = (table, query) => {
      expect(Object.values(scopeFilter(table, query).params)).toEqual(expect.arrayContaining(['USD', 125]))
      expect(query.limit).toBe(11)
      return select(table, query)
    }
    const command = planPersonal(h, 'capture', { activities: [{
      key: 'activity', title: '核对收款', occurredAt: '2026-11-10',
      transactions: [{ ...payment, key: 'txn', fact: 'occurred', duplicateDecision: 'new' }],
    }] }, 'gen', 'request_many')
    expect(command.result).toMatchObject({ duplicateEvidence: [{
      truncated: true,
      candidates: Array.from({ length: 10 }, (_, i) => ({ id: 'duplicate' + i, revision: 2 })),
    }] })
  })
  it('联系人收支使用指定时区的聚合范围，金额和总条数受限', () => {
    const h = fixture({ customers: [{ id: 'c' }], links: [
      { id: 'edge', fromType: 'transactions', fromId: 'payment', toType: 'customers', toId: 'c' },
    ] })
    const range = { contactId: 'c', from: '2026-11-10', to: '2026-11-10' }
    const utc = financeSelection(h, { ...range, timeZone: 'UTC' })
    expect(utc.ids).toEqual(['payment'])
    expect(utc.from).toBe(Date.parse('2026-11-10T00:00:00Z'))
    expect(utc.to).toBe(Date.parse('2026-11-10T23:59:59.999Z'))
    expect(financeSelection(h, range).to).toBe(Date.parse('2026-11-10T15:59:59.999Z'))
    const group = { id: 'CNY', currency: 'CNY', incomeMinor: 500, expenseMinor: 123, count: 4 }
    h.select = (table, query) => {
      expect(table).toBe('transactions')
      expect(query).toEqual({ ...utc, projection: 'totals', limit: 4 })
      return [group]
    }
    expect(financeSummary(h, utc)).toEqual({ totalMatched: 4, totals: { CNY: { incomeMinor: 500, expenseMinor: 123, count: 4 } } })
    h.select = () => [{ ...group, incomeMinor: Number.MAX_SAFE_INTEGER + 1 }]
    expect(() => financeSummary(h, utc)).toThrow(/MONEY_RANGE/)
    h.select = () => [{ ...group, count: 20001 }]
    expect(() => financeSummary(h, utc)).toThrow(/LIMIT_EXCEEDED/)
  })
  it('联系人和事项过滤发生在分页前，旧匹配记录不会被较新无关流水遮掉', () => {
    const h = fixture({ customers: [{ id: 'c' }], projects: [{ id: 'p' }], transactions: [...Array.from({ length: 30 }, (_, i) => ({ id: 'unrelated' + i, deleted: 0, occurredAt: 100 + i, currency: 'CNY', amountMinor: 1 })), { id: 'target', deleted: 0, occurredAt: 1, currency: 'CNY', amountMinor: 100 }], links: [{ id: 'l1', fromType: 'transactions', fromId: 'target', toType: 'customers', toId: 'c' }, { id: 'l2', fromType: 'transactions', fromId: 'target', toType: 'projects', toId: 'p' }] })
    expect(eventFeed(h, { contactId: 'c', topicId: 'p' }, 2).map(r => r.sourceId)).toEqual(['target'])
    expect(() => eventFeed(h, { contactId: 'c', topicId: 'wrong' }, 2)).toThrow(/NOT_FOUND/)
  })
  it('查询范围内未呈现关联活动时仍保留真实收款投影', () => {
    const h = fixture({ customers: [{ id: 'c' }, { id: 'd' }], activities: [{ id: 'a', deleted: 0, occurredAt: 1, title: '旧事件' }], transactions: [{ id: 't', deleted: 0, occurredAt: 100, amountMinor: 100, currency: 'CNY' }], links: [{ id: 'l1', deleted: 0, fromType: 'activities', fromId: 'a', toType: 'customers', toId: 'd' }, { id: 'l2', deleted: 0, fromType: 'transactions', fromId: 't', toType: 'customers', toId: 'c' }, { id: 'l3', deleted: 0, fromType: 'activities', fromId: 'a', toType: 'transactions', toId: 't' }] })
    expect(eventFeed(h, { contactId: 'c' }, 10).map(r => r.sourceId)).toEqual(['t'])
    expect(eventFeed(h, { from: 50, to: 150 }, 10).map(r => r.sourceId)).toEqual(['t'])
  })
  it('独立流水关键词在分页之前过滤，旧的唯一匹配不会被新记录遮掉',()=>{
    const h=fixture({transactions:[...Array.from({length:30},(_,i)=>({id:'new'+i,deleted:0,summary:'其它流水',occurredAt:100+i,currency:'CNY',amountMinor:100})),{id:'old-match',deleted:0,summary:'唯一关键词',occurredAt:1,currency:'CNY',amountMinor:100}]})
    expect(eventFeed(h,{q:'唯一关键词'},1).map(r=>r.sourceId)).toEqual(['old-match'])
  })
  it('ISO纠错保留原意图指纹，不能在归一化时修改输入',()=>{
    const input={changes:[{table:'todos',id:'todo',expectedRev:1,patch:{dueAt:'2026-11-20'}}]}
    const h=fixture({todos:[{id:'todo',rev:1,status:'todo'}]})
    const command=planPersonal(h,'amend',input,'generation','request_iso_date')
    expect(input.changes[0].patch.dueAt).toBe('2026-11-20')
    expect(command.writes[0].value?.dueAt).toBe(parseTime('2026-11-20'))
    expect(command.intent).toEqual({kind:'amend',input})
  })
  it('撤销预览拒绝变更历史健康分，保留普通联系人资料撤销', () => {
    const current = { id: 'contact', name: '现在的姓名', rev: 2, intimacy: { level: 'I7' } }
    const preview = (level: string) => {
      const h = fixture({
        customers: [current],
        operations: [{ id: 'old-edit', status: 'committed' }],
        operation_effects: [{
          id: 'old-effect', operationId: 'old-edit', tableName: 'customers', recordId: 'contact',
          action: 'update', afterRev: 2, before: { ...current, name: '之前的姓名', intimacy: { level } },
        }],
      })
      return planPersonal(h, 'undo', { operationId: 'old-edit' }, 'gen', 'undo-contact')
    }
    expect(() => preview('T1')).toThrow(/FEATURE_RETIRED.*联系人健康分/)
    expect(preview('I7').writes[0].value).toMatchObject({ name: '之前的姓名', intimacy: { level: 'I7' } })
  })
  it('事件清理拒绝连带删除仍被其他事实引用的附件',()=>{
    const h=fixture({activities:[{id:'event',rev:1}],attachments:[{id:'file',rev:1}],links:[{id:'one',fromType:'activities',fromId:'event',toType:'attachments',toId:'file'},{id:'two',fromType:'transactions',fromId:'payment',toType:'attachments',toId:'file'}]})
    expect(()=>planPersonal(h,'purge',{targets:[{table:'activities',id:'event',expectedRev:1}]},'generation','request_privacy')).toThrow(/PRIVACY_SCOPE_REQUIRED/)
  })
})
