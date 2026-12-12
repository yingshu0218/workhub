import { db } from '@/db/db'
import { SYNC_TABLES } from '@/sync/remoteNormalize'
import { clientSession, requireClientSession, type ClientSession } from './clientSession'
import type { Row } from '@/commands/core'

export interface MirrorChange {
  table: string
  id: string
  row: Row | null
  redacted?: boolean
  file?: { id: string; name: string }
}
export interface SyncBatch {
  mode: 'snapshot' | 'delta'
  generation: string
  schema: number
  owner: string
  watermark: number
  changes: MirrorChange[]
  nextCursor: string
  complete: boolean
  readCount: number
}
export const MIRROR_CURSOR = 'client:cursor'
const MIRROR_VERSION = 'client:mirrorVersion'
const REDACTION_VERSION = 'client:redactionVersion'
export async function mirrorVersion(target = db) {
  return Number((await target.meta.get(MIRROR_VERSION))?.value ?? 0)
}

/** 同一账号的多个标签共用镜像。校验与回填必须在同一写事务里排在清理之前或之后。 */
export async function cachePersonalQuery(
  context: ClientSession,
  key: string,
  result: Record<string, unknown>,
  startedAtVersion: number,
) {
  requireClientSession(context)
  const target = db
  await target.transaction('rw', target.meta, async () => {
    const [version, completed, commit, redaction] = await target.meta.bulkGet([
      MIRROR_VERSION, 'client:watermark', 'client:latestCommit', REDACTION_VERSION,
    ])
    requireClientSession(context)
    const current = Math.max(Number(completed?.value ?? -1), Number(commit?.value ?? -1))
    // 同步追上查询所见的水位时，响应仍有效。旧协议缺少水位时只能按本地失效版本判断。
    const stale = current >= 0 && Number.isSafeInteger(result.watermark)
      ? Number(result.watermark) < current
      : Number(version?.value ?? 0) !== startedAtVersion
    // 脱敏回执带原操作的旧水位，不能用它判断查询是否晚于实际清理。
    if (stale || Number(redaction?.value ?? 0) > startedAtVersion)
      throw new Error('QUERY_REFRESH_REQUIRED: 查询期间资料已更新，请重新读取')
    await target.meta.put({ key, value: result })
    requireClientSession(context)
  })
  requireClientSession(context)
}

