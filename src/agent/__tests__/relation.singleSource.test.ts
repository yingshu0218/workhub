/**
 * 客户关系写入单一来源回归（审计整改）
 *
 * 背景：`crm_addRelation` 此前**手写** `db.customers.update` + `db.syncQueue.add`，
 * 与 UI 的 `customerRepo.put` 形成两套盖章/入队实现，且**漏了 `syncEngine.requestSync()`**
 * ——落库后不会立即触发推送，只能等 30s 心跳，表现为「AI 建的关系在别的设备上迟迟不出现」。
 * 现收口到 `repositories.addCustomerRelation`，UI 与 agentOps 共用同一实现。
 *
 * 本测试锁死三条：
 *   ① 双向落两侧（A/B 各一条，B 反向指回 A）；
 *   ② 幂等：同 目标+语义 重复调用不重复写（deduped=true，两侧条数不变）；
 *   ③ 落库即入同步队列（每条客户各一条 upsert），证明走的是仓储层而非裸写。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { db } from '@/db/db'
import { crm_createCustomer, crm_addRelation, link_link, link_unlink } from '../executor'
import { saveCustomer } from '@/repositories'
import { syncEngine } from '@/sync/engine'

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
})

async function mkCustomer(name: string): Promise<string> {
  const r = await crm_createCustomer({ name })
  expect(r.ok, r.error).toBe(true)
  return (r.data as { customerId: string }).customerId
}


/** 该客户的 relation link 视图（v15 起关系在 links，canonical 一条记录两端可见） */
async function relationsOf(customerId: string) {
  const rows = (await db.links.where('kind').equals('relation').toArray()).filter(
    (l) => !l.deleted && (l.fromId === customerId || l.toId === customerId),
  )
  return rows.map((l) => ({
    id: l.id,
    targetId: l.fromId === customerId ? l.toId : l.fromId,
    label: (l.meta?.label as string | undefined) ?? '',
  }))
}

describe('客户关系写入：单一来源 + 双向 + 幂等 + 入队', () => {
  it('① 双向落两侧（B 侧反向指回 A）', async () => {
    const a = await mkCustomer('关系甲')
    const b = await mkCustomer('关系乙')
    const r = await crm_addRelation({ customerId: a, targetId: b, label: '转介绍人' })
    expect(r.ok, r.error).toBe(true)

    // v15 起关系是 canonical link（一条记录），A/B 两侧视图各自展开一条
    const ra = await relationsOf(a)
    const rb = await relationsOf(b)
    expect(ra).toHaveLength(1)
    expect(rb).toHaveLength(1)
    expect(ra[0].targetId).toBe(b)
    expect(rb[0].targetId).toBe(a)
  })

  it('② 幂等：同 目标+语义 重复调用不重复写，deduped=true', async () => {
    const a = await mkCustomer('幂等甲')
    const b = await mkCustomer('幂等乙')
    const first = await crm_addRelation({ customerId: a, targetId: b, label: '同一公司' })
    expect(first.ok, first.error).toBe(true)
    expect((first.data as { deduped: boolean }).deduped).toBeFalsy()

    const second = await crm_addRelation({ customerId: a, targetId: b, label: '同一公司' })
    expect(second.ok, second.error).toBe(true)
    expect((second.data as { deduped: boolean }).deduped).toBe(true)

    // 重复调用不产生第二条 link（确定性 id 幂等）
    expect(await relationsOf(a)).toHaveLength(1)
    expect(await relationsOf(b)).toHaveLength(1)
  })

  it('③ 落库即入同步队列（走仓储层，非裸写）', async () => {
    const a = await mkCustomer('入队甲')
    const b = await mkCustomer('入队乙')
    // 清掉建档产生的队列，只看本次关系写入
    await db.syncQueue.clear()
    const spy = vi.spyOn(syncEngine, 'requestSync').mockImplementation(() => {})

    const r = await crm_addRelation({ customerId: a, targetId: b, label: '上下游' })
    expect(r.ok, r.error).toBe(true)

    // v15 起关系写入的是 links 表的 upsert 队列（客户行不动，双侧镜像退役）
    const queued = await db.syncQueue.where('table').equals('links').toArray()
    expect(queued).toHaveLength(1)
    expect(queued[0].op).toBe('upsert')
    // 关键：必须触发同步（此前裸写实现漏掉这一步，只能等 30s 心跳）
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('④ 与自身建立关系被拒', async () => {
    const a = await mkCustomer('自环')
    const r = await crm_addRelation({ customerId: a, targetId: a, label: '转介绍人' })
    expect(r.ok).toBe(false)
  })

  it('通用建联、CRM 旧名和表单保留同一条边及来源，解绑后显式复活', async () => {
    const a = await mkCustomer('关系证据甲')
    const b = await mkCustomer('关系证据乙')
    const args = { fromType: 'customer', fromId: a, toType: 'customer', toId: b, kind: 'relation', label: '合作', category: 'project' }
    const created = await link_link(args)
    expect(created.ok, created.error).toBe(true)
    const id = String(created.data?.linkId)
    const meta = { label: '合作', category: 'project' as const, sourceActivityId: 'event-2', sourceActivityIds: ['event-1', 'event-2'], sourceKind: 'explicit' as const }
    await db.links.update(id, { meta })
    const original = await db.links.get(id)
    await db.syncQueue.clear()

    const reverse = { ...args, fromId: b, toId: a }
    expect((await link_link(reverse)).data?.linkId).toBe(id)
    expect((await crm_addRelation({ customerId: b, targetId: a, label: args.label, category: args.category })).data)
      .toEqual({ relationId: id, deduped: true })
    await saveCustomer((await db.customers.get(a))!, [{ targetId: b, label: args.label, category: 'project' }])
    expect(await db.links.get(id)).toEqual(original)
    expect(await db.links.count()).toBe(1)
    expect(await db.syncQueue.where('table').equals('links').count()).toBe(0)

    expect((await link_unlink(args)).ok).toBe(true)
    expect((await db.links.get(id))?.deleted).toBe(1)
    expect((await link_link(reverse)).data?.linkId).toBe(id)
    expect(await db.links.get(id)).toMatchObject({ deleted: 0, rev: original!.rev + 2, meta, restoredAt: expect.any(Number) })

    // 构造历史脏边，重复声明仍须验证两端。
    await db.customers.update(b, { deleted: 1 })
    expect((await link_link(args)).error).toMatch(/端点不存在/)
    expect((await crm_addRelation({ customerId: a, targetId: b, label: args.label, category: args.category })).ok).toBe(false)
  })
})
