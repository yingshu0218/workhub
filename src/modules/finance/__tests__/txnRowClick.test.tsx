// @vitest-environment jsdom
/**
 * 财务流水「列表行点击 → 凭证详情」回归（Issue #147）
 *
 * 财务中心和项目详情的流水都须打开对应的凭证详情抽屉。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import 'fake-indexeddb/auto'
import { db } from '@/db/db'
import FinancePage from '../FinancePage'
import ProjectDetailPage from '@/modules/projects/ProjectDetailPage'

const errors: unknown[] = []
beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
  errors.length = 0
  vi.spyOn(console, 'error').mockImplementation((...a) => { errors.push(a[0]) })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const ledger = {
  id: 'l1', name: '主账本', currency: 'CNY', openingBalance: 0, closingCycle: '月结' as const,
  createdAt: 0, updatedAt: 0, deleted: 0 as const, rev: 0,
}
const txn = (over: Record<string, unknown> = {}) => ({
  id: 't1', ledgerId: 'l1', type: 'expense' as const, amount: 1234, summary: '二期平台开发款',
  channel: '微信', occurredAt: 1_700_000_000_000, tags: [], status: '待对账' as const,
  updatedAt: 1, deleted: 0 as const, rev: 1,
  ...over,
})

function renderApp(initial: string) {
  return render(
    <MemoryRouter initialEntries={[initial]}>
      <Routes>
        <Route path="/finance" element={<FinancePage />} />
        <Route path="/projects/:id" element={<ProjectDetailPage />} />
      </Routes>
    </MemoryRouter>,
  )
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

describe('财务流水列表行点击 → 凭证详情（Issue #147）', () => {
  it('① 财务中心主列表：点行打开详情抽屉', async () => {
    await db.ledgers.put(ledger as never)
    await db.transactions.put(txn() as never)
    renderApp('/finance')
    fireEvent.click(await screen.findByText('二期平台开发款'))
    expect(await screen.findByText('财务流水凭证详情')).toBeTruthy()
  })

  it('② 项目详情「项目流水」：点行跳财务中心并打开详情', async () => {
    await db.projects.put({
      id: 'p1', name: '二期平台开发', color: '#0af', status: 'active',
      createdAt: 0, updatedAt: 0, deleted: 0, rev: 0,
    } as never)
    await db.ledgers.put(ledger as never)
    await db.transactions.put(txn() as never)
    await seedRelated('t1', 'projects', 'p1')
    renderApp('/projects/p1')
    fireEvent.click(await screen.findByText('二期平台开发款'))
    expect(await screen.findByText('财务流水凭证详情')).toBeTruthy()
  })

})