export function notifyMirrorChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('workhub:changed'))
}
/** 缓存事务与游标必须共提交，缺页永远不发布半套首轮快照。 */
export async function publishMirror(
  changes: MirrorChange[],
  context: ClientSession,
  cursor?: string,
  snapshot = false,
  expectedCursor?: string,
  watermark?: number,
  expectedMirrorVersion?: number,
) {
  requireClientSession(context)
  const target = db
  let changed = changes.length > 0 || snapshot
  await target.transaction(
    'rw',
    [...SYNC_TABLES.map((t) => target.table(t)), target.meta],
    async () => {
      requireClientSession(context)
      const [prior, completed, latest, version, redaction] = await target.meta.bulkGet([
        MIRROR_CURSOR, 'client:watermark', 'client:latestCommit', MIRROR_VERSION, REDACTION_VERSION,
      ])
      const currentVersion = Number(version?.value ?? 0)
      const latestCommit = Number(latest?.value ?? 0)
      const redacted = changes.some((change) => change.redacted)
      changed ||= !!cursor && prior?.value !== cursor
      if (!cursor && completed) {
        if (watermark === undefined)
          throw new Error('RECEIPT_WATERMARK_REQUIRED: 回执缺少水位，请同步重建缓存')
        if (watermark <= Number(completed.value)) {
          changed = false
          return
        }
      }
      if (expectedCursor !== undefined && prior?.value !== expectedCursor)
        throw new Error('STALE_SYNC_BATCH: 已由较新批次更新')
      if (cursor && expectedMirrorVersion !== undefined && Number(redaction?.value ?? 0) > expectedMirrorVersion)
        throw new Error('SYNC_RESTART_REQUIRED: 同步期间收到脱敏回执，请重新同步')
      if (
        snapshot &&
        expectedMirrorVersion !== undefined &&
        currentVersion !== expectedMirrorVersion
      )
        throw new Error('SNAPSHOT_RESTART_REQUIRED: 快照期间镜像已更新')
      if (
        snapshot &&
        Math.max(latestCommit, Number(completed?.value ?? 0)) > Number(watermark ?? 0)
      )
        throw new Error('SNAPSHOT_RESTART_REQUIRED: 快照期间本端已有新提交')
      if (snapshot) {
        // 活动镜像只在全部快照完成后替换；旧库、旧草稿和旧队列完全不参与。
        for (const table of SYNC_TABLES) await target.table(table).clear()
        // 同世代删除登记跨修复快照保留，旧回执不能趁重建复活对象。
      }
      for (const change of changes) {
        if (!(SYNC_TABLES as readonly string[]).includes(change.table))
          throw new Error('INVALID_SYNC_TABLE')
        const table = target.table(change.table)
        const identity = change.table + '/' + change.id
        const mark = 'purged:' + identity
        const pending = 'redacted:' + identity
        if (change.redacted) {
          // 清理来源会一并脱敏同源流水、待办的旧回执。先移除本地旧值，等待当前权威行。
          await table.delete(change.id)
          await target.meta.put({ key: pending, value: watermark ?? -1 })
          continue
        }
        if (!change.row) {
          await table.delete(change.id)
          await target.meta.put({ key: mark, value: true })
          if (redaction || redacted) await target.meta.delete(pending)
          continue
        }
        const [purged, held] = redaction || redacted
          ? await target.meta.bulkGet([mark, pending])
          : [await target.meta.get(mark)]
        if (purged) {
          // 旧版误标和实际删除同为 true。不能自动撤销保护，也不能悄悄导出缺行的副本。
          if (snapshot && !change.row.deleted)
            throw new Error('MIRROR_PURGE_CONFLICT: 服务器快照与永久清理登记不一致，请核对后再导出')
          continue
        }
        if (held) {
          if (!cursor || watermark === undefined || watermark <= Number(held.value)) continue
          await target.meta.delete(pending)
        }
        const old = (await table.get(change.id)) as Row | undefined
        if (old && Number(old.rev || 0) > Number(change.row.rev || 0)) continue
        const row = { ...change.row, ...(change.file ? { remoteFile: change.file } : {}) }
        if (change.table === 'attachments' && old?.blob && old.rev === row.rev)
          Object.assign(row, { blob: old.blob })
        await table.put(row)
      }
      if (watermark !== undefined && !cursor)
        await target.meta.put({
          key: 'client:latestCommit',
          value: Math.max(latestCommit, watermark),
        })
      if (cursor) {
        await target.meta.put({ key: MIRROR_CURSOR, value: cursor })
        if (watermark !== undefined)
          await target.meta.put({ key: 'client:watermark', value: watermark })
      }
      if (changed) {
        await target.meta.put({ key: MIRROR_VERSION, value: currentVersion + 1 })
        if (redacted) await target.meta.put({ key: REDACTION_VERSION, value: currentVersion + 1 })
        // 直接删除主键范围，避免扫描随使用时间增长的所有永久清理登记。
        await target.meta.where('key').startsWith('query:').delete()
      }
      await target.meta.delete('client:stage')
    },
  )
  requireClientSession(context)
  if (changed) notifyMirrorChanged()
}
export async function applyClientReceipt(
  receipt: { generation?: string; sequence?: number; changes?: MirrorChange[] },
  context = clientSession(),
) {
  if (!context || !receipt.changes) return
  if (receipt.generation !== context.generation)
    throw new Error('RECOVERY_REVIEW_REQUIRED: 回执世代不同')
  await publishMirror(receipt.changes, context, undefined, false, undefined, receipt.sequence)
}
