import dayjs from 'dayjs'
import type { Customer, Todo, Transaction, Note } from '@/db/types'
import { normalizeTodoPriority, todoPriorityFullLabel } from '@/modules/todo/priority'
import { isTodoOpen, isTodoOverdue, isTodoDueToday, overdueDays } from '@/modules/todo/domain'
import { isCustomerBlacklisted } from '@/modules/crm/blacklist'

/**
 * 灵感闪现规则引擎（Phase 6 · 戒点①：权重一律从源记录推导，不存快照）
 * 候选源：已过期待办（高/重要紧急权重最高）/ 今日到期待办 / 待对账交易 /
 *        久未跟进客户（距上次联系的天数）/ 沉睡笔记（30 天未更新）
 * 每类候选输出 理由文案 + 关联实体上下文 + 匹配合度%（原始分对最高分归一化）
 *
 * 待办的「已过期 / 今日到期」判定统一走 `@/modules/todo/domain` 的**按天**口径，
 * 与待办中心「已过期」「今天」两个清单保持一致（见 buildCandidates 内注释）。
 */

export type CandidateKind =
  'overdue-todo' | 'due-todo' | 'reconciliation' | 'stale-customer' | 'stale-note'

export interface CandidateContext {
  icon: string
  label: string
  value: string
}

export interface InspirationCandidate {
  id: string
  kind: CandidateKind
  title: string
  reason: string
  /** 原始权重分 */
  score: number
  /** 匹配合度 0-100（score / 最高分 归一化） */
  match: number
  /** 可执行动作挂点 */
  todoId?: string
  customerId?: string
  /** 沉睡笔记候选：跳转 /notes/:id */
  noteId?: string
  /** 关联实体上下文（客户 · 款项 · 笔记） */
  context: CandidateContext[]
}

/**
 * 优先级权重（Issue #148 后续）：四档「重要 × 紧急」直接给基础分——
 * 高（重要紧急）最高，中（重要不紧急）次之，低（不重要紧急）再次，无（都不）最低。
 * 真实权重走 `todoPriorityWeight` 单一来源，本表只做引擎内的固定基准入口。
 */
const PRIORITY_BASE: Record<Todo['priority'], number> = {
  high: 100,
  mid: 75,
  low: 55,
  none: 30,
}
/**
 * 降级原因文案（Issue #148 后续 · 上轮审计建议 8）：
 * 原文案里的「商业影响最高」只在「高（重要紧急）」档才成立，低/无档照样输出这句话
 * 会与档位语义打架。改为按档位取一句**与象限自洽**的影响描述，档位本身仍由
 * `todoPriorityFullLabel` 单独展示，两者不互相替代。
 */
const PRIORITY_IMPACT_HINT: Record<Todo['priority'], string> = {
  high: '影响最直接，别排期',
  mid: '长期价值最高，排进计划即可',
  low: '催得急但价值有限，能交就交',
  none: '不催办，有空再处理即可',
}
export interface EngineInput {
  todos: Todo[]
  transactions: Transaction[]
  customers: Customer[]
  notes: Note[]
  /**
   * 客户 → 首篇提及该客户的笔记（mentions 迁 links 后由调用方从 mention link 索引构建，
   * 引擎保持纯函数、不做 I/O）。值为 undefined 表示该客户没有被任何笔记提及。
   */
  notesByCustomerMention: Map<string, Note>
  /**
   * 流水 → 关联客户 id（related 迁 links 后由调用方从 link 索引构建；对账候选的
   * 「往来客户」上下文用）。缺省条目 = 该流水未关联任何客户。
   */
  txnCustomerIdsById: Map<string, string[]>

}

