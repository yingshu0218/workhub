// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import { usePersonalQuery } from '@/queries/personal'
import TimelinePage from '../TimelinePage'

vi.mock('@/queries/personal', () => ({ usePersonalQuery: vi.fn() }))

it('时间线深链在有名称的区域显示统一详情查询返回的事件', () => {
  vi.mocked(usePersonalQuery).mockImplementation(name => ({
    data: {
      generation: 'fixture-generation',
      items: name === 'get_record' ? [{
        table: 'activities', id: 'focused', title: '已定位的活动', path: '/activities/focused',
      }] : [],
    },
    loading: false, error: '', reload: vi.fn(), more: vi.fn(async () => {}),
  }))

  render(<MemoryRouter initialEntries={['/timeline?focus=focused']}><TimelinePage /></MemoryRouter>)

  expect(usePersonalQuery).toHaveBeenCalledWith('get_record', { table: 'activities', id: 'focused' }, true)
  const region = screen.getByRole('region', { name: '定位的事件' })
  expect(within(region).getByRole('link', { name: '已定位的活动' }).getAttribute('href')).toBe('/activities/focused')
})
