import { createRepository } from './repository'
import { DEFAULT_WORKSPACE_ID, DEFAULT_WORKSPACE_ROLE, WORKSPACE_NAME_MAX } from '@/storage/workspace'
import type { Workspace } from '@/db/types'

/**
 * 工作空间仓储（2026-12-07）。
 *
 * ## 为什么单开一个文件而不是塞进 repositories/index.ts
 *
 * `index.ts` 的执行链部分必须保持零 Dexie / 零 UI 依赖（服务端执行器 bundle 会 import 它）。
 * 本文件只被浏览器侧 UI 引用（设置页改名），与 `localAdmin.ts` 同类。
 *
 * ## 名字的唯一真源
 *
 * 服务端 `workspaces` 集合的 `ws-main` 记录 —— 它在 `SYNC_TABLES` 里，所以**跨设备一致**。
 * 此前名字散落在两处写死的 `'Nexus Workspace'` 字面量与一份仅本机的 identity 档案里，
 * 用户改不了、换设备还会变回去；现在统一读这条记录（读侧见 `modules/workspace/hooks.ts`）。
 *
 * ## 刻意不提供的东西
 *
 * 没有 `ensureWorkspace()` 这类「读不到就补一条」的兜底写入：读取侧已经回落
 * `DEFAULT_WORKSPACE_NAME`，凭空写一条记录只会让「首启没落库」这个真问题被掩盖。
 * 也不要在这里再开一个读取口 —— UI 订阅统一走 `useWorkspaceName()`。
 */
const workspaceRepo = createRepository<Workspace>('workspaces')

/** 读当前工作空间（未建记录时返回 undefined，调用方按 DEFAULT_WORKSPACE_NAME 兜底） */
async function getWorkspace(): Promise<Workspace | undefined> {
  return await workspaceRepo.get(DEFAULT_WORKSPACE_ID)
}

/**
 * 改名（记录不存在时顺带建出来）。
 *
 * 为什么允许「不存在就建」：老实例升级后 `workspaces` 表是空的（首启建号那条链路只在
 * 空库时跑一次），用户却必须能改名 —— 否则他得先手工造一条记录才能改。
 *
 * @returns 落库后的工作空间名（已 trim）
 */
export async function renameWorkspace(rawName: string): Promise<string> {
  const name = rawName.trim()
  if (!name) throw new Error('工作空间名称不能为空')
  if (name.length > WORKSPACE_NAME_MAX) throw new Error(`工作空间名称最多 ${WORKSPACE_NAME_MAX} 位`)

  const existing = await getWorkspace()
  if (existing) {
    await workspaceRepo.update(DEFAULT_WORKSPACE_ID, { name })
    return name
  }
  // 记录不存在（老实例升级 / 首轮拉取未回填）→ 直接建出来，role 用单工作区形态的默认值
  await workspaceRepo.put({
    id: DEFAULT_WORKSPACE_ID,
    name,
    role: DEFAULT_WORKSPACE_ROLE,
    createdAt: Date.now(),
  })
  return name
}
