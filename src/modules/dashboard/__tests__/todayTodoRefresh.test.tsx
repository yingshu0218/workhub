// @vitest-environment jsdom
/**
 * 复现「添加今日待办后首页没有刷新待办事项」。
 *
 * 走真实链路：storage（server-first 适配器）提交 → 服务端回执 → applyClientReceipt 写本地镜像
 * → 首页 useCollection（liveQuery）→ TodayTodosCard 分组。中间任何一环断了，首页都不会出现新条目。
 */
import { afterEach, expect, it, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import 'fake-indexeddb/auto'
import { db } from '@/db/db'
import { activateClientSession, suspendClientSession } from '@/storage/clientSession'
import { createServerFirstAdapter } from '@/storage/serverFirst'
import { setStorageAdapter, resetStorageAdapter, storage } from '@/storage'
import { saveTodoWithList } from '@/repositories'
import { useCollection } from '@/queries/hooks'
import type { Todo } from '@/db/types'
import type { Command } from '@/commands/core'
import { TodayTodosCard } from '../cards'
import { shanghaiDayKey } from '../calendar'

function Home() {
  const todos = useCollection<Todo>('todos')
  return <TodayTodosCard todos={todos} todayStr={shanghaiDayKey(Date.now())} />
}

afterEach(() => {
  cleanup()
  suspendClientSession()
  resetStorageAdapter()
  localStorage.clear()
})

it('提交今日待办后首页立即出现该条目', async () => {
  activateClientSession('owner-1', 'generation-1', 6)
  setStorageAdapter(
    createServerFirstAdapter({
      transport: {
        generation: async () => 'generation-1',
        lookup: async () => ({ committed: false }),
        commit: vi.fn(async (command: Command) => ({
          operationId: 'op-1',
          requestId: command.requestId,
          generation: command.generation,
          sequence: 1,
          changes: command.writes.map((w) => ({
            table: w.table,
            id: w.id,
            row: w.kind === 'put' ? w.value! : null,
          })),
        })),
      },
    }),
  )

  render(
    <MemoryRouter>
      <Home />
    </MemoryRouter>,
  )
  expect(await screen.findByText('今日暂无待完成事项')).toBeTruthy()

  // 上海时间当天中午，避开设备时区造成的跨日
  const today = shanghaiDayKey(Date.now())
  const dueAt = Date.parse(`${today}T04:00:00Z`)
  const now = Date.now()
  await saveTodoWithList(
    {
      id: 'td-today',
      title: '首页刷新验证',
      status: 'todo',
      dueAt,
      createdAt: now,
      updatedAt: now,
      deleted: 0,
      rev: 0,
    } as Todo,
    undefined,
  )

  expect(await screen.findByText('首页刷新验证')).toBeTruthy()
  expect(await db.todos.get('td-today')).toBeTruthy()
  expect(storage).toBeTruthy()
})

it('已有同步水位时提交今日待办，首页仍然刷新', async () => {
  activateClientSession('owner-1', 'generation-1', 6)
  // 真实环境：首轮同步已完成，镜像里已有水位
  await db.meta.put({ key: 'client:watermark', value: 5 })
  setStorageAdapter(
    createServerFirstAdapter({
      transport: {
        generation: async () => 'generation-1',
        lookup: async () => ({ committed: false }),
        commit: vi.fn(async (command: Command) => ({
          operationId: 'op-2',
          requestId: command.requestId,
          generation: command.generation,
          sequence: 6,
          changes: command.writes.map((w) => ({
            table: w.table,
            id: w.id,
            row: w.kind === 'put' ? w.value! : null,
          })),
        })),
      },
    }),
  )

  render(
    <MemoryRouter>
      <Home />
    </MemoryRouter>,
  )
  expect(await screen.findByText('今日暂无待完成事项')).toBeTruthy()

  const today = shanghaiDayKey(Date.now())
  const now = Date.now()
  await saveTodoWithList(
    {
      id: 'td-watermark',
      title: '带水位验证',
      status: 'todo',
      dueAt: Date.parse(`${today}T04:00:00Z`),
      createdAt: now,
      updatedAt: now,
      deleted: 0,
      rev: 0,
    } as Todo,
    undefined,
  )

  expect(await screen.findByText('带水位验证')).toBeTruthy()
})

it('未设截止时间的待办已写入镜像，但不进首页「今日待办」卡片', async () => {
  activateClientSession('owner-1', 'generation-1', 6)
  // ⚠️ 必须清表：上一条用例留下了 client:watermark=5，而本次回执 sequence=1，
  // 会被 publishMirror 判定为「水位未推进」而整批跳过 —— 那测的就不是首页口径了。
  await Promise.all(db.tables.map((t) => t.clear()))
  setStorageAdapter(
    createServerFirstAdapter({
      transport: {
        generation: async () => 'generation-1',
        lookup: async () => ({ committed: false }),
        commit: vi.fn(async (command: Command) => ({
          operationId: 'op-3',
          requestId: command.requestId,
          generation: command.generation,
          sequence: 1,
          changes: command.writes.map((w) => ({
            table: w.table,
            id: w.id,
            row: w.kind === 'put' ? w.value! : null,
          })),
        })),
      },
    }),
  )

  render(
    <MemoryRouter>
      <Home />
    </MemoryRouter>,
  )

  const now = Date.now()
  await saveTodoWithList(
    {
      id: 'td-no-due',
      title: '没有截止时间',
      status: 'todo',
      createdAt: now,
      updatedAt: now,
      deleted: 0,
      rev: 0,
    } as Todo,
    undefined,
  )

  // 写入是成功的（缓存镜像里确实有这条）
  expect(await db.todos.get('td-no-due')).toBeTruthy()
  // 但首页口径是「只看今天到期」，没有 dueAt 的条目不属于这一组
  expect(await screen.findByText('今日暂无待完成事项')).toBeTruthy()
  expect(screen.queryByText('没有截止时间')).toBeNull()
})

it('已过期的待办不进首页（归待办中心「已过期」预设清单）', async () => {
  activateClientSession('owner-1', 'generation-1', 6)
  await Promise.all(db.tables.map((t) => t.clear()))
  setStorageAdapter(
    createServerFirstAdapter({
      transport: {
        generation: async () => 'generation-1',
        lookup: async () => ({ committed: false }),
        commit: vi.fn(async (command: Command) => ({
          operationId: 'op-4',
          requestId: command.requestId,
          generation: command.generation,
          sequence: 1,
          changes: command.writes.map((w) => ({
            table: w.table,
            id: w.id,
            row: w.kind === 'put' ? w.value! : null,
          })),
        })),
      },
    }),
  )

  render(
    <MemoryRouter>
      <Home />
    </MemoryRouter>,
  )

  const now = Date.now()
  const yesterday = shanghaiDayKey(now - 86_400_000)
  await saveTodoWithList(
    {
      id: 'td-overdue',
      title: '昨天该交的',
      status: 'todo',
      dueAt: Date.parse(`${yesterday}T04:00:00Z`),
      createdAt: now,
      updatedAt: now,
      deleted: 0,
      rev: 0,
    } as Todo,
    undefined,
  )

  // 写入成功，但首页只看今天 → 不显示、也没有逾期计数胶囊
  expect(await db.todos.get('td-overdue')).toBeTruthy()
  expect(await screen.findByText('今日暂无待完成事项')).toBeTruthy()
  expect(screen.queryByText('昨天该交的')).toBeNull()
  expect(screen.queryByText(/逾期/)).toBeNull()
})
