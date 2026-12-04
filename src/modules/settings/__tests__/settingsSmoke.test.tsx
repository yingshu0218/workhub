// @vitest-environment jsdom
import {it,expect,afterEach,vi} from 'vitest'
import {render,screen,fireEvent,cleanup,waitFor} from '@testing-library/react'
import {MemoryRouter} from 'react-router-dom'
import 'fake-indexeddb/auto'
import { db, NexusDB, selectCacheDatabase } from '@/db/db'
import { activateClientSession, suspendClientSession } from '@/storage/clientSession'
import { downloadText } from '@/shared/download'
import SettingsPage from '../SettingsPage'
vi.mock('@/platform/request',()=>({clientRequest:async()=>({items:[]})}))
vi.mock('@/shared/download', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/shared/download')>(),
  downloadText: vi.fn(),
}))
afterEach(() => {
  cleanup()
  vi.mocked(downloadText).mockClear()
})
it('设置分组可切换，字体预设和旧队列核对入口可达', async () => {
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  for (const [label, marker] of [
    ['账号与服务器', '服务器地址'],
    ['Agent 接入', '生成一次性配对码'],
    ['数据与备份', '旧客户端待核对数据'],
    ['外观与偏好', '界面风格'],
    ['关于', '版本信息'],
  ]) {
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(await screen.findByText(marker, { exact: false })).toBeTruthy()
  }
  fireEvent.click(screen.getByRole('button', { name: '字体与排版' }))
  expect(await screen.findByRole('heading', { name: '字体预设' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: '云端同步' })).toBeNull()
})
it('外观提供主题、密度与快捷键',async()=>{
 render(<MemoryRouter><SettingsPage/></MemoryRouter>);fireEvent.click(screen.getByRole('button',{name:'外观与偏好'}))
 for(const [label,marker] of [['外观与主题','界面风格'],['色彩与密度','圆角与信息密度'],['通用与快捷键','通用偏好设定']]){fireEvent.click(screen.getByRole('button',{name:label}));expect(await screen.findByText(marker,{exact:false})).toBeTruthy()}
})

it('当前缓存与旧库分别导出原库中的专注历史', async () => {
  const legacyDb = new NexusDB('nexus-workspace')
  const legacyFocus = { id: 'legacy-focus', startedAt: 1, completedAt: 60001, minutes: 1 }
  const currentFocus = { id: 'current-focus', startedAt: 2, completedAt: 120002, minutes: 2 }
  const session = activateClientSession('focus-export-owner', 'focus-export-generation', 6)
  const currentDb = db
  try {
    await legacyDb.focusSessions.put(legacyFocus)
    legacyDb.close()
    await currentDb.focusSessions.put(currentFocus)

    render(<MemoryRouter><SettingsPage /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: '数据与备份' }))
    fireEvent.click(screen.getByRole('button', { name: '导出当前缓存与未提交草稿' }))
    await waitFor(() => expect(downloadText).toHaveBeenCalledTimes(1))
    const [currentJson, currentMime, currentName] = vi.mocked(downloadText).mock.calls[0]
    expect([currentMime, currentName]).toEqual(['application/json', '当前缓存副本.json'])
    expect(JSON.parse(currentJson)).toMatchObject({
      session,
      tables: { focusSessions: [currentFocus] },
    })

    const legacyButton = screen.getByRole('button', { name: '导出旧库和旧队列供核对' }) as HTMLButtonElement
    await waitFor(() => expect(legacyButton.disabled).toBe(false))
    fireEvent.click(legacyButton)
    await waitFor(() => expect(downloadText).toHaveBeenCalledTimes(2))
    const [legacyJson, legacyMime, legacyName] = vi.mocked(downloadText).mock.calls[1]
    expect([legacyMime, legacyName]).toEqual(['application/json', '旧客户端待核对.json'])
    expect(JSON.parse(legacyJson)).toMatchObject({
      kind: 'legacy-review',
      tables: { focusSessions: [legacyFocus] },
    })
  } finally {
    suspendClientSession()
    await Promise.all([currentDb.delete(), legacyDb.delete()])
    selectCacheDatabase('nexus-workspace')
  }
})
