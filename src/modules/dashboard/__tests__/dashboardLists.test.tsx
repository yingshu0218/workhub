// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { db } from '@/db/db'
import type { Note, Transaction } from '@/db/types'
import { ToastProvider } from '@/design-system/Toast'
import { FAVORITE_NOTE_TAG } from '@/modules/notes/metadata'
import DashboardPage from '../DashboardPage'

vi.mock('../ActivityHeatmap', () => ({ default: () => <h2>应用热力图</h2> }))
vi.mock('@/modules/identity', () => ({ useUserName: () => '测试' }))

const midnight = Date.parse('2026-12-04T00:30:00+08:00')
const meta = { updatedAt: midnight, deleted: 0 as const, rev: 1 }

function note(i: number): Note {
  return {
    ...meta, id: `note:${i}`, title: `笔记 ${i}`, markdown: '正文 甲',
    tags: i <= 6 ? [FAVORITE_NOTE_TAG] : [], createdAt: midnight, updatedAt: midnight + i * 1_000,
  }
}

function txn(i: number): Transaction {
  return {
    ...meta, id: `txn:${i}`, summary: `流水 ${i}`, ledgerId: 'ledger', type: 'expense',
    amount: 12.35, channel: '', status: '已结算', tags: [], occurredAt: midnight + i * 1_000,
  }
}

function renderDashboard() {
  render(<MemoryRouter><ToastProvider><DashboardPage /></ToastProvider></MemoryRouter>)
  return within(screen.getByRole('complementary', { name: '收藏与近期记录' }))
}

afterEach(async () => {
  cleanup()
  await Promise.all([db.notes.clear(), db.transactions.clear(), db.ledgers.clear()])
})

it('首页同一列依次展示全部收藏、近期笔记和账单，列表可打开对应记录', async () => {
  const indexes = [1, 2, 3, 4, 5, 6, 7, 8]
  await Promise.all([
    db.notes.bulkAdd([...indexes.map(note), { ...note(9), tags: [FAVORITE_NOTE_TAG], deleted: 1 }]),
    db.transactions.bulkAdd([...indexes.map(txn), { ...txn(9), deleted: 1 }]),
    db.ledgers.add({ ...meta, id: 'ledger', name: '旧 EUR 账本', currency: 'EUR', openingBalance: 0, closingCycle: '月结', createdAt: midnight }),
  ])
  await db.transactions.update('txn:7', { currency: 'USD', type: 'income', amountMinor: 2250 })

  const column = renderDashboard()
  const headings = column.getAllByRole('heading').map((heading) => heading.textContent)
  expect(headings).toEqual(['收藏的笔记', '近期笔记', '近期账单'])
  await Promise.all(['笔记 1', '笔记 8', '流水 8'].map((name) => column.findByText(name)))
  const [favorites, notes, transactions] = column.getAllByRole('list')

  const paths = (list: HTMLElement) => within(list).getAllByRole('link').map((item) => item.getAttribute('href'))
  expect(paths(favorites)).toEqual([6, 5, 4, 3, 2, 1].map((i) => `/notes/note%3A${i}`))
  expect(paths(notes)).toEqual([8, 7, 6, 5, 4].map((i) => `/notes/note%3A${i}`))
  expect(paths(transactions)).toEqual([8, 7, 6, 5, 4].map((i) => `/finance?focus=txn%3A${i}`))
  expect(column.getByRole('link', { name: '查看全部收藏笔记' }).getAttribute('href')).toBe(`/notes?tag=${encodeURIComponent(FAVORITE_NOTE_TAG)}`)
  expect(within(transactions).getByRole('link', { name: /流水 8/ }).textContent).toContain('−€12.35')
  expect(within(transactions).getByRole('link', { name: /流水 7/ }).textContent).toMatch(/\+.*\$22\.50/)
  expect(within(notes).getAllByText('12/4')[0].getAttribute('datetime')).toBe('2026-12-04')
  expect(column.queryByText('正文 甲')).toBeNull()

  for (const name of ['今日待办事项', '笔记字数统计', '应用热力图']) {
    expect(screen.getByRole('heading', { name })).toBeTruthy()
  }
  expect(screen.getByText('8 篇笔记')).toBeTruthy()
})

it('空列表明确显示状态，笔记写入镜像后首页自动更新', async () => {
  const column = renderDashboard()
  const favorites = within(column.getByRole('region', { name: '收藏的笔记' }))
  const recentNotes = within(column.getByRole('region', { name: '近期笔记' }))
  await waitFor(() => expect(column.getAllByText('暂无记录')).toHaveLength(2))
  expect(favorites.getByText('暂无收藏')).toBeTruthy()
  expect(favorites.getByRole('link', { name: '去收藏 →' }).getAttribute('href')).toBe('/notes')

  await act(async () => { await db.notes.add({ ...note(1), title: ' ' }) })
  expect(await favorites.findByRole('link', { name: '未命名笔记' })).toBeTruthy()
  expect(await recentNotes.findByRole('link', { name: /未命名笔记/ })).toBeTruthy()
  expect(column.getAllByText('暂无记录')).toHaveLength(1)
})
