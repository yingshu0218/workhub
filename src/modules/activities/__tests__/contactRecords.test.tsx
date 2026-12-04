// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { queryPersonal } from '@/domain/personal'
import ContactPage from '../ContactPage'
import RecordsPage from '../RecordsPage'

vi.mock('@/domain/personal', () => ({ queryPersonal: vi.fn() }))
vi.mock('@/modules/crm/contactHeat', () => ({ useContactHeatFor: () => undefined }))
vi.mock('@/queries/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/queries/hooks')>()),
  useRecord: () => undefined,
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it.each(['a', 'b'])('联系人 %s 的相关流水可打开同一记录详情', async (contactId) => {
  const txn = {
    id: 'txn:split',
    summary: '共享开发款',
    amountMinor: 123400,
    currency: 'CNY',
    status: '待对账',
  }
  vi.mocked(queryPersonal).mockImplementation(async (name, input) => {
    const args = input as Record<string, unknown>
    const page = { generation: 'fixture-generation', items: [] }
    if (name === 'get_contact_context' && args.id === contactId) {
      return {
        ...page,
        items: [{ id: contactId, name: '联系人 ' + contactId }],
        finance: { totals: { CNY: { incomeMinor: 0, expenseMinor: txn.amountMinor } } },
      }
    }
    if (name === 'query_finance' && args.contactId === contactId) return { ...page, items: [txn] }
    if (name === 'get_record' && args.id === txn.id && !args.view) return { ...page, items: [txn] }
    return page
  })

  render(
    <MemoryRouter initialEntries={['/crm/' + contactId]}>
      <Routes>
        <Route path="/crm/:id" element={<ContactPage />} />
        <Route path="/records" element={<RecordsPage />} />
        <Route path="/record/:table/:id" element={<RecordsPage detail />} />
      </Routes>
    </MemoryRouter>,
  )

  expect(await screen.findByRole('heading', { name: '联系人 ' + contactId })).toBeTruthy()
  expect(screen.getByText(/支出.*1,234\.00/)).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: '查看相关流水' }))
  const record = await screen.findByRole('link', { name: '共享开发款' })
  expect(record.getAttribute('href')).toBe('/record/transactions/txn%3Asplit')
  fireEvent.click(record)
  expect(await screen.findByRole('heading', { name: '记录详情' })).toBeTruthy()
  expect(await screen.findByRole('link', { name: '共享开发款' })).toBeTruthy()
  expect(queryPersonal).toHaveBeenCalledWith('get_record', { table: 'transactions', id: txn.id })
})