function buildCandidates(input: EngineInput): InspirationCandidate[] {
  const now = Date.now()
  const todayStr = dayjs(now).format('YYYY-MM-DD')
  const customersById = new Map(input.customers.map((c) => [c.id, c]))
  const candidates: InspirationCandidate[] = []

  // ── 待办类：已过期（权重最高）与今日到期 ──
  // ⚠️ 口径必须走领域层的**按天**判定（isTodoOverdue / isTodoDueToday），不能用
  // `now - dueAt > 0` 按时刻算：按时刻算时，「今天上午到期」的条目下午就在这里报
  // 「截止已过」，而待办中心「已过期」清单按天口径根本不收它 —— 同一条待办在两个
  // 页面给出互相矛盾的分类，用户在待办中心找不到灵感页推荐的那条。
  for (const t of input.todos) {
    if (!isTodoOpen(t)) continue
    if (!t.dueAt) continue
    const overdueMs = now - t.dueAt
    const customer = t.customerId ? customersById.get(t.customerId) : undefined

    const context: CandidateContext[] = []
    if (customer)
      context.push({
        icon: 'group',
        label: '关联客户',
        value: `${customer.name} · ${customer.company}`,
      })
    const relatedNote = customer ? input.notesByCustomerMention.get(customer.id) : undefined
    if (relatedNote)
      context.push({ icon: 'description', label: '前置笔记', value: relatedNote.title })
    if (t.ledgerId)
      context.push({ icon: 'account_balance_wallet', label: '关联账本', value: t.ledgerId })

    if (isTodoOverdue(t, todayStr)) {
      // 按天口径下恒 >= 1（跨天欠账才算过期）
      const days = overdueDays(t, todayStr)
      // 存量 P1/P2/P3 先归一化再取权重，避免旧数据在引擎里拿到 undefined 分数
      const score = PRIORITY_BASE[normalizeTodoPriority(t.priority)] + Math.min(40, days * 8)
      candidates.push({
        id: `cand-todo-${t.id}`,
        kind: 'overdue-todo',
        title: t.title,
        reason: `已过期 ${days} 天 · ${todoPriorityFullLabel(t.priority)} · ${PRIORITY_IMPACT_HINT[normalizeTodoPriority(t.priority)]}`,
        score,
        match: 0,
        todoId: t.id,
        customerId: t.customerId,
        context,
      })
    } else if (isTodoDueToday(t, todayStr)) {
      // 今日到期（含今日已过点的条目）：与待办中心「今天」同口径，不再按时刻拆成两半
      const hoursLeft = Math.max(0, Math.floor(overdueMs / -3600_000))
      const score = PRIORITY_BASE[normalizeTodoPriority(t.priority)] * 0.8 + Math.max(0, 20 - hoursLeft)
      candidates.push({
        id: `cand-todo-${t.id}`,
        kind: 'due-todo',
        title: t.title,
        reason:
          hoursLeft > 0
            ? `今天 ${dayjs(t.dueAt).format('HH:mm')} 截止 · 剩余 ${hoursLeft} 小时 · ${todoPriorityFullLabel(t.priority)}`
            : `今天 ${dayjs(t.dueAt).format('HH:mm')} 截止 · 今日内完成 · ${todoPriorityFullLabel(t.priority)}`,
        score,
        match: 0,
        todoId: t.id,
        customerId: t.customerId,
        context,
      })
    }
  }

  // ── 待对账交易 ──
  for (const txn of input.transactions) {
    if (txn.status !== '待对账') continue
    const hangDays = Math.floor((now - txn.occurredAt) / 86400_000)
    const score = 60 + Math.min(35, txn.amount / 6000) + Math.min(15, Math.max(0, hangDays) * 2)
    const context: CandidateContext[] = [
      {
        icon: 'payments',
        label: '金额',
        value: `¥${txn.amount.toLocaleString('zh-CN')} · ${txn.channel}`,
      },
    ]
    // 多关联（Issue #140）：一笔款可能同时挂多个客户，往来客户一行汇总展示（弱引用失效的直接跳过）
    const linkedCustomers = (input.txnCustomerIdsById.get(txn.id) ?? [])
      .map((id) => customersById.get(id))
      .filter((c): c is Customer => !!c)
    if (linkedCustomers.length > 0)
      context.push({
        icon: 'group',
        label: '往来客户',
        value: linkedCustomers.map((c) => `${c.name} · ${c.company}`).join('、'),
      })
    candidates.push({
      id: `cand-txn-${txn.id}`,
      kind: 'reconciliation',
      title: txn.summary,
      reason: `待对账 ¥${txn.amount.toLocaleString('zh-CN')} · 挂账 ${Math.max(0, hangDays)} 天，账实待核对`,
      score,
      match: 0,
      // 候选动作挂点保留单值（跳转目标只有一个）：取首个关联客户
      customerId: linkedCustomers[0]?.id,
      context,
    })
  }

  // 七天以上未联系，既有黑名单保留免打扰。
  for (const c of input.customers) {
    if (isCustomerBlacklisted(c)) continue
    const days = c.lastContactAt ? Math.floor((now - c.lastContactAt) / 86400_000) : Infinity
    if (days < 7) continue
    const score = Math.min(90, days * 2)
    const context: CandidateContext[] = []
    const note = input.notesByCustomerMention.get(c.id)
    if (note) context.push({ icon: 'description', label: '相关笔记', value: note.title })
    candidates.push({
      id: `cand-customer-${c.id}`,
      kind: 'stale-customer',
      title: `跟进 ${c.preferredName || c.name}`,
      reason: c.lastContactAt ? `已 ${days} 天未联系` : '还没有联系记录',
      score,
      match: 0,
      customerId: c.id,
      context,
    })
  }

  // ── 沉睡笔记：updatedAt 距今 > 30 天的笔记作为候选类型补充 ──
  for (const n of input.notes) {
    if (!n.updatedAt) continue
    const days = Math.floor((now - n.updatedAt) / 86400_000)
    if (days <= 30) continue
    const score = Math.min(55, days * 1.5)
    const context: CandidateContext[] = []
    if (n.tags.length > 0)
      context.push({ icon: 'sell', label: '笔记标签', value: n.tags.map((t) => `#${t}`).join(' ') })
    candidates.push({
      id: `cand-note-${n.id}`,
      kind: 'stale-note',
      title: n.title || '未命名笔记',
      reason: `笔记已沉睡 ${days} 天 · 回顾沉淀或归档，保持文库活性`,
      score,
      match: 0,
      noteId: n.id,
      context,
    })
  }

  // 归一化：match = score / 最高分 → 百分比（封顶 98）
  const top = candidates.reduce((m, c) => Math.max(m, c.score), 0)
  for (const c of candidates) {
    c.match = top > 0 ? Math.max(40, Math.min(98, Math.round((98 * c.score) / top))) : 60
  }
  return candidates.sort((a, b) => b.score - a.score)
}

export default buildCandidates
