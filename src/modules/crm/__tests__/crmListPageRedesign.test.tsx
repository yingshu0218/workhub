// @vitest-environment jsdom
/** 联系人分组、热度与独立统计的回归。 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import 'fake-indexeddb/auto'
import { db } from '@/db/db'
import CrmPage from '../CrmPage'
import { deriveContactHeat } from '../contactHeat'
import ContactsPage from '@/modules/activities/ContactsPage'

const DAY = 86_400_000

function customer(over: {
  id: string
  name: string
  tags: string[]
  lastContactAt?: number
  createdAt?: number
}) {
  return {
    id: over.id,
    name: over.name,
    company: `${over.name}科技`,
    title: '总监',
    decisionLevel: '决策人' as const,
    tags: over.tags,
    phone: '',
    wechat: '',
    email: '',
    address: '',
    lastContactAt: over.lastContactAt ?? 0,
    createdAt: over.createdAt ?? 0,
    updatedAt: 0,
    deleted: 0 as const,
    rev: 0,
  }
}

function group(over: { id: string; name: string; includeTags: string[] }) {
  return {
    id: over.id,
    name: over.name,
    includeTags: over.includeTags,
    excludeTags: [],
    sortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
    deleted: 0 as const,
    rev: 0,
  }
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
it('个人入口保留别名与常用称呼搜索，翻页后筛选仍能找到联系人', async () => {
  await db.customers.bulkPut(Array.from({ length: 51 }, (_, i) => ({
    ...customer({ id: `personal-${i}`, name: `回归联系人${i}`, tags: i === 50 ? [] : ['已归档标签'], lastContactAt: 1000 - i }),
    ...(i === 50 ? { preferredName: '常用称呼', aliases: ['专用别名'] } : {}),
  })))
  render(<MemoryRouter><ContactsPage /></MemoryRouter>)
  expect(await screen.findByText('回归联系人0')).toBeTruthy()
  expect(screen.queryByText('常用称呼')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '下一页' }))
  expect(screen.getByText('常用称呼')).toBeTruthy()
  expect(screen.queryByText('回归联系人0')).toBeNull()
  fireEvent.change(screen.getByRole('textbox', { name: '搜索联系人' }), { target: { value: '专用别名' } })
  expect(screen.getByText('常用称呼')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '下一页' })).toBeNull()
  fireEvent.change(screen.getByRole('textbox', { name: '搜索联系人' }), { target: { value: '常用称呼' } })
  expect(screen.getByText('常用称呼')).toBeTruthy()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** 分组、最近联系和关联事件分布各不相同，避免被错误的排序因子碰巧通过。 */
async function seed() {
  const thisMonth = new Date()
  thisMonth.setDate(1)
  thisMonth.setHours(0, 0, 0, 0)
  const now = Date.now()
  await db.customers.bulkPut([
    customer({
      id: 'c1',
      name: '张三',
      tags: ['深度工作', 'vip'],
      lastContactAt: now,
      createdAt: thisMonth.getTime() + DAY,
    }),
    customer({ id: 'c2', name: '李四', tags: ['内容合作', '研发', '项目'], lastContactAt: now - 10 * DAY }),
    customer({ id: 'c3', name: '王五', tags: ['深度工作'], lastContactAt: now - 30 * DAY }),
  ] as never)
  await db.customerGroups.put(group({ id: 'g1', name: '重点决策人', includeTags: ['深度工作'] }) as never)
  await db.ledgers.put({
    id: 'l1',
    name: '主账本',
    currency: 'CNY',
    openingBalance: 0,
    closingCycle: '月结' as const,
    createdAt: 0,
    updatedAt: 0,
    deleted: 0 as const,
    rev: 0,
  } as never)
  await db.transactions.put({
    id: 't1',
    ledgerId: 'l1',
    type: 'income' as const,
    amount: 120_000,
    summary: '二期款',
    channel: '微信',
    occurredAt: 0,
    tags: [],
    status: '待对账' as const,
    updatedAt: 1,
    deleted: 0 as const,
    rev: 1,
  } as never)
  await seedRelated('t1', 'customers', 'c1')
  await db.activities.put({
    id: 'a1', title: '推进沟通', summary: '合成事件', category: '', tags: [],
    occurredAt: now, recordedAt: now, timePrecision: 'minute', timeZone: 'Asia/Shanghai',
    updatedAt: now, deleted: 0, rev: 1,
  })
  await db.links.bulkPut(['c1', 'c3'].map((toId) => ({
    id: 'link-a1-' + toId, fromType: 'activities' as const, fromId: 'a1',
    toType: 'customers' as const, toId, kind: 'related' as const,
    createdAt: now, updatedAt: now, deleted: 0 as const, rev: 1,
  })))
}


