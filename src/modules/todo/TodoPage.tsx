import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@/design-system/Icon'
import { useSearchParams } from 'react-router-dom'
import { useCollection, useSettings } from '@/queries/hooks'
import type { Todo, Customer, Project } from '@/db/types'
import { Button, Card, Chip, ConfirmDialog, EmptyState, PageHeader } from '@/design-system/ui'
import { chipTagStyle } from '@/design-system/ChipTagInput'
import { deriveTodoTitle, toTodoText, todoBodyPreview } from './title'
import {
  TODO_PRIORITY_LEVELS,
  TODO_PRIORITY_META,
  todoPriorityLabel,
  todoPriorityTone,
  isHighPriority,
  matchesPriorityFilter,
  sortTodosByPriority,
  type TodoPriority,
} from './priority'
import dayjs from 'dayjs'
import { toggleTodoDone, voidTodo, restoreTodo } from './toggle'
import { staggerStyle } from '@/shared/stagger'
import { ROW_EXIT_DURATION_MS, useRowExit } from '@/shared/useRowExit'
import { TodoDetailDrawer } from './TodoDetailDrawer'

/** 待办行的稳定取键（模块级常量：`useRowExit` 的 keyOf 必须是稳定引用） */
const todoKeyOf = (t: Todo): string => t.id
import {
  isTodoOpen,
  isTodoDone,
  isTodoVoided,
  isTodoDueToday,
  isTodoOverdue,
  todoDayKey,
  todayKey,
  overdueDays,
  hasTime,
  resolveFocusViewKind,
  resolveFocusAction,
} from './domain'
import {
  useTodoLists,
  useTodoListCounts,
  useTodoListIdOf,
  setTodoList,
  createTodoList,
  renameTodoList,
  deleteTodoListCascade,
  deleteTodoCascade,
  reorderTodoLists,
} from './hooks'

/**
 * 智能清单视图（Issue #128）：
 * - all/inbox/today/week：未完成口径（「全部待办」= 只看未完成，已完成/已作废不再混入）
 * - done/voided：新增的两个终态视图，分别只列已完成 / 已作废
 */
type Filter = 'all' | 'today' | 'overdue' | 'week' | 'inbox' | 'done' | 'voided'

