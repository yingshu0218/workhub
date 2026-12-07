// @vitest-environment jsdom
/**
 * 工作空间名的行为锁（2026-11-18）
 *
 * 锁四条判据（都是「错了会静默出事」的那类）：
 *  1. 读不到记录时回落默认名 —— 侧栏副标题不能空着（老实例升级后 workspaces 表是空的）；
 *  2. 改名写的是 `ws-main` 这条**服务端同步记录**，不是本机 localStorage；
 *  3. 记录不存在时改名会**顺带建出来** —— 否则老实例用户得先手工造记录才能改名；
 *  4. 空串与超长名被拒，且**不落库**（脏值一旦写进去，侧栏会显示空白或被截断）。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { db } from '@/db/db'
import { ensureWorkspace, getWorkspace, renameWorkspace } from '@/repositories/workspaces'
import { DEFAULT_WORKSPACE_ID, DEFAULT_WORKSPACE_NAME, WORKSPACE_NAME_MAX } from '@/storage/workspace'

describe('工作空间名', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()))
  })

  it('读不到记录时回落默认名（老实例升级后 workspaces 表是空的）', async () => {
    expect(await getWorkspace()).toBeUndefined()
    const { readWorkspaceName } = await import('@/repositories/workspaces')
    expect(await readWorkspaceName()).toBe(DEFAULT_WORKSPACE_NAME)
  })

  it('改名写入 ws-main 记录并可读回', async () => {
    await renameWorkspace('青枫工作室')

    const row = await getWorkspace()
    expect(row?.id).toBe(DEFAULT_WORKSPACE_ID)
    expect(row?.name).toBe('青枫工作室')
    expect(row?.role).toBe('Personal')
  })

  it('改名去首尾空白', async () => {
    expect(await renameWorkspace('  青枫工作室  ')).toBe('青枫工作室')
    expect((await getWorkspace())?.name).toBe('青枫工作室')
  })

  it('记录不存在时改名会建出来（老实例不必先手工造记录）', async () => {
    expect(await db.workspaces.count()).toBe(0)
    await renameWorkspace('我的空间')
    expect(await db.workspaces.count()).toBe(1)
  })

  it('再次改名是更新同一条记录，不会造出第二个工作空间', async () => {
    await renameWorkspace('第一次')
    await renameWorkspace('第二次')

    expect(await db.workspaces.count()).toBe(1)
    expect((await getWorkspace())?.name).toBe('第二次')
  })

  it('空串被拒且不落库', async () => {
    await expect(renameWorkspace('   ')).rejects.toThrow(/不能为空/)
    expect(await db.workspaces.count()).toBe(0)
  })

  it('超长名被拒且不落库（侧栏副标题是 truncate 单行，超长只会写脏列）', async () => {
    await expect(renameWorkspace('a'.repeat(WORKSPACE_NAME_MAX + 1))).rejects.toThrow(/最多/)
    expect(await db.workspaces.count()).toBe(0)
    // 边界值本身是合法的
    await renameWorkspace('a'.repeat(WORKSPACE_NAME_MAX))
    expect((await getWorkspace())?.name).toHaveLength(WORKSPACE_NAME_MAX)
  })

  it('ensureWorkspace 幂等：已有记录时不再写第二条', async () => {
    await renameWorkspace('已有名字')
    await ensureWorkspace()
    await ensureWorkspace()

    expect(await db.workspaces.count()).toBe(1)
    expect((await getWorkspace())?.name).toBe('已有名字')
  })

  it('ensureWorkspace 在空库时补一条默认名记录', async () => {
    await ensureWorkspace()
    expect((await getWorkspace())?.name).toBe(DEFAULT_WORKSPACE_NAME)
  })
})