/** 播种「流水 → 目标」related link（v15 起关联在 links 表；派生行口径） */
async function seedRelated(txnId: string, toType: 'customers' | 'todos' | 'projects', toId: string) {
  const { buildLinkId } = await import('@/repositories/linkId')
  await db.links.put({
    id: buildLinkId({ type: 'transactions', id: txnId }, { type: toType, id: toId }, 'related'),
    fromType: 'transactions',
    fromId: txnId,
    toType,
    toId,
    kind: 'related',
    createdAt: 1,
    updatedAt: 0,
    rev: 0,
    deleted: 0,
  } as never)
}

function renderPage() {
  return render(
    <MemoryRouter>
      <CrmPage />
    </MemoryRouter>,
  )
}

/** 统计卡按标签定位（StatCard 的容器是 .card） */
function statCard(label: string): HTMLElement {
  const el = screen.getByText(label).closest('.card')
  if (!el) throw new Error(`未找到统计卡：${label}`)
  return el as HTMLElement
}

describe('联系人列表热度', () => {
  it('展示两项数量，按实际事件和标签排序，保留用户分组入口', async () => {
    await seed()
    renderPage()

    expect(await screen.findByText('1 条事件 · 2 枚标签')).toBeTruthy()
    expect(screen.getByText('1 条事件 · 1 枚标签')).toBeTruthy()
    expect(screen.getByText('0 条事件 · 3 枚标签')).toBeTruthy()
    const rows = screen.getAllByText(/^(张三|王五|李四)$/).map((el) => el.textContent)
    expect(rows).toEqual(['张三', '王五', '李四'])
    expect(screen.getByText('全部客户').closest('button')?.textContent).toContain('3')
    expect(screen.getByText('我的分组')).toBeTruthy()
    expect(screen.getByText('重点决策人')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '按亲密度筛选' })).toBeNull()
  })

  it('顶部统计卡口径：总数 / 本月新增 / 待跟进 / 待核对收入', async () => {
    await seed()
    renderPage()
    expect(await screen.findByText('王五')).toBeTruthy()

    expect(within(statCard('客户总数')).getByText('3')).toBeTruthy()
    expect(within(statCard('本月新增')).getByText('1')).toBeTruthy()
    // 李四 10 天未联系 + 王五 30 天未联系 = 2（张刚刚联系过，不计）
    expect(within(statCard('待跟进')).getByText('2')).toBeTruthy()
    expect(within(statCard('待跟进')).getByText('超 7 天未联系')).toBeTruthy()
    // 待对账收入走 transactions 查询（liveQuery 回填比 customers 晚一拍），故用 findBy
    expect(await within(statCard('待核对收入')).findByText('CNY 120,000')).toBeTruthy()
    expect(await within(statCard('待核对收入')).findByText('张三 · 二期款')).toBeTruthy()
  })

  it('自定义分组和搜索仍能叠加', async () => {
    await seed()
    renderPage()
    expect(await screen.findByText('王五')).toBeTruthy()
    fireEvent.click(screen.getByText('重点决策人'))
    expect(screen.getByText('张三')).toBeTruthy()
    expect(screen.getByText('王五')).toBeTruthy()
    expect(screen.queryByText('李四')).toBeNull()

    fireEvent.change(screen.getByRole('textbox', { name: '搜索联系人' }), {
      target: { value: '王五' },
    })
    expect(screen.getByText('王五')).toBeTruthy()
    expect(screen.queryByText('张三')).toBeNull()
  })
})

it('同一活动只计算一次，删除记录和非事件关联不贡献热度', () => {
  const links = [
    { fromType: 'activities', fromId: 'actual', toType: 'customers', toId: 'a', kind: 'related', deleted: 0 },
    { fromType: 'customers', fromId: 'a', toType: 'activities', toId: 'actual', kind: 'related', deleted: 0 },
    { fromType: 'activities', fromId: 'gone', toType: 'customers', toId: 'a', kind: 'related', deleted: 0 },
    { fromType: 'activities', fromId: 'live', toType: 'customers', toId: 'a', kind: 'related', deleted: 1 },
    { fromType: 'activities', fromId: 'other', toType: 'customers', toId: 'a', kind: 'mention', deleted: 0 },
    { fromType: 'transactions', fromId: 'live', toType: 'customers', toId: 'a', kind: 'related', deleted: 0 },
  ] as const
  const contacts = [
    { id: 'a', name: '原名', preferredName: '常用称呼', tags: ['VIP', ' #vip', ''], deleted: 0 as const },
    { id: 'b', name: '无事件', tags: ['x', 'y'], deleted: 0 as const },
    { id: 'gone', name: '已删联系人', tags: [], deleted: 1 as const },
  ]
  expect(deriveContactHeat(contacts, new Set(['actual', 'live', 'other']), links)).toEqual([
    { id: 'a', name: '常用称呼', eventCount: 1, tagCount: 1 },
    { id: 'b', name: '无事件', eventCount: 0, tagCount: 2 },
  ])
})
