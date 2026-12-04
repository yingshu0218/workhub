// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import { usePersonalQuery } from '@/queries/personal'
import TimelinePage from '../TimelinePage'

vi.mock('@/queries/personal', () => ({ usePersonalQuery: vi.fn() }))

it('主线显示事件关联与联系人，无联系人深链独立提供详情', () => {
  vi.mocked(usePersonalQuery).mockImplementation(name => ({
    data: {
      generation: 'fixture-generation',
      items: name === 'get_record' ? [{
        table: 'activities', id: 'focused', title: '已定位的活动', path: '/activities/focused',
      }] : name === 'query_contact_timeline' ? [{
        sourceType: 'activity', sourceId: 'linked', key: 'activity:linked',
        record: { table: 'activities', id: 'linked', title: '与小王见面', path: '/activities/linked' },
        contacts: [{ id: 'wang', name: '小王' }],
      }] : [],
    },
    loading: false, error: '', reload: vi.fn(), more: vi.fn(async () => {}),
  }))

  render(<MemoryRouter initialEntries={['/timeline?focus=focused']}><TimelinePage /></MemoryRouter>)

  expect(usePersonalQuery).toHaveBeenCalledWith('query_contact_timeline', { limit: 30, timeZone: 'Asia/Shanghai' })
  expect(usePersonalQuery).toHaveBeenCalledWith('get_record', { table: 'activities', id: 'focused' }, true)
  const region = screen.getByRole('region', { name: '定位的事件' })
  expect(within(region).getByRole('link', { name: '已定位的活动' }).getAttribute('href')).toBe('/activities/focused')
  expect(screen.getAllByRole('link', { name: '已定位的活动' })).toHaveLength(1)
  expect(screen.getByRole('link', { name: '与小王见面' }).getAttribute('href')).toBe('/activities/linked')
  expect(screen.getByRole('link', { name: '查看事件图谱' }).getAttribute('href')).toBe('/graph?table=activities&id=linked')
  const contacts = screen.getByRole('list', { name: '关联联系人' })
  expect(within(contacts).getByRole('link', { name: '小王' }).getAttribute('href')).toBe('/crm/wang')
})

it('保留明确的联系人档案深链并覆盖旧筛选参数', () => {
  vi.mocked(usePersonalQuery).mockReturnValue({
    data: { generation: 'fixture-generation', items: [] },
    loading: false, error: '', reload: vi.fn(), more: vi.fn(async () => {}),
  })
  render(
    <MemoryRouter initialEntries={['/crm/wang/timeline?contactId=other&sourceType=legacy_finance&q=沟通']}>
      <Routes><Route path="/crm/:id/timeline" element={<TimelinePage />} /></Routes>
    </MemoryRouter>,
  )
  expect(usePersonalQuery).toHaveBeenCalledWith('query_contact_timeline', {
    limit: 30, timeZone: 'Asia/Shanghai', contactId: 'wang', q: '沟通', directContact: true,
  })
  expect(screen.getByRole('link', { name: '返回联系人档案' }).getAttribute('href')).toBe('/crm/wang')
})