export default function TodoPage() {
  const todos = useCollection<Todo>('todos')
  const lists = useTodoLists()
  const listCounts = useTodoListCounts()
  // 归属已迁 links（v16 member）：Map<todoId, listId> 索引代替行字段
  const listIdOf = useTodoListIdOf()
  // 归属展示用映射：列表行直接呈现客户/项目/清单，关联被级联解绑后可即时感知
  const customers = useCollection<Customer>('customers')
  const projects = useCollection<Project>('projects')
  const customerName = useMemo(
    () => new Map((customers ?? []).map((c) => [c.id, c.company || c.name])),
    [customers],
  )
  const projectName = useMemo(
    () => new Map((projects ?? []).map((p) => [p.id, p.name])),
    [projects],
  )
  const listName = useMemo(() => new Map(lists.map((l) => [l.id, l.name])), [lists])
  const [selKind, setSelKind] = useState<Filter>('all')
  // 优先级筛选（原 P1 紧急开关升级为四档任一，Issue #148 后续）
  const [chipPriority, setChipPriority] = useState<TodoPriority | null>(null)
  const [selListId, setSelListId] = useState<string | null>(null)
  const [editing, setEditing] = useState<Todo | null>(null)
  const [creating, setCreating] = useState(false)
  // 单条详情（Issue #162）：列表行点击打开只读详情抽屉，完整呈现内容/归属/关联业务/时间线
  const [detailId, setDetailId] = useState<string | null>(null)
  // 列表排序方向：按创建时间升序 / 降序
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  // 「逾期提醒」开关（设置 → 通知）：关闭后不再主动提示逾期，仅保留行内标记
  const settings = useSettings()
  const dueWarningOn = settings?.notifications?.todoDueWarning ?? true

  // 清单管理交互态
  const [creatingList, setCreatingList] = useState(false)
  const [newListName, setNewListName] = useState('')
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [dragId, setDragId] = useState<string | null>(null)
  // 删除二次确认（待办 / 清单），统一用应用风格弹窗替代原生 confirm
  const [confirmTodo, setConfirmTodo] = useState<Todo | null>(null)
  // 清单删除确认态：带上待解绑待办数，供弹窗展示口径
  const [confirmList, setConfirmList] = useState<{
    id: string
    name: string
    count: number
  } | null>(null)

  // 全局快捷指令入口：/todo?new=1 自动打开新建抽屉，打开后立即清掉参数避免返回/刷新重复触发
  const [searchParams, setSearchParams] = useSearchParams()
  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setCreating(true)
      setSearchParams({}, { replace: true })
    }
  }, [searchParams, setSearchParams])

  // 深链定位：/todo?focus=<todoId>（客户时间线鱼骨 / ⌘K 搜索 / 财务凭证穿透入口）——
  // 默认视图「今天」未必包含目标，先切到目标所在视图确保可见，滚动 + 高亮 + 挂临时 ring，
  // 并**直达单条详情抽屉**（Issue #162 收口）：深链语义就是「定位到这一条」，
  // 只切视图+滚动、不打开详情，入口承诺的详情仍要用户再点一次行，观感等同「点了没进去」。
  const focusId = searchParams.get('focus') ?? undefined
  const [focusRingId, setFocusRingId] = useState<string | null>(null)
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  useEffect(() => {
    if (!focusId) return
    // 深链定位：穿透入口（客户时间线鱼骨 / CRM 活动流）最常指向**终态**待办
    //（已完成 / 已作废），而「全部待办」视图只装未完成条目（Issue #128 三态口径），
    // 目标会被挡在视图外 —— 表现为「点进去跳了、但目标行不见」。
    // 修复：**按目标自身状态切到对应视图**（已完成 → done、已作废 → voided、未完成 → all），
    // 目标自然落在范围内；不给终态条目开并集口子，避免与「全部待办=只看未完成」口径打架。
    setSelListId(null)
    setSelKind(resolveFocusViewKind(todos, focusId))
    setChipPriority(null)
    // 该做什么由领域层决策（resolveFocusAction，缺陷 D10）：
    // 关键点是**清参只在确实收尾时**——首帧 todos 为空时清参会把 focus 参数吃掉，
    // 数据回填后 effect 重跑时 focusId 已成 undefined，详情抽屉永不打开（#162 的根因）。
    switch (resolveFocusAction(todos, focusId)) {
      case 'open':
        // 目标已在库中：直达详情抽屉（深链语义就是「定位到这一条」）
        setDetailId(focusId)
        setSearchParams({}, { replace: true })
        return
      case 'wait':
        // 数据尚未回填：**保留 focus 参数**，等 todos 到达后本 effect 因依赖变化重跑
        return
      default: {
        // 数据已就绪但目标不在（记录被删 / id 不存在）：滚动兜底 + 清参收尾，不留误导性参数
        const t = window.setTimeout(() => {
          const el = rowRefs.current.get(focusId)
          if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' })
            setFocusRingId(focusId)
            window.setTimeout(() => setFocusRingId(null), 2400)
          }
          setSearchParams({}, { replace: true })
        }, 0)
        return () => window.clearTimeout(t)
      }
    }
  }, [focusId, setSearchParams, todos])

  // 日界固定上海（与首页同源），不用设备本地时区
  const todayStr = todayKey()

  // 列表排序（缺陷 D12 / 用例 #158）：**档位一级 + 创建时间二级**——
  //   · 未完成口径视图：「高 → 中 → 低 → 无」，同档位内按创建时间（由排序按钮切升/降）；
  //   · 终态视图（已完成 / 已作废）：跳过档位一级，保持纯时间序。
  // 终态视图不参与档位排序的理由：事项已终结，档位不再有「立刻做 / 排进计划」的行动含义，
  // 这两个视图的实际用法是「回看最近完成 / 最近作废了什么」，时间序才对得上直觉；
  // 强行按档位排序会让回溯列表失去时间轴的意义。
  const sortedTodos = useMemo(() => {
    const terminal = (selKind === 'done' || selKind === 'voided') && !selListId
    if (terminal) {
      const list = [...todos]
      return list.sort((a, b) => {
        const d = (a.createdAt ?? 0) - (b.createdAt ?? 0)
        return sortDir === 'asc' ? d : -d
      })
    }
    return sortTodosByPriority(todos, sortDir)
  }, [todos, sortDir, selKind, selListId])
  // 三态口径统一走领域层（Issue #128），不再手写 status === 'done' 之类的判据
  const openTodos = sortedTodos.filter(isTodoOpen)
  const doneTodos = sortedTodos.filter(isTodoDone)
  const voidedTodos = sortedTodos.filter(isTodoVoided)
  // 逾期提醒（P1-2 死开关接通）：全局未完成且截止日早于今天（按天口径，Issue #134 五轮），
  // 按设置开关决定是否提示；已作废条目（Issue #128）不进逾期口径——事项已终止，不再催办
  const overdueTodos = useMemo(
    () => openTodos.filter((t) => isTodoOverdue(t, todayStr)),
    [openTodos, todayStr],
  )

  // 日历日边界：今天 = 今日截止（不含逾期）；最近七天 = [今天, +7天]（不含逾期）
  const weekEndStr = todoDayKey(Date.now() + 7 * 86_400_000)
  /**
   * 智能视图范围口径（Issue #128 重写）：
   * - 「全部待办 / 收集箱 / 今天 / 最近七天」只装**未完成**条目，已完成/已作废不再混入；
   * - 「已完成」「已作废」两个新视图是终态视图，只装对应状态，勾选框与操作按钮随之切换。
   * - 「已过期」是独立预设清单：逾期条目**只**在这里出现，不再混进「今天 / 最近七天」，
   *   与首页「今日待办只看今天」的口径保持一致。
   */
  const matchesSmart = (t: Todo): boolean => {
    // 终态视图：只认自己的状态，与日期/清单无关
    if (selKind === 'done') return isTodoDone(t)
    if (selKind === 'voided') return isTodoVoided(t)
    // 未完成视图：已完成/已作废一律排除
    if (!isTodoOpen(t)) return false
    if (selKind === 'all') return true
    if (selKind === 'inbox') return !listIdOf.get(t.id)
    if (!t.dueAt) return false
    const d = todoDayKey(t.dueAt)
    if (selKind === 'today') return isTodoDueToday(t, todayStr)
    // 「已过期」= 截止日早于今天的未完成条目（按天口径）；与「今天」天然互斥
    if (selKind === 'overdue') return isTodoOverdue(t, todayStr)
    if (selKind === 'week') return d >= todayStr && d <= weekEndStr
    return false
  }
  // 深链定位（Issue #128）：焦点条目并集兜底时必须过「当前视图」这道闸门，
  // 否则一条已作废/已完成的待办会被并进「全部待办」，还计入「N 条未完成」——与「全部待办=只看未完成」口径打架。
  const inFocusScope = (t: Todo): boolean => {
    if (focusRingId === null || t.id !== focusRingId) return false
    if (selListId) return true
    // 终态视图：只并对应的终态；未完成视图：只并未完成
    if (selKind === 'done') return isTodoDone(t)
    if (selKind === 'voided') return isTodoVoided(t)
    return isTodoOpen(t)
  }
  // 当前视图范围 = 智能视图/清单过滤 ∪ 深链定位条目（保证跳转目标在当前口径内可见）
  const baseScope = selListId
    ? sortedTodos.filter((t) => listIdOf.get(t.id) === selListId || inFocusScope(t))
    : sortedTodos.filter((t) => matchesSmart(t) || inFocusScope(t))
  // 优先级筛选 Chip（原 P1 紧急开关四档化），作用于当前左栏视图/清单之内；全部未命中时兜底展示空态
  const filtered = baseScope.filter((t) => {
    if (!isTodoOpen(t) && chipPriority) return false
    return matchesPriorityFilter(t.priority, chipPriority)
  })
  /**
   * 行退场存活层：打勾完成会让该行**立刻从 filtered 里消失**，
   * 不接这一层的话 `anim-row-out` 永远没机会播（元素已被 React 摘掉），
   * 表现为「啪」地不见、下方行同时上跳。
   *
   * 只在「未完成视图」接：终态视图里打勾是**把行移进来**而不是移走，
   * 在那里播退场反而会看起来像操作失败。
   */
  const rows = useRowExit(filtered, todoKeyOf, ROW_EXIT_DURATION_MS, 'todo')
  // 当前视图是否为终态视图（已完成/已作废）：决定空态文案与行内可用操作
  const isDoneView = selKind === 'done' && !selListId
  const isVoidedView = selKind === 'voided' && !selListId
  const isTerminalView = isDoneView || isVoidedView
  /** 「已过期」预设清单：独立空态文案（催办型清单，空态要给出正面反馈） */
  const isOverdueView = selKind === 'overdue' && !selListId
  // Chip 仅在未完成视图有意义（终态视图本身已按状态过滤）
  const showPriorityChip = !isTerminalView

  // 打勾完成/取消完成统一走领域函数（status 与 completedAt 成对写入，Issue #74）
  // 写库失败（配额超限/隐私模式等）不再静默：catch 后给出可见提示
  async function toggle(t: Todo) {
    try {
      await toggleTodoDone(t)
    } catch (err) {
      console.error('[todo] 更新完成状态失败', err)
      window.alert('更新待办状态失败，请稍后重试。')
    }
  }

  /** 一键作废（Issue #128，行内按钮入口）：区别于「删除」——不删记录、可恢复、事项终止 */
  async function handleVoid(t: Todo) {
    try {
      await voidTodo(t)
    } catch (err) {
      console.error('[todo] 作废失败', err)
      window.alert('作废待办失败，请稍后重试。')
    }
  }

  /** 一键恢复（已作废视图行内按钮入口） */
  async function handleRestore(t: Todo) {
    try {
      await restoreTodo(t)
    } catch (err) {
      console.error('[todo] 恢复失败', err)
      window.alert('恢复待办失败，请稍后重试。')
    }
  }

  // 固定视图顺序（Issue #128）：未完成区（全部待办 → 收集箱 → 今天 → 已过期 → 最近七天）
  // 之后接终态区（已完成 / 已作废），最后分割线接「我的清单」
  const inboxCount = openTodos.filter((t) => !listIdOf.get(t.id)).length
  const smartLists: {
    key: Filter
    icon: string
    label: string
    count: number
    /** 突出显示的固定入口：未选中时也用主色调样式与普通清单拉开层次 */
    prominent?: boolean
    /** 催办型预设清单（已过期）：用 danger 色，与普通未完成视图拉开层次 */
    danger?: boolean
    /** 终态视图（已完成/已作废）：与未完成视图之间加一条分隔线，视觉上分组（Issue #128） */
    terminal?: boolean
  }[] = [
    { key: 'all', icon: 'list', label: '全部待办', count: openTodos.length, prominent: true },
    {
      key: 'inbox',
      icon: 'move_to_inbox',
      label: '收集箱',
      count: inboxCount,
      prominent: true,
    },
    {
      key: 'today',
      icon: 'today',
      label: '今天',
      count: openTodos.filter((t) => isTodoDueToday(t, todayStr)).length,
    },
    {
      // 独立预设清单：逾期条目只在这里出现（首页「今日待办」同样只看今天）
      key: 'overdue',
      icon: 'warning',
      label: '已过期',
      count: overdueTodos.length,
      danger: true,
    },
    {
      key: 'week',
      icon: 'calendar_month',
      label: '最近七天',
      count: openTodos.filter((t) => {
        if (!t.dueAt) return false
        const d = todoDayKey(t.dueAt)
        return d >= todayStr && d <= weekEndStr
      }).length,
    },
    // 终态视图（Issue #128）：与上方未完成视图同一层级，各自只装对应状态。
    // 计数恒显示（含 0），让「已完成/已作废」入口始终可点——无需先有数据才能进去看口径
    { key: 'done', icon: 'task_alt', label: '已完成', count: doneTodos.length, terminal: true },
    { key: 'voided', icon: 'block', label: '已作废', count: voidedTodos.length, terminal: true },
  ]
  const selSmart = smartLists.find((l) => l.key === selKind)
  const selCustom = lists.find((l) => l.id === selListId)
  const selLabel = selCustom ? selCustom.name : (selSmart?.label ?? '待办')

  function selectSmart(key: Filter) {
    setSelListId(null)
    setChipPriority(null)
    setSelKind(key)
  }
  function selectList(id: string) {
    setSelListId(id)
    // 切换清单时同步重置筛选 Chip，与切换固定视图一致
    setChipPriority(null)
  }

  async function submitCreateList() {
    const name = newListName.trim()
    if (!name) return
    const list = await createTodoList(name)
    setNewListName('')
    setCreatingList(false)
    selectList(list.id)
  }

  async function submitRename() {
    if (!renamingId) return
    const name = renameValue.trim()
    if (name) await renameTodoList(renamingId, name)
    setRenamingId(null)
  }

  /** 点「删除」：先弹应用风格二次确认，不直接动数据 */
  function removeList(id: string) {
    const list = lists.find((l) => l.id === id)
    if (!list) return
    // 计数与级联行为对齐：解绑全部未删除待办（含已完成），故统计口头口径为「N 条待办」
    const n = todos.filter((t) => listIdOf.get(t.id) === id).length
    setConfirmList({ id, name: list.name, count: n })
  }

  /** 确认后执行删除：清空当前选中态并级联软删清单 */
  async function doRemoveList(id: string) {
    await deleteTodoListCascade(id)
    if (selListId === id) {
      setSelListId(null)
      setSelKind('all')
      setChipPriority(null)
    }
  }

  /**
   * 待办拖入清单（2026-10-16 用户需求）：待办行可拖起，落到清单项上即移动归属。
   * 与清单排序共用 drop 目标，按 dataTransfer 的 MIME 类型分派 —— 排序拖拽带
   * application/x-nexus-list，待办拖拽带 application/x-nexus-todo，互不误伤。
   * 清空 listId（移回收集箱）沿用 deleteTodoListCascade 解绑的既有口径（undefined 删键）。
   */
  async function moveTodoToList(todoId: string, listId: string) {
    try {
      // 归属已迁 links（v16 member）：只动 member link，不动待办行
      await setTodoList(todoId, listId || undefined)
    } catch (err) {
      console.error('[todo] 移动待办到清单失败', err)
    }
  }

  function dropTodo(e: React.DragEvent, listId: string) {
    e.preventDefault()
    e.stopPropagation()
    const todoId = e.dataTransfer.getData('application/x-nexus-todo')
    if (!todoId) return
    void moveTodoToList(todoId, listId)
  }

  function handleDrop(e: React.DragEvent, targetId: string) {
    e.preventDefault()
    // 先判待办拖入（与排序拖拽共用落点）：带 todo 拖拽类型 → 移动待办
    const droppedTodo = e.dataTransfer.getData('application/x-nexus-todo')
    if (droppedTodo) {
      void moveTodoToList(droppedTodo, targetId)
      return
    }
    if (!dragId || dragId === targetId) return
    const ids = lists.map((l) => l.id)
    const from = ids.indexOf(dragId)
    const to = ids.indexOf(targetId)
    if (from < 0 || to < 0) return
    // 先移除源项，再从数组中取目标索引：from < to 时目标项整体左移一位，需修正
    const [moved] = ids.splice(from, 1)
    ids.splice(from < to ? to - 1 : to, 0, moved)
    void reorderTodoLists(ids)
    setDragId(null)
  }

  return (
    <div className="mx-auto max-w-[1200px]">
      <PageHeader
        title="待办事项"
        actions={
          <Button icon="add" onClick={() => setCreating(true)}>
            新建待办
          </Button>
        }
      />

      {dueWarningOn && overdueTodos.length > 0 && (
        <div className="mb-3 flex items-center gap-2 rounded-xl border border-danger/25 bg-danger/5 px-4 py-2.5 text-[0.9286rem] text-danger">
          <Icon name="warning" size={18} />
          <span className="flex-1">
            有 <span className="font-semibold">{overdueTodos.length}</span> 条待办已过期
          </span>
          <button
            className="font-semibold underline underline-offset-2 hover:opacity-80"
            onClick={() => {
              setSelListId(null)
              setChipPriority(null)
              // 逾期条目只存在于「已过期」清单（首页与「今天」都不含逾期）
              setSelKind('overdue')
            }}
          >
            立即查看
          </button>
        </div>
      )}

      {/* ⚠️ 双栏必须带响应式断点（2026-10-21 用户截图反馈「0 条未完成」被压成竖排）。
          原写法 `grid-cols-[240px_1fr]` 是**无条件**双栏：窄屏时左栏仍占 240px，
          右栏只剩一百多像素 → 列表头的控件组（4 个优先级芯片 + 2 个排序按钮 + 计数）
          被压窄，计数文字逐字换行成 5 行。

          实测临界值（headless Chrome + 产物 CSS）：右栏需 ≥ 344px 才不竖排；
          换算到窗口 = 344 + 240(左栏) + 16(gap) + 232(侧栏展开) + 64(主区 padding) ≈ 896px。
          故取 `lg:`（1024px）作为断点，留出安全余量。
          窄屏改单栏堆叠：左栏清单在上、列表在下，两者都占满宽度。 */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[240px_1fr]">
        {/* 左侧清单：智能清单 + 我的清单（增删改/拖拽排序） */}
        <Card className="p-2">
          <div className="px-3 pt-2 pb-1 text-[0.7857rem] font-semibold uppercase tracking-wider text-outline">
            智能清单
          </div>
          {smartLists.map((l, i) => (
            <div key={l.key}>
              {/* 终态区（已完成/已作废）之前加一条细分隔线，与未完成视图拉开层次（Issue #128） */}
              {l.terminal && !smartLists[i - 1]?.terminal && (
                <div className="my-2 border-t border-outline-variant/40" />
              )}
              <button
                onClick={() => selectSmart(l.key)}
                {...(l.key === 'inbox'
                  ? {
                      onDragOver: (e: React.DragEvent) => e.preventDefault(),
                      onDrop: (e: React.DragEvent) => dropTodo(e, ''),
                      title: '拖动待办到这里移回收集箱',
                    }
                  : {})}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[0.9643rem] transition-colors ${
                  !selListId && selKind === l.key
                    ? l.prominent
                      ? 'bg-primary font-semibold text-on-primary'
                      : l.danger
                        ? 'bg-danger font-semibold text-on-primary'
                        : l.terminal
                          ? 'bg-outline/15 font-semibold text-on-surface'
                          : 'bg-primary-fixed font-semibold text-primary'
                    : l.prominent
                      ? 'bg-primary-container/10 font-semibold text-primary hover:bg-primary-container/20'
                      : l.danger
                        ? 'bg-danger-container/40 font-semibold text-danger hover:bg-danger-container/70'
                        : 'text-on-surface-variant hover:bg-surface-hover'
                }`}
              >
                <Icon name={l.icon} size={19} />
                <span className="flex-1 text-left">{l.label}</span>
                <span
                  className={`text-[0.7857rem] ${
                    l.prominent && (selListId || selKind !== l.key)
                      ? 'font-semibold text-primary/70'
                      : l.danger && (selListId || selKind !== l.key)
                        ? 'font-semibold text-danger/80'
                        : 'text-outline'
                  }`}
                >
                  {l.count}
                </span>
              </button>
            </div>
          ))}

          <div className="mt-3 flex items-center justify-between border-t border-outline-variant/40 px-3 pt-2 pb-1">
            <span className="text-[0.7857rem] font-semibold uppercase tracking-wider text-outline">
              我的清单
            </span>
            <button
              className="text-outline hover:text-primary"
              title="新建清单"
              onClick={() => {
                setCreatingList(true)
                setNewListName('')
              }}
            >
              <Icon name="add" size={16} />
            </button>
          </div>

          {lists.map((l) => (
            <div
              key={l.id}
              draggable={renamingId !== l.id}
              onDragStart={(e) => {
                setDragId(l.id)
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => handleDrop(e, l.id)}
              className={`group/list flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[0.9643rem] transition-colors ${
                selListId === l.id
                  ? 'bg-primary-fixed font-semibold text-primary'
                  : 'text-on-surface-variant hover:bg-surface-hover'
              }`}
            >
              <span
                className="cursor-grab text-[1rem] leading-none text-outline/60 group-hover/list:text-outline"
                title="拖动排序"
              >
                ⠿
              </span>
              {renamingId === l.id ? (
                <input
                  autoFocus
                  className="min-w-0 flex-1 rounded border border-primary px-1.5 py-0.5 text-[0.9286rem] outline-none"
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onBlur={() => void submitRename()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void submitRename()
                    if (e.key === 'Escape') setRenamingId(null)
                  }}
                />
              ) : (
                <button
                  className="min-w-0 flex-1 truncate text-left"
                  onClick={() => selectList(l.id)}
                >
                  {l.name}
                </button>
              )}
              <span className="text-[0.7857rem] text-outline">{listCounts[l.id] ?? 0}</span>
              <span className="hidden shrink-0 items-center gap-1 group-hover/list:flex">
                <button
                  title="重命名"
                  className="text-outline hover:text-primary"
                  onClick={() => {
                    setRenamingId(l.id)
                    setRenameValue(l.name)
                  }}
                >
                  <Icon name="edit" size={14} />
                </button>
                <button
                  title="删除清单"
                  className="text-outline hover:text-danger"
                  onClick={() => removeList(l.id)}
                >
                  <Icon name="delete" size={14} />
                </button>
              </span>
            </div>
          ))}

          {creatingList && (
            <div className="px-2 py-1">
              <input
                autoFocus
                placeholder="清单名称，回车保存"
                className="w-full rounded border border-primary px-2 py-1.5 text-[0.9286rem] outline-none"
                value={newListName}
                onChange={(e) => setNewListName(e.target.value)}
                onBlur={() => void submitCreateList()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submitCreateList()
                  if (e.key === 'Escape') setCreatingList(false)
                }}
              />
            </div>
          )}
        </Card>

        {/* 右侧待办列表 */}
        <div>
          {/* ⚠️ `flex-wrap` + 计数 `whitespace-nowrap`（2026-10-21 用户截图）。
              `justify-between` 的单行 flex 在空间不足时**不会换行**，而是把子项压窄 ——
              计数文字于是被逐字挤成 5 行（「0 条 未 完 成」）。加 wrap 后空间不足时
              整组换到第二行，可读性不受损。计数再加 nowrap 兜底，绝不允许断开。 */}
          <Card className="mb-3 flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
            <div className="flex items-center gap-2">
              <span className="text-[0.9286rem] font-semibold">{selLabel}</span>
              {/* 状态徽标：终态视图给一个明确的状态标记，避免与未完成视图混淆（Issue #128） */}
              {isDoneView && (
                <Chip tone="green" icon="task_alt">
                  已完成
                </Chip>
              )}
              {isVoidedView && (
                <Chip tone="gray" icon="block">
                  已作废
                </Chip>
              )}
              {/* 优先级筛选（Issue #148 后续）：四档平铺，点选过滤、再点取消。
                  作用域仍是「当前左栏视图/清单之内」；终态视图本身已按状态过滤，不给该入口 */}
              {showPriorityChip && (
                <div className="flex items-center gap-1">
                  {TODO_PRIORITY_LEVELS.map((p) => {
                    const on = chipPriority === p
                    const meta = TODO_PRIORITY_META[p]
                    return (
                      <button
                        key={p}
                        title={`${meta.label} · ${meta.quadrant}（${meta.hint}）`}
                        onClick={() => setChipPriority((v) => (v === p ? null : p))}
                        className={`rounded-full px-2.5 py-0.5 text-[0.8571rem] font-medium transition-colors ${
                          on
                            ? 'bg-primary-fixed text-primary'
                            : 'bg-surface-container text-on-surface-variant hover:bg-surface-hover-high'
                        }`}
                      >
                        {meta.label}
                        {on && ' ✕'}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              {/* 排序按钮：同一档位内按创建时间升序 / 降序（档位本身恒为高→无，见 sortedTodos） */}
              <button
                onClick={() => setSortDir('asc')}
                title="同一档位内按创建时间升序"
                className={`rounded-lg p-1.5 transition-colors ${
                  sortDir === 'asc'
                    ? 'bg-primary-fixed text-primary'
                    : 'bg-surface-container text-on-surface-variant hover:bg-surface-hover-high'
                }`}
              >
                <Icon name="arrow_upward" size={18} />
              </button>
              <button
                onClick={() => setSortDir('desc')}
                title="同一档位内按创建时间降序"
                className={`rounded-lg p-1.5 transition-colors ${
                  sortDir === 'desc'
                    ? 'bg-primary-fixed text-primary'
                    : 'bg-surface-container text-on-surface-variant hover:bg-surface-hover-high'
                }`}
              >
                <Icon name="arrow_downward" size={18} />
              </button>
              <span className="whitespace-nowrap text-[0.7857rem] text-outline">
                {isTerminalView ? `${filtered.length} 条` : `${filtered.length} 条未完成`}
              </span>
            </div>
          </Card>
          {/* ⚠️ 判空必须用 `rows.length` 而不是 `filtered.length`（2026-10-20 实测发现的缺陷）：
              `rows` 含**正在退场的行**。若这里用 `filtered.length === 0`，
              打勾**最后一条**时 filtered 变空 → 走空态分支 → **整个列表容器连同
              `useRowExit` 一起被卸载**，退场中的行跟着消失、动画根本没机会播。
              这正是「清空今日待办」这个最该有退场表现的场景。
              用 rows.length 则空态会等退场播完（200ms）后再出现，语义也对。 */}
            {rows.length === 0 ? (
            <Card className="p-6">
              {chipPriority && baseScope.length > 0 ? (
                <EmptyState
                  icon="filter_alt_off"
                  title="当前筛选没有命中"
                  description="试试取消上方筛选，查看本视图全部内容"
                />
              ) : isDoneView ? (
                <EmptyState
                  icon="task_alt"
                  title="还没有已完成的待办"
                  description="在「全部待办」里打勾即可完成，条目会归档到这里"
                />
              ) : isVoidedView ? (
                <EmptyState
                  icon="block"
                  title="还没有已作废的待办"
                  description="作废用于终止不再推进的事项，与删除不同——记录会保留在这里供回溯"
                />
              ) : isOverdueView ? (
                <EmptyState
                  icon="check_circle"
                  title="没有已过期的待办"
                  description="截止日早于今天且未完成的条目会落在这里，跨天才算过期"
                />
              ) : (
                <EmptyState icon="task_alt" title="这里空空如也" description="点击右上角新建待办" />
              )}
            </Card>
          ) : (
            <Card
              /* key 随清单/筛选变化 → 切换时列表整块重挂、条目错峰重新入场。
                 挂在 Card 上而不是包 wrapper：本 Card 用 `divide-y` 做行分隔线，
                 包一层 div 会破坏「直接子元素」关系。 */
              key={`${selKind}-${selListId ?? 'none'}`}
              className="divide-y divide-outline-variant/30 px-5"
            >
              {rows.map(({ item: t, leaving }, i) => {
                const isFocusRing = focusRingId === t.id
                return (
                  <div
                    key={t.id}
                    ref={(el) => {
                      if (el) rowRefs.current.set(t.id, el)
                      else rowRefs.current.delete(t.id)
                    }}
                    draggable={!leaving && isTodoOpen(t)}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-nexus-todo', t.id)
                      e.dataTransfer.effectAllowed = 'move'
                    }}
                    title={!leaving && isTodoOpen(t) ? '拖动到左侧清单可移动归属' : undefined}
                    /* ⚠️ 退场行**必须彻底不可交互**（2026-10-20 实测发现的真 bug）。
                       退场行的数据来自 useRowExit 的**快照**，而快照是「该行被移出
                       filtered 之前」抓的 —— 打勾后就完成的行，其快照 status 仍是
                       'todo'。此时点勾选框 → `toggleTodoDone(快照)` 用 done=false 分支
                       → **把 status 又写成 'done'**，等于拿过期数据覆盖当前数据。
                       表现为「点了没反应」，实则写坏了记录（同理影响作废/删除/编辑）。
                       两条防线都要，因为作用域不同：
                        · `pointer-events-none` —— 真浏览器里覆盖**行内全部子元素**
                         （含 5 个按钮与行点击），是主防线；
                        · 下面各写库按钮的 `disabled={leaving}` —— jsdom 不跑 CSS，
                         `pointer-events-none` 在那里不生效，需 JS 层兜底（也才好测）。 */
                    aria-hidden={leaving}
                    onClick={leaving ? undefined : () => setDetailId(t.id)}
                    /* 错峰入场挂在**行根**：绝不能在 flex 主列内插元素——
                       `todoRowLayout` 的 `firstElementChild` 链依赖当前结构。
                       正在退场的行改用 `.anim-row-out`（淡出 + 高度收拢），
                       并且**不挂** staggerStyle —— 出场是即时的，延迟只会让它更晚消失。 */
                    style={leaving ? undefined : staggerStyle(i)}
                    /* ⚠️ `group` 必须**无条件**保留：1) 它是 Tailwind 的 group-hover 锚点
                       （行内编辑/删除按钮靠 `group-hover:opacity-100` 显隐）；
                       2) 本仓库多个测试用 `closest('.group')` 定位行根
                       （todoRowLayout / todoRowDetail / todoRowExit）——
                       曾把它挪进 leaving 分支，导致退场行定位不到、测试全红。

                       交互反馈（2026-10-20/21 用户两轮反馈后定型）：
                       原先只有 `hover:bg-surface-container-low/40` —— 太淡、看不出；
                       点击更是**零反馈**。现改为：
                        ① 悬停用**专用档** `hover:bg-surface-hover-low` + `hover:shadow-sm`
                           —— 让「这一行可点」显形；
                        ② 按压反馈走 `active:bg-surface-hover`（**不是** `.press`）。

                       ⚠️⚠️ **行根绝不能用 `.press`**（2026-10-20 我加过、2026-10-21 被用户
                       实测打回：「要点击好几次才能勾选完成」）。原因：`.press:active` 是
                       `transform: scale(0.97)`，而行**很宽**（约 800px）→ 按下瞬间整行左右
                       各收缩约 12px，**行内所有子元素（含 20px 的勾选框）跟着位移**；
                       若 pointerup 时指针已不在按钮上，**click 根本不触发** → 表现为
                       「点好几次才成功」。宽容器只能用「换底色」这类**不产生位移**的反馈。
                       窄元素（按钮）才适合缩放 —— 故 `.press` 只加在行内的勾选框上。 */
                    className={`${
                      leaving
                        ? 'anim-row-out pointer-events-none'
                        : 'anim-list-item press-flat cursor-pointer hover:bg-surface-hover-low hover:shadow-sm active:bg-surface-hover'
                    } group flex items-start gap-3 rounded-lg py-3.5 ${
                      isFocusRing
                        ? 'focus:outline-2 focus:outline-primary bg-primary-fixed/60 -mx-2 px-2'
                        : ''
                    }`}
                  >
                    {/* 状态勾选框（Issue #128 三态）：
                        未完成 → 打勾完成；已完成 → 取消完成回到未完成；
                        已作废 → 不可打勾（终止事项不得被「完成」，需先恢复），用 block 图标表达 */}
                    {isTodoVoided(t) ? (
                      <span className="shrink-0 text-outline/70" title="已作废：恢复后才可完成">
                        <Icon name="block" size={20} />
                      </span>
                    ) : (
                      <button
                        /* 退场行禁用：其数据是过期快照，写库会用陈旧字段覆盖当前记录
                           （详见行根 className 处的说明）。真浏览器另有 pointer-events-none。 */
                        disabled={leaving}
                        onClick={(e) => {
                          // 行内动作不穿透到「打开详情」（Issue #162 行点击）
                          e.stopPropagation()
                          void toggle(t)
                        }}
                        className="press shrink-0"
                      >
                        <Icon
                          name={isTodoDone(t) ? 'check_circle' : 'radio_button_unchecked'}
                          size={20}
                          fill={isTodoDone(t)}
                          className={
                            isTodoOpen(t) && isHighPriority(t)
                              ? 'text-danger'
                              : isTodoOpen(t)
                                ? 'text-outline'
                                : 'text-success'
                          }
                        />
                      </button>
                    )}
                    <div className="min-w-0 flex-1">
                      {/* 第一行（2026-10-19 用户口径）：标题在左，标签与关联在标题右侧。
                          标题 `min-w-0 truncate`，过长一律省略号截断 —— 右侧元信息 `shrink-0`
                          保证不被压缩；空间不足时**先牺牲标题**而不是把标签挤成碎片。 */}
                      <div className="flex items-center gap-2">
                        <div
                          className={`min-w-0 flex-1 truncate text-[1rem] ${
                            isTodoOpen(t)
                              ? 'font-medium'
                              : isTodoDone(t)
                                ? 'text-outline line-through'
                                : 'text-outline/70 line-through'
                          }`}
                        >
                          {t.title}
                          {isTodoVoided(t) && (
                            <span className="ml-2 align-middle">
                              <Chip tone="gray" icon="block">
                                已作废
                              </Chip>
                            </span>
                          )}
                        </div>
                        {(() => {
                          // 标题右侧元信息：标签（前 3 枚 + 溢出计数）+ 归属弱引用。
                          // 标签限幅的理由与笔记列表行同款：待办最多 12 枚标签，全铺会把标题挤没；
                          // 完整清单在 tooltip 与详情抽屉里
                          const quickTags = (t.tags ?? []).slice(0, 3)
                          const moreTags = (t.tags ?? []).length - quickTags.length
                          const owner = [
                            t.customerId
                              ? `客户 ${customerName.get(t.customerId) ?? '已删除'}`
                              : null,
                            t.projectId ? `项目 ${projectName.get(t.projectId) ?? '已删除'}` : null,
                            listIdOf.get(t.id)
                              ? `清单 ${listName.get(listIdOf.get(t.id)!) ?? '已删除'}`
                              : null,
                          ].filter(Boolean)
                          if (!quickTags.length && !owner.length) return null
                          return (
                            <div className="flex shrink-0 items-center gap-1.5">
                              {quickTags.map((tag) => (
                                <span
                                  key={tag}
                                  className="rounded-full px-2 py-0.5 text-[0.7857rem] font-medium leading-none"
                                  style={chipTagStyle(tag)}
                                  title={(t.tags ?? []).map((x) => `#${x}`).join(' ')}
                                >
                                  #{tag}
                                </span>
                              ))}
                              {moreTags > 0 && (
                                <span
                                  className="text-[0.7857rem] text-outline"
                                  title={(t.tags ?? []).map((x) => `#${x}`).join(' ')}
                                >
                                  +{moreTags}
                                </span>
                              )}
                              {owner.length > 0 && (
                                <span
                                  className="max-w-[22rem] truncate text-[0.7857rem] text-outline/80"
                                  title={owner.join(' · ')}
                                >
                                  {owner.join(' · ')}
                                </span>
                              )}
                            </div>
                          )
                        })()}
                      </div>
                      {/* 第二行：内容（备注去掉标题行后的剩余）· 时间信息。
                          内容 `min-w-0 truncate` 自然宽度、时间 `shrink-0` 紧随其后 ——
                          备注长时先截断备注、时间不被挤出；备注短时两者紧挨着。 */}
                      {(() => {
                        const preview = todoBodyPreview(t)
                        const timeNodes: React.ReactNode[] = []
                        // hasTime 而非 `t.dueAt &&`：远端该字段缺省是 0，`{0 && …}` 在 JSX 里
                        // 求值为 0 会被 React **当文本渲染**，行里凭空多一个「0」（用户截图所指）
                        if (hasTime(t.dueAt)) {
                          timeNodes.push(
                            <span key="due">
                              截止 {dayjs(t.dueAt).format('M月D日 HH:mm')}
                              {isTodoOverdue(t, todayStr) && (
                                <span className="ml-1.5 text-danger">
                                  已逾期 {overdueDays(t, todayStr)} 天
                                </span>
                              )}
                            </span>,
                          )
                        }
                        // 终态时间说明：完成/作废时间各自展示，口径可追溯
                        if (isTodoDone(t) && hasTime(t.completedAt)) {
                          timeNodes.push(
                            <span key="done" className="text-success/80">
                              完成于 {dayjs(t.completedAt).format('M月D日 HH:mm')}
                            </span>,
                          )
                        }
                        if (isTodoVoided(t)) {
                          timeNodes.push(
                            <span key="void" className="text-outline/80">
                              {hasTime(t.voidedAt)
                                ? `作废于 ${dayjs(t.voidedAt).format('M月D日 HH:mm')}`
                                : '已作废'}
                              {' · 记录保留，可随时恢复'}
                            </span>,
                          )
                        }
                        if (!preview && !timeNodes.length) return null
                        return (
                          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[0.8571rem] text-outline">
                            {preview && (
                              <span className="min-w-0 truncate" title={t.desc}>
                                {preview}
                              </span>
                            )}
                            {timeNodes.map((node, i) => (
                              <span key={i} className="flex shrink-0 items-center gap-1.5">
                                {i > 0 && <span className="text-outline/40">·</span>}
                                {node}
                              </span>
                            ))}
                          </div>
                        )
                      })()}
                    </div>
                    {/* 四档优先级：展示中文档位名，色板走 priority 收口（不高亮「无」以降低噪音） */}
                    <Chip tone={todoPriorityTone(t.priority)}>{todoPriorityLabel(t.priority)}</Chip>
                    {/* 作废 / 恢复（Issue #128）：常显，是行内的一等动作，不藏在 hover 里。
                        ⚠️ 行根是 `items-start`（为了让勾选框与标题对齐），所以这一列的
                        每个按钮都要 `self-center` —— 否则它们会贴到行顶，
                        在两行行里显得比标题高。 */}
                    {isTodoVoided(t) ? (
                      <Button
                        size="sm"
                        variant="tonal"
                        icon="restart_alt"
                        className="self-center"
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleRestore(t)
                        }}
                      >
                        恢复
                      </Button>
                    ) : (
                      <button
                        title="作废（终止事项，记录保留，可恢复）"
                        disabled={leaving}
                        className="flex shrink-0 items-center gap-1 self-center rounded-lg border border-outline-variant/60 px-2.5 py-1 text-[0.8571rem] text-on-surface-variant transition-colors hover:border-warning hover:text-warning disabled:pointer-events-none"
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleVoid(t)
                        }}
                      >
                        <Icon name="block" size={16} />
                        作废
                      </button>
                    )}
                    <button
                      title="编辑待办"
                      disabled={leaving}
                      className="self-center text-outline opacity-0 transition-opacity hover:text-primary group-hover:opacity-100 disabled:pointer-events-none"
                      onClick={(e) => {
                        e.stopPropagation()
                        setEditing(t)
                      }}
                    >
                      <Icon name="edit" size={18} />
                    </button>
                    <button
                      title="删除待办"
                      disabled={leaving}
                      className="self-center text-outline opacity-0 transition-opacity hover:text-danger group-hover:opacity-100 disabled:pointer-events-none"
                      onClick={(e) => {
                        e.stopPropagation()
                        setConfirmTodo(t)
                      }}
                    >
                      <Icon name="delete" size={18} />
                    </button>
                  </div>
                )
              })}
            </Card>
          )}
        </div>
      </div>

      {/* 单条详情抽屉（Issue #162）：列表行点击进入；抽屉内可打勾/作废恢复/编辑/删除 */}
      <TodoDetailDrawer
        todoId={detailId}
        onClose={() => setDetailId(null)}
        onEdit={(t) => {
          setDetailId(null)
          setEditing(t)
        }}
        onDelete={(t) => {
          setDetailId(null)
          setConfirmTodo(t)
        }}
      />

      <ConfirmDialog
        open={confirmTodo !== null}
        title={`删除待办「${confirmTodo?.title ?? ''}」`}
        message="删除后该待办将不再显示，可在回收站恢复（30 天内）。"
        confirmText="删除"
        danger
        onConfirm={() => {
          const t = confirmTodo
          setConfirmTodo(null)
          // 级联删除（Issue #148 后续）：软删待办 + 解绑 transactions.todoIds 悬挂引用
          if (t) void deleteTodoCascade(t.id)
        }}
        onCancel={() => setConfirmTodo(null)}
      />

      <TodoFormDrawer
        open={creating || editing !== null}
        todo={editing}
        onClose={() => {
          setCreating(false)
          setEditing(null)
        }}
        onSaved={(saved, savedListIdArg) => {
          if (editing) return
          // 新建兜底：当前视图装不下新条目时自动切到能装下它的视图，避免保存成功却"看不到任何反应"。
          // 视图枚举（Issue #128 三态）：清单匹配 / 全部待办(未完成恒可见) / 今天(仅今日到期) /
          // 已过期(仅逾期) / 最近七天([今天,+7天]) / 收集箱(listId 空) / 已完成 / 已作废。
          // 终态条目自动落到对应终态视图。
          const savedDay = saved.dueAt ? todoDayKey(saved.dueAt) : undefined
          const savedListId = savedListIdArg
          const visible = selListId
            ? savedListId === selListId
            : selKind === 'done'
              ? isTodoDone(saved)
              : selKind === 'voided'
                ? isTodoVoided(saved)
                : selKind === 'all'
                  ? isTodoOpen(saved)
                  : selKind === 'inbox'
                    ? isTodoOpen(saved) && !savedListId
                    : selKind === 'today'
                      ? isTodoOpen(saved) && !!savedDay && savedDay === todayStr
                      : selKind === 'overdue'
                        ? isTodoOverdue(saved, todayStr)
                        : isTodoOpen(saved) && !!savedDay && savedDay >= todayStr && savedDay <= weekEndStr
          const chipOk =
            !chipPriority ||
            (isTodoOpen(saved) && matchesPriorityFilter(saved.priority, chipPriority))
          if (!visible || !chipOk) {
            setSelListId(null)
            setChipPriority(null)
            setSelKind(isTodoDone(saved) ? 'done' : isTodoVoided(saved) ? 'voided' : 'all')
          }
        }}
      />

      {/* 删除清单确认（应用风格弹窗，替代 window.confirm） */}
      <ConfirmDialog
        open={confirmList !== null}
        title={`删除清单「${confirmList?.name ?? ''}」？`}
        danger
        confirmText="删除"
        message={`名下 ${confirmList?.count ?? 0} 条待办将解除归属并移入「收集箱」。删除的清单可在回收站恢复（30 天内），原在其中的待办会一并回位。`}
        onCancel={() => setConfirmList(null)}
        onConfirm={() => {
          const target = confirmList
          setConfirmList(null)
          if (target) void doRemoveList(target.id)
        }}
      />
    </div>
  )
}

