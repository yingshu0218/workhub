import { moneySummary } from '@/modules/finance/money'
import { useMemo } from 'react'
import dayjs from 'dayjs'
import { db } from '@/db/db'
import { storage } from '@/storage'
import { nextSortOrder, reorderBySortOrder } from '@/repositories/sortOrder'
import { groupTxnLinks, txnLinksOf } from '@/modules/finance/links'
import { useQuery } from '@/queries/hooks'
import { newId } from '@/repositories'
import type { Customer, Transaction } from '@/db/types'

export interface CustomerListStats {
  /** 可见客户总数（已剔除黑名单屏蔽集） */
  total: number
  /** 本月新建档案数 */
  newThisMonth: number
  /** 待跟进：超 7 天未联系（含从未联系） */
  staleFollowUp: number
  /** 待回收款：关联客户「收入 且 待对账」流水的金额合计 */
  pendingReceivable: string
  /** 待回收款中金额最大一笔的「客户名 · 摘要」；无待收款时为 null（卡片副标题用） */
  topReceivable: string | null
}

/** 待跟进判定天数 —— 卡片文案「超 N 天未联系」与判据必须同源，故提常量而非两处写死 */
export const STALE_FOLLOW_UP_DAYS = 7

/** 跨可见客户汇总待对账收入。一笔流水即使关联多位客户，也只汇总一次。 */
export function useCustomerListStats(visible: Customer[]): CustomerListStats {
  const ids = visible.map((c) => c.id)
  // 依赖用 join 后的 key 而非 ids 数组：调用方每次渲染都新建数组，直接依赖会无限重算
  const key = ids.join(',')
  const receivables = useQuery<(Transaction & { customerId: string })[]>(
    async () => {
      if (ids.length === 0) return []
      const idSet = new Set(ids)
      // 关联已迁 links（v15）：related link 索引展开（关联客户命中 idSet 才计入）
      const txnIndex = groupTxnLinks(await db.links.where('kind').equals('related').toArray())
      const rows = await db.transactions
        .filter((t) => !t.deleted && t.type === 'income' && t.status === '待对账')
        .toArray()
      // 金额按实体 ID 计一次；多联系人只影响可见范围，不能复制财务事实。
      return rows.flatMap(t => {
        const customerId = txnLinksOf(txnIndex, t.id).customerIds.find(id => idSet.has(id))
        return customerId ? [{...t, customerId}] : []
      })
    },
    [key],
  )

  return useMemo(() => {
    const monthStart = dayjs().startOf('month').valueOf()
    const staleBefore = Date.now() - STALE_FOLLOW_UP_DAYS * 86_400_000
    const list = receivables ?? []
    const nameOf = new Map(visible.map((c) => [c.id, c.name]))
    const top = list.reduce<(typeof list)[number] | null>(
      (best, r) => (best && best.amount >= r.amount ? best : r),
      null,
    )
    return {
      total: visible.length,
      newThisMonth: visible.filter((c) => c.createdAt >= monthStart).length,
      staleFollowUp: visible.filter((c) => !c.lastContactAt || c.lastContactAt < staleBefore).length,
      pendingReceivable: moneySummary(list, 'income'),
      topReceivable: top ? `${nameOf.get(top.customerId) ?? '未知客户'} · ${top.summary}` : null,
    }
  }, [visible, receivables])
}

// 客户建档 + 跨模块关联初始化已下沉到 repositories（§9.6 不变式 / P1 第 2 步）。
// 此处 re-export 保持 UI 侧引用路径不变，消双份实现。
export { createCustomerWithInit, type CustomerInitOptions } from '@/repositories'

// ─────────────────────────── 自定义客户分组（Issue #63 收敛稿） ───────────────────────────

import type { CustomerGroup, Link, TrashSnapshot } from '@/db/types'
import { customerInGroup } from '@/db/types'
import { cascadeSoftDeleteLinks, memberIndexOf } from '@/repositories/links'

/** 订阅自定义分组（按 sortOrder 排序，过滤软删） */
export function useCustomerGroups(): CustomerGroup[] {
  const groups = useQuery<CustomerGroup[]>(async () => {
    const all = await db.customerGroups.toArray()
    return all.filter((g) => !g.deleted).sort((a, b) => a.sortOrder - b.sortOrder)
  }, [])
  return groups ?? []
}

/**
 * 客户 → 手动分组归属索引（Phase 3 读侧收口）：Map<customerId, groupId>，
 * liveQuery 订阅 links —— 拖拽/级联/恢复/同步对 member link 的任何变更都自动重渲染。
 * 只覆盖 manual 语义（rule 组是标签视图，不消费 member link —— 裁决 C）。
 */
export function useCustomerGroupIdOf(): Map<string, string> {
  const rows =
    useQuery<Link[]>(
      () =>
        db.links
          .where('kind')
          .equals('member')
          .filter((l) => !l.deleted && l.fromType === 'customers' && l.toType === 'customerGroups')
          .toArray(),
      [],
    ) ?? EMPTY_GROUP_MEMBER_ROWS
  return memberIndexOf(rows)
}

const EMPTY_GROUP_MEMBER_ROWS: Link[] = []

/** 各分组实时命中人数（本地量级无压力；不落快照，改 tag 即进出组）。
 *  Phase 3 双轨：manual 组按 member 索引计数（groupIdOf 注入），rule 组按标签匹配。 */
