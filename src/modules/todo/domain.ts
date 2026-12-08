/**
 * 待办领域常量与工具 —— 全站状态口径的唯一来源
 *
 * 背景（Issue #74 口径统一讨论）：
 * - status 收窄为两态：'todo' | 'done'，历史 'doing' 枚举已移除。
 * - 未完成判断统一用 isTodoOpen()，禁止各处手写 status !== 'done'。
 * - 状态文案统一用 todoStatusLabel()，禁止各模块自己写三元表达式。
 *
 * Issue #128 扩展：新增第三态 'voided'（已作废）——「作废」= 事项终止，
 * 与「删除」（软删、记录消失、不可恢复）严格区分：作废只置状态位、记录保留、
 * 可恢复，且**不算完成也不算未完成**（不计入完成率分母与逾期提醒）。
 * 定义三态判定并全部收口到本模块，任何模块不得内联 `status === 'done'` 之类的判据。
 */
import dayjs from 'dayjs'
import type { Todo } from '@/db/types'

/**
 * 业务日界固定为上海时区（与首页 `dashboard/calendar.ts` 的 `shanghaiDayKey` 同源）。
 *
 * ## 为什么不能用 `dayjs(ts).format('YYYY-MM-DD')`
 * 那是**设备本地时区**的日界。首页早已刻意固定上海日界（并有跨时区回归测试），
 * 待办中心却一直用本地时区 —— 设备时区不是上海时，跨零点前后会出现
 * 「同一条待办在首页算今天、在待办中心算已过期」的自相矛盾。
 * 日界判定一律走 `todoDayKey`，不再各处手写 `dayjs(...).format('YYYY-MM-DD')`。
 */
const SHANGHAI_DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })

/** 时间戳 → 上海日界下的 `YYYY-MM-DD`（全站日界判定的唯一入口） */
export function todoDayKey(timestamp: number): string {
  return SHANGHAI_DAY.format(timestamp)
}

/** 当前时刻的上海日界日期（`todayStr` 的唯一来源） */
export function todayKey(): string {
  return todoDayKey(Date.now())
}

/** 未完成判定：所有「未完成」口径的唯一入口（界面上就是「未完成」，无额外状态位） */
export function isTodoOpen(t: Pick<Todo, 'status'>): boolean {
  return t.status === 'todo'
}

/** 已完成判定：完成率/「今日已完成」统计的唯一口径 */
export function isTodoDone(t: Pick<Todo, 'status'>): boolean {
  return t.status === 'done'
}

/**
 * 已作废判定（Issue #128）：事项被显式终止。
 * 作废条目**不属于**未完成，也**不属于**已完成——既不催办、也不计入完成率。
 */
export function isTodoVoided(t: Pick<Todo, 'status'>): boolean {
  return t.status === 'voided'
}

/** 已结束判定：完成或作废（两者都是「不再是待办」的终态） */
export function isTodoFinished(t: Pick<Todo, 'status'>): boolean {
  return t.status !== 'todo'
}

/**
 * 状态文案：todo → 未完成 / done → 已完成 / voided → 已作废（Issue #148 后续）
 *
 * 为什么把 'todo' 的文案从「待处理」改成「未完成」：
 * 新建待办默认就是未完成，弹窗里再给一个「待处理」下拉，等于让用户在一个
 * 只有一个可选值的字段里做选择（Issue #148 反馈）。文案随之对齐界面用语：
 * 未完成 → 打勾完成 → 已完成，是一条动作链；「待处理」是状态位口吻，已弃用。
 */
export function todoStatusLabel(t: Pick<Todo, 'status'>): string {
  return t.status === 'done' ? '已完成' : t.status === 'voided' ? '已作废' : '未完成'
}

