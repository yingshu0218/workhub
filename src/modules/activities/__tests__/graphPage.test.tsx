// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { usePersonalQuery } from '@/queries/personal'
import GraphPage from '../GraphPage'

vi.mock('@/queries/personal', () => ({ usePersonalQuery: vi.fn() }))
vi.mock('../EntityPicker', () => ({ default: () => null }))
vi.mock('@/modules/crm/graph/themes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/crm/graph/themes')>()
  return {
    ...actual,
    useCanvasTheme: () => ({
      theme: actual.CANVAS_THEMES.morning,
      pref: 'morning',
      setPref: vi.fn(),
    }),
  }
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('联系人力图只绘制端点存活的明确关系，并从边打开同一来源', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  const contact = (id: string, name: string) => ({
    id,
    key: `customers:${id}`,
    table: 'customers',
    name,
  })
  const data = {
    generation: 'fixture-generation',
    items: [
      contact('a', '甲'),
      contact('b', '乙'),
      { key: 'activities:event', table: 'activities', title: '旁支活动' },
    ],
    edges: [
      {
        id: 'missing',
        from: 'customers:a',
        to: 'customers:missing',
        semantic: 'explicit_relationship',
        label: '失效关系',
      },
      {
        id: 'participant',
        from: 'customers:a',
        to: 'activities:event',
        semantic: 'event_participation',
        label: '活动参与',
      },
      {
        id: 'valid',
        from: 'customers:a',
        to: 'customers:b',
        semantic: 'explicit_relationship',
        label: '合作伙伴',
        evidence: { path: '/activities/evidence' },
      },
    ],
  }
  vi.mocked(usePersonalQuery).mockImplementation((name) => ({
    data: name === 'query_graph' ? data : undefined,
    error: '',
    loading: false,
    reload: vi.fn(),
    more: vi.fn(async () => {}),
  }))
  render(
    <MemoryRouter initialEntries={['/graph?table=customers&id=a']}>
      <GraphPage />
    </MemoryRouter>,
  )
  const svg = screen.getByLabelText('事实关系图')
  await waitFor(() => expect(svg.querySelectorAll('line')).toHaveLength(1))
  expect(svg.querySelectorAll('g[role="button"]')).toHaveLength(2)
  expect(screen.queryByText(/失效关系|活动参与|旁支活动/)).toBeNull()
  fireEvent.click(svg.querySelector('line')!)
  expect(screen.getByRole('link', { name: '查看来源事件与依据' }).getAttribute('href')).toBe(
    '/activities/evidence',
  )
  fireEvent.click(screen.getByRole('button', { name: '放大' }))
  expect(svg.firstElementChild?.getAttribute('transform')).toContain('scale(1.2)')
})