export function useCustomerGroupCounts(
  customers: Customer[],
  groups: CustomerGroup[],
  groupIdOf: Map<string, string>,
): Record<string, number> {
  return useMemo(() => {
    const map: Record<string, number> = {}
    for (const g of groups) {
      const kind = g.kind ?? 'rule'
      map[g.id] =
        kind === 'manual'
          ? customers.filter((c) => groupIdOf.get(c.id) === g.id).length
          : customers.filter((c) => customerInGroup(c, g)).length
    }
    return map
  }, [customers, groups, groupIdOf])
}

/**
 * 拖拽落点的索引修正（纯函数，可测）。
 *
 * **先把源项从数组里摘掉，再按目标索引插入** —— 否则 `from < to` 时目标项会因源项
 * 被摘除而整体前移一位，表现为「往下拖一格只挪了半格 / 拖不动」。
 * 与 `/todo`（清单）和 `/finance`（账本）两处的实现同一口径，避免三处各写一遍。
 */
export function moveInOrder(ids: readonly string[], from: number, to: number): string[] {
  const next = [...ids]
  const [moved] = next.splice(from, 1)
  next.splice(from < to ? to - 1 : to, 0, moved)
  return next
}

/**
 * 拖拽排序：按传入的 id 顺序重写 sortOrder（用例 #34）。
 *
 * 与 `reorderTodoLists` 同款纪律：**同事务内改记录 + 入同步队列**，
 * 否则本地顺序变了但推不上服务端，换设备就回到旧顺序（本项目最容易踩的同步坑）。
 * `sortOrder` 字段早在 Issue #63 就已在模型与服务端集合里（customerGroups），
 * 缺的只是「改它的入口」—— 本函数补上写入侧，UI 侧在 CrmPage 的分组栏。
 *
 * ⚠️ 写入经 `storage.transaction`（StorageAdapter 原语），不直写 Dexie
 * —— 审计 P1（2026-10-21）：模块直写 `db.transaction` 的 30 处不随存储迁移。
 */
export async function reorderCustomerGroups(orderedIds: string[]): Promise<void> {
  await reorderBySortOrder('customerGroups', orderedIds)
}

/** 新建分组（同事务入同步队列，走 TodoList 先例） */
export async function createCustomerGroup(input: {
  name: string
  includeTags: string[]
  excludeTags: string[]
  /** 分组模式（2026-10-17 双模式）：缺省 rule 兼容旧调用方 */
  kind?: 'manual' | 'rule'
}): Promise<CustomerGroup> {
  const now = Date.now()
  const group: CustomerGroup = {
    id: newId('cg'),
    name: input.name.trim(),
    kind: input.kind ?? 'rule',
    includeTags: input.includeTags,
    excludeTags: input.excludeTags,
    // 尾值走收口实现（max+1，非 length —— length 在删除后会产生重号，见 repositories/sortOrder.ts）
    sortOrder: await nextSortOrder('customerGroups'),
    createdAt: now,
    updatedAt: now,
    deleted: 0,
    rev: 1,
  }
  await storage.transaction(['customerGroups', 'syncQueue'], async (tx) => {
    await tx.put('customerGroups', group)
    await tx.enqueue('customerGroups', group.id, 'upsert', now)
  })
  storage.requestSync()
  return group
}

/** 更新分组（改名 / 改规则） */
export async function updateCustomerGroup(
  id: string,
  patch: Partial<Pick<CustomerGroup, 'name' | 'includeTags' | 'excludeTags' | 'kind'>>,
): Promise<void> {
  const now = Date.now()
  await storage.transaction(['customerGroups', 'syncQueue'], async (tx) => {
    const prev = await tx.get<CustomerGroup>('customerGroups', id)
    if (!prev || prev.deleted) return
    await tx.put('customerGroups', { ...prev, ...patch, updatedAt: now, rev: prev.rev + 1 })
    await tx.enqueue('customerGroups', id, 'upsert', now)
  })
  storage.requestSync()
}

/**
 * 删除分组（Phase 3 集合层版：manual 成员 = member link，删除即统一墓碑化）。
 *
 * rule 组本无存储成员（标签视图），member 清扫对它是 no-op —— 与 manual 组同一实现。
 * 快照 `cascadeLinkIds` 留档：恢复分组时两端存活的成员关系逐条复活。
 */
export async function deleteCustomerGroup(id: string): Promise<void> {
  const now = Date.now()
  await storage.transaction(['customerGroups', 'links', 'syncQueue'], async (tx) => {
    const prev = await tx.get<CustomerGroup>('customerGroups', id)
    if (!prev || prev.deleted) return
    const cascadeLinkIds = await cascadeSoftDeleteLinks(tx, [{ type: 'customerGroups', id }], now)
    const trashSnapshot: TrashSnapshot = {
      children: [],
      links: [],
      ...(cascadeLinkIds.length ? { cascadeLinkIds } : {}),
    }
    await tx.update('customerGroups', id, {
      deleted: 1,
      updatedAt: now,
      rev: prev.rev + 1,
      deletedAt: now,
      restoredAt: undefined,
      trashSnapshot,
    })
    await tx.enqueue('customerGroups', id, 'delete', now)
  })
  storage.requestSync()
}

/** tag 实时聚合联想：从现有客户 tags distinct 出热门标签（按出现次数降序），录入与配组界面共用 */
export function useTagSuggestions(customers: Customer[], exclude: string[] = []): string[] {
  return useMemo(() => {
    const counts = new Map<string, number>()
    for (const c of customers) {
      for (const t of c.tags ?? []) {
        counts.set(t, (counts.get(t) ?? 0) + 1)
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([t]) => t)
      .filter((t) => !exclude.includes(t))
  }, [customers, exclude])
}