/**
 * 编辑回填：把已落库的 title + desc 拼回单一正文（Issue #148 后续：实现已收口到
 * `./title` 的 `toTodoText`，此处保留导出名以兼容既有测试与调用方）。
 */
export function joinTodoText(todo: Pick<Todo, 'title' | 'desc'> | null): string {
  return toTodoText(todo)
}

/** 兼容再导出：口径唯一来源是 `./title`（见该模块头注释的收口说明） */
export { deriveTodoTitle }

import { TodoFormDrawer } from './TodoFormDrawer'

export { TodoFormDrawer }

/**
 * 待办详情抽屉（Issue #162）—— 列表行点击进入的单条详情。
 *
 * 用户反馈「待办列表不能进去查看单条详情」：此前列表行只能就地打勾 / 作废 / 编辑，
 * 想看一条待办的完整内容（正文备注全文、截止时间、归属、关联账目）没有入口。
 *
 * 实现口径对齐财务「凭证详情抽屉」（`FinancePage.TransactionDetailDrawer`）：
 * - 只读呈现 + 抽屉内行动作（打勾完成 / 作废恢复 / 编辑 / 删除）；
 * - 状态变更统一走 `./toggle` 领域函数，不在详情里另写一套 status 写入；
 * - 关联账目反查 `transactions.todoIds`（数组弱引用，走 `txnTodoIds` 收口），
 *   点击穿透 `/finance?focus=<txnId>` 打开对应凭证详情；
 * - 归属展示用实时映射，弱引用被级联解绑后自然显示「已删除」。
 */

/**
 * ⚠️ 兼容再导出（审计 C-7 · 2026-10-21）：`TodoDetailDrawer` 已拆到 `./TodoDetailDrawer`，
 * 使「一页三职」变为「一页一职」。本文件保留同名再导出，既有引用路径不破坏
 * （当前全仓无第二处 import，但测试/将来调用方可能按老路径取用）。
 */
export { TodoDetailDrawer } from './TodoDetailDrawer'
