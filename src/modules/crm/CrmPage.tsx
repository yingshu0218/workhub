import { useEffect, useMemo, useState } from 'react'
import { Icon } from '@/design-system/Icon'
import { useNavigate } from 'react-router-dom'
import { useCollection } from '@/queries/hooks'
import { customerRepo } from '@/repositories'
import { useIsMobile } from '@/shared/useIsMobile'
import type { Customer, CustomerGroup } from '@/db/types'
import { customerInGroup } from '@/db/types'
import { setCustomerGroup } from '@/repositories'
import { Button, Card, EmptyState, PageHeader, StatCard, inputCls } from '@/design-system/ui'
import CustomerFormDrawer from './CustomerFormDrawer'
import { CustomerGroupNav } from './CustomerGroupNav'
import { GroupEditorDrawer } from './GroupEditorDrawer'
import { CustomerRow, CustomerCard } from './CrmListParts'
import { tagsForGroupJoin } from './shared'
import { useContactHeat } from './contactHeat'
import {
  useCustomerGroups,
  useCustomerGroupCounts,
  useCustomerGroupIdOf,
  useCustomerListStats,
  STALE_FOLLOW_UP_DAYS,
} from './hooks'

/** 客户管理主页面（对齐原型 08-crm-list） */
export default function CrmPage({ personal = false }: { personal?: boolean }) {
  const customers = useCollection<Customer>('customers')
  const navigate = useNavigate()
  /**
   * 桌面 / 窄屏互斥渲染的开关。
   *
   * 为什么不用「两份 DOM + `hidden md:*` / `md:hidden` 互斥」这套 CSS 断点写法（本次适配
   * 最初就是这么做的）：CSS 断点只在真实浏览器里生效，jsdom **不执行媒体查询** —— 两份内容
   * 会同时留在 DOM 里，同一个客户名被渲染两次，`findByText` / `getByText` 直接抛
   * 「Found multiple elements」；而且就算抛开测试，重复 DOM 本身也会让无障碍树多出一份同名
   * 节点、并付出双倍渲染开销。
   *
   * 所以凡结构真的不同处（页头、分组入口、工具栏、客户列表）都改由这里二选一，
   * `isMobile` 为 false 的一侧即本次适配前的原实现。
   */
  const isMobile = useIsMobile()
  const [keyword, setKeyword] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  // 自定义分组（Issue #63）：选中分组 id 与编辑弹层
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null)
  const [editorGroup, setEditorGroup] = useState<CustomerGroup | 'new' | null>(null)
  const [page, setPage] = useState(0)
  useEffect(() => setPage(0), [keyword, selectedGroupId])

  const customGroups = useCustomerGroups()
  // 手动分组归属已迁 links（v16 member）：Map<customerId, groupId> 索引代替行字段
  const groupIdOf = useCustomerGroupIdOf()
  const heat = useContactHeat('hideInTimeline')
  const customersById = useMemo(() => new Map(customers.map((row) => [row.id, row])), [customers])
  const heatById = useMemo(() => new Map(heat.map((row) => [row.id, row])), [heat])
  /**
   * 客户拖入分组（2026-10-16，2026-10-17 起分模式）：
   * - 手动组：**groupId 单选覆盖**——拖入即加入（自动离开原手动组），一个客户至多属一个手动组
   * - 规则组：补齐该组缺失的 includeTags（tagsForGroupJoin；刻意不做拖出，多组共享标签会误伤）
   * 两种都走 customerRepo.update（盖章 + 入队同步）。
   */
  /** 拖到「全部客户」= 清空手动分组归属（只对手动组成员有意义；规则组是标签判定无从「拖出」） */
  async function handleDropCustomerToAll(customerId: string) {
    if (!groupIdOf.get(customerId)) return
    try {
      // 归属已迁 links（v16 member）：只动 member link，不动客户行
      await setCustomerGroup(customerId, undefined)
    } catch (err) {
      console.error('[crm] 移出分组失败', err)
    }
  }

  async function handleDropCustomer(customerId: string, groupId: string) {
    const group = customGroups.find((g) => g.id === groupId)
    const customer = customers.find((c) => c.id === customerId)
    if (!group || !customer) return
    try {
      if (customerInGroup(customer, group, groupIdOf.get(customerId))) return // 已在该组：拖入无操作
      if ((group.kind ?? 'rule') === 'manual') {
        await setCustomerGroup(customerId, group.id)
        return
      }
      const merged = tagsForGroupJoin(customer.tags, group.includeTags)
      if (!merged) return // 已命中全部分组条件：拖入无操作
      await customerRepo.update(customerId, { tags: merged })
    } catch (err) {
      console.error('[crm] 拖入分组失败', err)
    }
  }
  /**
   * 黑名单「时间线隐藏」（缺陷 D15）：列表与所有计数一律按**可见集**算 ——
   * 配置文案写的是「客户列表与时间线中隐藏（仅档案直接访问可见）」，
   * 所以档案页（含单客户时间线）不受影响，只屏蔽「列举客户」的这些面。
   */
  const visibleCustomers = useMemo(() => heat.flatMap(({ id }) => {
    const customer = customersById.get(id)
    return customer ? [customer] : []
  }), [customersById, heat])
  const groupCounts = useCustomerGroupCounts(visibleCustomers, customGroups, groupIdOf)
  const selectedGroup = customGroups.find((g) => g.id === selectedGroupId) ?? null
  // 顶部统计（改版）：口径全部与分层无关 —— 总数 / 本月新增 / 待跟进 / 待核对收入
  const stats = useCustomerListStats(visibleCustomers)

  const list = visibleCustomers
    .filter((c) => {
      if (selectedGroup && !customerInGroup(c, selectedGroup, groupIdOf.get(c.id))) return false
      if (keyword.trim()) {
        const kw = keyword.trim().toLowerCase()
        const haystack = [
          c.name,
          c.preferredName,
          ...(c.aliases || []),
          c.company,
          c.title,
          (c.tags ?? []).join(' '),
        ]
          .join(' ')
          .toLowerCase()
        if (!haystack.includes(kw)) return false
      }
      return true
    })
  const currentPage = Math.min(page, Math.max(0, Math.ceil(list.length / 50) - 1))
  const pageRows = list.slice(currentPage * 50, (currentPage + 1) * 50)

  return (
    <div className="mx-auto max-w-[1200px]">
      {/* 桌面页头（≥768px）：原样保留 */}
      {!isMobile && (
        <div className="hidden md:block">
          <PageHeader
            title={personal ? '联系人' : '客户管理'}
            actions={
              <>
                <Button variant="ghost" icon="hub" onClick={() => navigate('/crm/canvas')}>
                  关系画布
                </Button>
                <Button icon="person_add" onClick={() => setFormOpen(true)}>
                  {personal ? '新建联系人' : '新建客户'}
                </Button>
              </>
            }
          />
        </div>
      )}

      {/* 移动页头（<768px，原型 03）：标题压到两字、新建图标化 ——
          桌面那个带文字的「新建客户」按钮约 96px，加上标题与画布入口在 390px 里会撑破一行；
          关系画布入口另有落位，见列表上方的次级操作行。 */}
      {isMobile && (
        <header className="mb-4 flex items-center justify-between gap-3 md:hidden">
          <h1 className="min-w-0 truncate text-[1.2857rem] font-bold tracking-[-0.01em]">
            {personal ? '联系人' : '客户'}
          </h1>
          <button
            type="button"
            aria-label={personal ? '新建联系人' : '新建客户'}
            title={personal ? '新建联系人' : '新建客户'}
            onClick={() => setFormOpen(true)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary text-on-primary transition-colors hover:bg-primary-hover"
          >
            <Icon name="person_add" size={18} />
          </button>
        </header>
      )}

      <div className="flex items-start gap-4">
        {/* 窄屏的分组与桌面共用同一个菜单。 */}
        {!isMobile && (
          <Card className="hidden w-60 shrink-0 self-start p-4 md:block">
            <CustomerGroupNav
              groups={customGroups}
              counts={groupCounts}
              totalCount={visibleCustomers.length}
              selectedGroupId={selectedGroupId}
              onSelectGroup={setSelectedGroupId}
              onEditGroup={setEditorGroup}
              onCreateGroup={() => setEditorGroup('new')}
              onDropCustomer={handleDropCustomer}
              onDropCustomerToAll={handleDropCustomerToAll}
            />
          </Card>
        )}

        {/* 右侧：统计 + 列表 */}
        <div className="min-w-0 flex-1">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard
              label={personal ? '联系人总数' : '客户总数'}
              icon="group"
              iconCls="bg-primary-fixed text-primary"
              value={stats.total}
            />
            <StatCard
              label="本月新增"
              icon="trending_up"
              iconCls="bg-success-container/60 text-success"
              value={stats.newThisMonth}
            />
            <StatCard
              label="待跟进"
              icon="schedule"
              iconCls="bg-warning-container text-warning"
              value={stats.staleFollowUp}
              sub={`超 ${STALE_FOLLOW_UP_DAYS} 天未联系`}
            />
            <StatCard
              label="待核对收入"
              icon="account_balance_wallet"
              iconCls="bg-success-container/60 text-success"
              value={stats.pendingReceivable}
              sub={stats.topReceivable ?? '暂无待对账收入'}
            />
          </div>

          {isMobile && (
            <div className="mb-3 mt-4 md:hidden">
              <input
                className={inputCls}
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder={personal ? '按姓名、别名、机构检索…' : '按姓名、公司、职位、标签检索…'}
                aria-label="搜索联系人"
              />
              <div className="mt-2 text-[0.8571rem] text-on-surface-variant">
                共 {list.length} 位客户
              </div>
            </div>
          )}

          {!isMobile && (
            <div className="mb-3 mt-5 hidden flex-wrap items-center gap-2 md:flex">
              <div className="w-56">
                <input
                  className={inputCls}
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder={
                    personal ? '按姓名、别名、机构检索…' : '按姓名、公司、职位、标签检索…'
                  }
                  aria-label="搜索联系人"
                />
              </div>
              <span className="ml-auto text-[0.8571rem] text-on-surface-variant">
                共 {list.length} 位客户
              </span>
            </div>
          )}

          {/* 移动端次级操作行（<768px）：分组折叠入口 + 关系画布。
              两项都从主位降下来 —— 分组原是 240px 的左栏（窄屏放不下），画布原是带文字的页头按钮
              （窄屏与标题抢行）。展开后就是左栏那一份分组菜单（同一个组件，含新建/改名/改规则/删）。 */}
          {isMobile && (
            <div className="mb-3 flex items-start gap-2 md:hidden">
              <details className="group min-w-0 flex-1">
                <summary className="card flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
                  <Icon name="group" size={16} className="text-outline" />
                  <span className="min-w-0 flex-1 truncate text-[0.9286rem] font-medium">
                    客户分组 · {selectedGroup?.name ?? '全部客户'}
                  </span>
                  <Icon
                    name="keyboard_arrow_down"
                    size={18}
                    /* 时长走 token（原为 Tailwind 默认 150ms，与 fast 档等价） */
                    className="text-outline transition-transform duration-[calc(var(--motion-duration-fast)*var(--motion-duration-scale))] group-open:rotate-180"
                  />
                </summary>
                <div className="card mt-2 p-3">
                  <CustomerGroupNav
                    groups={customGroups}
                    counts={groupCounts}
                    totalCount={visibleCustomers.length}
                    selectedGroupId={selectedGroupId}
                    onSelectGroup={setSelectedGroupId}
                    onEditGroup={setEditorGroup}
                    onCreateGroup={() => setEditorGroup('new')}
                    onDropCustomer={handleDropCustomer}
                    onDropCustomerToAll={handleDropCustomerToAll}
                    touch
                  />
                </div>
              </details>
              <button
                type="button"
                title="关系画布"
                onClick={() => navigate('/crm/canvas')}
                className="card flex shrink-0 items-center gap-1 px-3 py-2.5 text-[0.9286rem] text-on-surface-variant transition-colors hover:text-primary"
              >
                <Icon name="hub" size={16} />
                画布
              </button>
            </div>
          )}

          {/* 客户列表：桌面一行一表格行、窄屏一行一卡，两套结构由 isMobile 二选一 */}
          {list.length === 0 ? (
            <Card className="p-6">
              <EmptyState
                icon="group"
                title={customers.length === 0 ? '还没有客户档案' : '没有符合条件的客户'}
                description={
                  customers.length === 0
                    ? '点击右上角「新建客户」建立第一份档案'
                    : '调整筛选条件试试'
                }
              />
            </Card>
          ) : (
            <>
              {/* 桌面（≥768px）：原结构逐像素不变 */}
              {!isMobile && (
                <Card className="hidden divide-y divide-outline-variant/30 px-5 md:block">
                  {pageRows.map((c, i) => (
                    <CustomerRow
                      key={c.id}
                      customer={c}
                      heat={heatById.get(c.id)}
                      index={i}
                      onOpen={() => navigate(`/crm/${c.id}`)}
                    />
                  ))}
                </Card>
              )}
              {isMobile && (
                <div className="flex flex-col gap-2 md:hidden">
                  {pageRows.map((c, i) => (
                    <CustomerCard
                      key={c.id}
                      customer={c}
                      heat={heatById.get(c.id)}
                      index={i}
                      onOpen={() => navigate(`/crm/${c.id}`)}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {list.length > 50 ? (
        <nav aria-label="联系人分页" className="mt-4 flex items-center justify-end gap-3">
          <span className="text-sm text-outline">
            第 {currentPage + 1} / {Math.ceil(list.length / 50)} 页
          </span>
          <Button variant="ghost" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>
            上一页
          </Button>
          <Button
            variant="ghost"
            disabled={(currentPage + 1) * 50 >= list.length}
            onClick={() => setPage(currentPage + 1)}
          >
            下一页
          </Button>
        </nav>
      ) : null}
      <CustomerFormDrawer open={formOpen} customer={null} onClose={() => setFormOpen(false)} />

      <GroupEditorDrawer
        group={editorGroup === 'new' ? null : editorGroup}
        customers={customers}
        open={editorGroup !== null}
        onClose={() => setEditorGroup(null)}
      />
    </div>
  )
}