/**
 * 深链定位的视图选择：`/todo?focus=<id>` 跳进来时，**按目标自身状态**决定左栏视图。
 *
 * 为什么必须按状态切视图（Issue #128 三态口径的连带缺口）：
 * 「全部待办 / 收集箱 / 今天 / 最近七天」只装**未完成**条目，已完成/已作废是独立终态视图。
 * 而穿透入口（客户时间线鱼骨 / CRM 活动流）最常指向**终态**待办——
 * 若一律切到「全部待办」，目标会被挡在视图外，表现为「点进去跳了、但目标行不见」。
 *
 * @returns 'done' | 'voided' | 'all'（未找到目标时回 'all'，由调用方兜底滚动失败）
 */
export function resolveFocusViewKind(
  todos: readonly Pick<Todo, 'id' | 'status'>[],
  focusId: string | undefined,
): 'all' | 'done' | 'voided' {
  if (!focusId) return 'all'
  const target = todos.find((t) => t.id === focusId)
  if (!target) return 'all'
  return isTodoDone(target) ? 'done' : isTodoVoided(target) ? 'voided' : 'all'
}

/**
 * 待办详情深链：`/todo?focus=<todoId>`（Issue #162 收口）
 *
 * TodoPage 消费 focus 参数后：切到目标所在视图 → 滚动高亮 → **打开该条详情抽屉**。
 * 此前该深链在搜索 / CRM 时间线骨刺 / 工作台速记处置三处各写一遍
 * `encodeURIComponent`，本次收口到一处；财务凭证详情「查看待办详情」也改走本函数，
 * 与 `financeFocusPath` 同口径，避免「入口承诺详情、实际只落到列表」。
 */
export function todoFocusPath(todoId: string): string {
  return `/todo?focus=${encodeURIComponent(todoId)}`
}

/**
 * 深链定位的动作决策（缺陷 D10 / 功能测试 #162 的根因修复）。
 *
 * 背景：页面用 `useEffect` 消费 `?focus=`，而首帧 live query **尚未回填**（todos 为空）。
 * 旧实现无论命中与否都在 effect 里 `setSearchParams({}, { replace: true })` 清参——
 * 参数一清，数据回填后 effect 重跑时 `focusId`（由 searchParams 派生）已是 undefined，
 * 开头 `if (!focusId) return` 直接返回，**详情抽屉永不打开**。
 * 表现为「直接开深链 / ⌘K 点结果 → 只跳到列表、不进详情」。
 *
 * 所以把「清参」从**无条件**收紧为**仅在确实收尾时**：
 * - `open`   目标已在库中 → 打开详情抽屉 + 清参；
 * - `wait`   集合为空（数据未回填）→ **保留 focus 参数**，等下一轮 effect 重跑；
 * - `fallback` 数据已就绪但目标不在（记录被删 / id 不存在）→ 滚动兜底后清参收尾。
 *
 * 边界：库内**一条待办都没有**时给不存在的 id 会一直停在 `wait`（参数残留、但页面本就空态，
 * 无实际影响）；一旦有任何数据回填即转为 `fallback` 正常收尾。
 */
export type FocusAction = 'open' | 'wait' | 'fallback'

export function resolveFocusAction(todos: readonly Pick<Todo, 'id'>[], focusId: string): FocusAction {
  if (todos.some((t) => t.id === focusId)) return 'open'
  return todos.length === 0 ? 'wait' : 'fallback'
}

/**
 * 时间戳是否已写入（渲染层专用判据，2026-10-19）。
 *
 * 为什么需要它：`dueAt` / `completedAt` / `voidedAt` 在远端 PocketBase 是 **number 字段、
 * 缺省落 0**，本地类型却标成可选（`number | undefined`）。渲染层惯用的
 * `{t.dueAt && <div>截止 …</div>}` 在 `0` 时判据为假没错，但**前提是它没被当表达式值渲染** ——
 * 一旦写成数组/children 里的元素（`{t.dueAt && <div>…</div>}` 在 JSX 里求值是 `0`），
 * React 会把 `0` **当文本渲染出来**，行里就凭空多出一个孤立的「0」
 * （用户 2026-10-19 截图：未设截止的待办在时间那一行显示「0」）。
 *
 * 判定收口到这里：0 / undefined / null / NaN 一律视为「未设置」，
 * 渲染层一律写 `hasTime(t.dueAt) && …`，不再手写 `t.dueAt &&`。
 */
