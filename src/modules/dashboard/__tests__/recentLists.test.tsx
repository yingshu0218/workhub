// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { db } from '@/db/db'
import type { Customer, Note, Transaction } from '@/db/types'
import { ToastProvider } from '@/design-system/Toast'
import { LEGACY_CONTACT_PREFERENCES_ID } from '@/modules/crm/blacklist'
import DashboardPage from '../DashboardPage'

vi.mock('../ActivityHeatmap', () => ({ default: () => <h2>应用热力图</h2> }))
vi.mock('@/modules/identity', () => ({ useUserName: () => '测试' }))

const midnight = Date.parse('2026-12-04T00:30:00+08:00')
const meta = { updatedAt: midnight, deleted: 0 as const, rev: 1 }

function note(i: number): Note {
  return {
    ...meta, id: `note:${i}`, title: `笔记 ${i}`, markdown: '正文 甲',
    tags: i === 1 ? ['收藏'] : [], createdAt: midnight, updatedAt: midnight + i * 1_000,
  }
}

function txn(i: number): Transaction {
  return {
    ...meta, id: `txn:${i}`, summary: `流水 ${i}`, ledgerId: 'ledger', type: 'expense',
    amount: 12.35, channel: '', status: '已结算', tags: [], occurredAt: midnight + i * 1_000,
  }
}

function contact(i: number): Customer {
  return {
    ...meta, id: `contact:${i}`, name: `联系人 ${i}`, company: '', title: '', decisionLevel: '',
    tags: [], phone: '', wechat: '', email: '', address: '',
    lastContactAt: midnight + i * 1_000, createdAt: midnight, updatedAt: midnight - i * 1_000,
  }
}

function renderDashboard() {
  render(<MemoryRouter><ToastProvider><DashboardPage /></ToastProvider></MemoryRouter>)
  return within(screen.getByRole('complementary', { name: '近期记录' }))
}

afterEach(async () => {
  cleanup()
  await Promise.all([db.notes.clear(), db.transactions.clear(), db.customers.clear(), db.ledgers.clear(), db.moduleConfigs.clear()])
})

it('在首页同一列中显示三类最近五条有效记录，并提供详情深链', async () => {
  const indexes = [1, 2, 3, 4, 5, 6]
  await Promise.all([
    db.notes.bulkAdd([...indexes.map(note), { ...note(7), deleted: 1 }]),
    db.transactions.bulkAdd([...indexes.map(txn), { ...txn(7), deleted: 1 }]),
    db.customers.bulkAdd([
      ...indexes.map(contact),
      { ...contact(7), name: '被删除的联系人', deleted: 1 },
      { ...contact(8), name: '黑名单联系人', intimacy: { level: 'I7', updatedAt: midnight } },
      { ...contact(9), name: '正式名称', preferredName: ' 新建档的联系人 ', lastContactAt: 0, createdAt: midnight + 9_000 },
    ]),
    db.ledgers.add({ ...meta, id: 'ledger', name: '旧 EUR 账本', currency: 'EUR', openingBalance: 0, closingCycle: '月结', createdAt: midnight }),
    db.moduleConfigs.add({ ...meta, id: LEGACY_CONTACT_PREFERENCES_ID, payload: { blacklist: { hideInTimeline: true } } }),
  ])
  await db.transactions.update('txn:5', { currency: 'USD', type: 'income', amountMinor: 2250 })

  const recent = renderDashboard()
  const headings = recent.getAllByRole('heading').map((heading) => heading.textContent)
  expect(headings).toEqual(['近期笔记', '近期记账', '近期联系人'])
  await Promise.all(['笔记 6', '流水 6', '新建档的联系人'].map((name) => recent.findByText(name)))
  const [notes, transactions, contacts] = recent.getAllByRole('list')

  const paths = (list: HTMLElement) => within(list).getAllByRole('link').map((item) => item.getAttribute('href'))
  expect(paths(notes)).toEqual([6, 5, 4, 3, 2].map((i) => `/notes/note%3A${i}`))
  expect(paths(transactions)).toEqual([6, 5, 4, 3, 2].map((i) => `/finance?focus=txn%3A${i}`))
  expect(paths(contacts)).toEqual([9, 6, 5, 4, 3].map((i) => `/crm/contact%3A${i}`))
  expect(within(transactions).getByRole('link', { name: /流水 6/ }).textContent).toContain('−€12.35')
  expect(within(transactions).getByRole('link', { name: /流水 5/ }).textContent).toMatch(/\+.*\$22\.50/)
  expect(within(notes).getAllByText('12/4')[0].getAttribute('datetime')).toBe('2026-12-04')
  expect(recent.queryByText('黑名单联系人')).toBeNull()
  expect(recent.queryByText('正文 甲')).toBeNull()

  for (const name of ['今日待办事项', '笔记字数统计', '收藏笔记', '应用热力图']) {
    expect(screen.getByRole('heading', { name })).toBeTruthy()
  }
  expect(screen.getByText('6 篇笔记')).toBeTruthy()
  expect(screen.getByRole('link', { name: '笔记 1' })).toBeTruthy()
})

it('空列表明确显示状态，笔记写入镜像后首页自动更新', async () => {
  const recent = renderDashboard()
  await waitFor(() => expect(recent.getAllByText('暂无记录')).toHaveLength(3))

  await act(async () => { await db.notes.add({ ...note(1), title: ' ' }) })
  expect(await recent.findByRole('link', { name: /未命名笔记/ })).toBeTruthy()
  expect(recent.getAllByText('暂无记录')).toHaveLength(2)
})
