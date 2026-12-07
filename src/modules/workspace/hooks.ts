import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '@/db/db'
import { DEFAULT_WORKSPACE_ID, DEFAULT_WORKSPACE_NAME } from '@/storage/workspace'
import type { Workspace } from '@/db/types'

/**
 * 订阅当前工作空间名（2026-11-18）。
 *
 * ## 为什么读 Dexie 而不是 storage 适配层
 *
 * `storage` 适配层是给**执行链**用的（服务端 bundle 也要它）；UI 订阅一律走
 * `db` + `useLiveQuery`（与 `queries/hooks.ts` 同一口径），这样改名后所有挂载中的
 * 消费端（侧栏、灵感页、设置页）自动重渲染，不需要额外广播。
 *
 * ## 为什么返回兜底名而不是 undefined
 *
 * 消费方只有两处副标题，它们没有「加载中」态 —— 闪一帧空白比直接显示默认名更糟。
 * 读不到记录（老实例表是空的 / 首轮拉取未回填）时回落 `DEFAULT_WORKSPACE_NAME`。
 */
export function useWorkspaceName(): string {
  const name = useLiveQuery(
    async () => {
      const row = (await db.workspaces.get(DEFAULT_WORKSPACE_ID)) as Workspace | undefined
      return row && !row.deleted && row.name?.trim() ? row.name : DEFAULT_WORKSPACE_NAME
    },
    [],
    DEFAULT_WORKSPACE_NAME,
  )
  return name ?? DEFAULT_WORKSPACE_NAME
}

/** 订阅整条工作空间记录（设置页要拿 role / createdAt 判断是否已建记录） */
export function useWorkspace(): Workspace | undefined {
  return useLiveQuery(
    async () => {
      const row = (await db.workspaces.get(DEFAULT_WORKSPACE_ID)) as Workspace | undefined
      return row && !row.deleted ? row : undefined
    },
    [],
    undefined,
  )
}