export function hasTime(ts: number | null | undefined): ts is number {
  return typeof ts === 'number' && Number.isFinite(ts) && ts > 0
}

/**
 * 「今天」并集口径（今日截止 ∪ 逾期未完成）。
 *
 * ⚠️ **当前生产界面已不再使用本函数**：首页「今日待办」与待办中心「今天」视图都已收窄为
 * `isTodoDueToday`（只看今天），逾期条目改由待办中心「已过期」预设清单（`isTodoOverdue`）承载。
 * 保留本函数是因为它是两个子口径的**并集定义**，`dueOverdue.test.ts` / `voidStatus.test.ts`
 * 用它锁死「两组互斥且并集不变」这条领域不变式。
 * 作废条目（Issue #128）不进本口径：事项已终止，不再催办、不计逾期。
 */
export function isDueToday(t: Pick<Todo, 'status' | 'dueAt'>, todayStr: string): boolean {
  if (!isTodoOpen(t) || !t.dueAt) return false
  return todoDayKey(t.dueAt) <= todayStr
}

/**
 * 「逾期」判定（Issue #134 四轮：今日到期与逾期分开展示；五轮改为**按天**口径）。
 *
 * 逾期 = 未完成 **且** 截止日期是**今天之前的一个自然日**（`YYYY-MM-DD < todayStr`）。
 *
 * 为什么按天而不是按时刻：按时刻判定时，今天上午 09:00 的待办一到下午就跳进「逾期」组，
 * 用户口径里的「逾期」是**过了期限还没交**（跨天欠账），不是「当天的钟点过了」——
 * 当天的钟点过了仍在「今日到期」里按计划推进即可，跨天未完成才叫逾期。
 * 按天判定同时让「逾期天数」有唯一、稳定的语义（今天 - 截止日），
 * 不再随时分秒跳动，也不再让当天的分组在两列之间来回横跳。
 */
export function isTodoOverdue(
  t: Pick<Todo, 'status' | 'dueAt'>,
  todayStr: string = todayKey(),
): boolean {
  if (!isTodoOpen(t) || !t.dueAt) return false
  return todoDayKey(t.dueAt) < todayStr
}

/**
 * 「今日到期」判定：未完成 + 截止落在今天这一自然日（含今日已过点的条目）。
 *
 * **这是首页「今日待办」与待办中心「今天」视图的唯一口径**（只看今天，不含逾期）。
 * 与 isTodoOverdue 按天天然互斥（今天 vs 今天之前），不会同时命中；
 * 今日已过点的条目仍留在本组（按计划推进），只有跨天未完成才进「已过期」。
 */
export function isTodoDueToday(
  t: Pick<Todo, 'status' | 'dueAt'>,
  todayStr: string,
): boolean {
  if (!isTodoOpen(t) || !t.dueAt) return false
  return todoDayKey(t.dueAt) === todayStr
}

/**
 * 逾期天数（自然日，>= 1）：今天 - 截止日，按日期差计算（不含时分，避免跨小时抖动）。
 * 仅供「已逾期 N 天」这类催办文案使用；逾期判定本身用 isTodoOverdue。
 */
export function overdueDays(
  t: Pick<Todo, 'status' | 'dueAt'>,
  todayStr: string = todayKey(),
): number {
  if (!isTodoOverdue(t, todayStr) || !t.dueAt) return 0
  // 两端都是上海日界下的日期串，dayjs 解析无时区日期串不会引入偏移
  return dayjs(todayStr).diff(todoDayKey(t.dueAt), 'day')
}
