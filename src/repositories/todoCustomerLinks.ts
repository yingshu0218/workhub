import type { Row } from '@/commands/core'
import type { Scope } from '@/commands/scope'
import type { Link, LinkMeta } from '@/db/types'
import { buildLinkId } from './linkId'

// 个人命令运行在 PB，不能从这里引入 Dexie 或 StorageAdapter。
export function todoCustomerScope(todoId: string): Scope {
  return {
    where: { kind: 'related', deleted: 0 },
    anyOf: [
      { fromType: 'todos', fromId: todoId, toType: 'customers' },
      { toType: 'todos', toId: todoId, fromType: 'customers' },
    ],
  }
}

/** 同一对端点可由活动、人工或存量数据产生。仅新协议明确标记的唯一主边随 customerId 变更。 */
export function todoCustomerLinks<T extends Link | Row>(rows: readonly T[], todoId: string, customerId: unknown) {
  const links: { link: T; id: string }[] = []
  const generated: T[] = []
  for (const link of rows) {
    if (link.deleted || link.kind !== 'related') continue
    if (link.fromType === 'todos' && link.fromId === todoId && link.toType === 'customers') {
      links.push({ link, id: String(link.toId) })
      if ((link.meta as LinkMeta | undefined)?.sourceKind === 'todo_primary') generated.push(link)
    } else if (link.toType === 'todos' && link.toId === todoId && link.fromType === 'customers') {
      links.push({ link, id: String(link.fromId) })
    }
  }
  const candidate = generated.length === 1 ? generated[0] : undefined
  const primary = typeof customerId === 'string' && customerId && candidate?.toId === customerId &&
    candidate.id === buildLinkId({ type: 'todos', id: todoId }, { type: 'customers', id: customerId }, 'related')
    ? candidate : undefined
  const independent = links.filter(entry => entry.link !== primary)
  // 旧的单客户记录不需要补边。已经有独立来源的客户也不能被改成跟随主客户的关系。
  const needsPrimary = (next: string) => links.length > 0 && !independent.some(entry => entry.id === next)
  return { primary, independent, needsPrimary }
}
