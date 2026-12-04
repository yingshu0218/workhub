import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Note, NoteFolder, TrashSnapshot } from '@/db/types'
import { db } from '@/db/db'
import { storage } from '@/storage'
import { newId, noteFolderRepo, saveNoteWithMentions, setNoteFolder } from '@/repositories'
import { settingsRepo } from '@/repositories/localAdmin'
import { cascadeSoftDeleteLinks, memberIndexOf } from '@/repositories/links'
import type { Link } from '@/db/types'
import { useCollection, useQuery } from '@/queries/hooks'
import { useToast } from '@/design-system/Toast'
import { connectionEpoch } from '@/platform/endpoint'
import { personalRequest } from '@/domain/personal'
import { applyClientReceipt } from '@/storage/clientMirror'
import { clientSession, scopedClientKey } from '@/storage/clientSession'
import { planRequestId, type Receipt } from '@/storage/commandPlan'
import { pendingCommandFor, recoverPendingCommand, withMirrorLock } from '@/storage/serverFirst'
import { isFavoriteNote, readNoteTags, wordCount } from './metadata'

/**
 * 笔记模块领域查询 Hook（组件不直碰 Dexie，存储切换只改查询层）
 */

const EMPTY: Note[] = []
const UNTITLED_NOTE = '未命名笔记'
const activeCreations = new Set<string>()

function noteCreationRequestId(id: string): string {
  return planRequestId([{ table: 'notes', id, kind: 'put', value: { id, rev: 1 } }])
}

function pendingNoteCreation(id: string) {
  const command = pendingCommandFor('notes', id)
  const write = command?.writes[0]
  if (
    write?.table === 'notes' &&
    write.id === id &&
    write.kind === 'put' &&
    write.value?.title === UNTITLED_NOTE &&
    write.value.markdown === '' &&
    command?.requestId === noteCreationRequestId(id) &&
    command.reads?.some((read) => read.table === 'notes' && read.id === id && read.rev === null)
  ) return command
}

/** 首页与笔记列表共用编辑器的建档路径。首页未指定文件夹时读取本地偏好。 */
export function useCreateNote() {
  const navigate = useNavigate()
  const toast = useToast()
  const [creating, setCreating] = useState(false)

  async function createNote(folderId?: string | null) {
    const session = clientSession()
    const key = scopedClientKey('workhub.draft.note-create')
    const epoch = connectionEpoch()
    const current = () => epoch === connectionEpoch() && session?.key === clientSession()?.key
    if (activeCreations.has(key)) return
    activeCreations.add(key)
    setCreating(true)

    let submitted: string | undefined
    function clearCreation(id: string) {
      if (session && localStorage.getItem(key) === id) localStorage.removeItem(key)
    }
    function openNote(id: string) {
      if (!current()) return
      clearCreation(id)
      navigate(`/notes/${id}?edit=1`)
    }
    try {
      // 两个入口与刷新都能找到原 ID；作用域由当前站点、账号、世代和 Schema 决定。
      const originalId = session && localStorage.getItem(key)
      if (session && originalId) {
        const pending = pendingNoteCreation(originalId)
        if (pending) {
          if (pending.generation !== session.generation)
            throw new Error('原笔记创建请求属于其他数据世代，请先核对')
          submitted = originalId
          await recoverPendingCommand('notes', originalId, true)
          submitted = undefined
        }
        if (!current()) return
        const cached = await storage.get<Note>('notes', originalId)
        if (!current()) return
        if (cached) {
          if (cached.deleted) {
            clearCreation(originalId)
            throw new Error('原笔记已删除，可在回收站查看')
          }
          openNote(originalId)
          return
        }
        // 回执与镜像写入之间刷新时，原计划可能已清掉；先按建档请求号回查服务端。
        const requestId = noteCreationRequestId(originalId)
        const result = await personalRequest('operations/lookup', { requestId, generation: session.generation })
        if (!current()) return
        if (result.committed) {
          const receipt = result.receipt as Receipt
          if (receipt?.requestId !== requestId || receipt.generation !== session.generation)
            throw new Error('原笔记的提交回执待核对')
          const change = receipt.changes.find((item) => item.table === 'notes' && item.id === originalId)
          if (!change?.row) {
            clearCreation(originalId)
            throw new Error('原笔记已不可用，请核对日志')
          }
          await withMirrorLock(async () => {
            if (current()) await applyClientReceipt(receipt, session)
          })
          openNote(originalId)
          return
        }
        if (result.pending) throw new Error('原笔记的创建结果待核对')
        clearCreation(originalId)
      }

      let destination = folderId
      if (destination === undefined) {
        const preferred = (await settingsRepo.get()).notes?.defaultFolderId
        destination = preferred && (await noteFolderRepo.get(preferred)) ? preferred : null
      }
      if (!current()) return
      const id = newId('note')
      if (session) localStorage.setItem(key, id)
      submitted = id
      await saveNoteWithMentions(
        { id, title: UNTITLED_NOTE, markdown: '', tags: [], createdAt: Date.now() },
        destination,
      )
      openNote(id)
    } catch (error) {
      if (!current()) return
      if (submitted && pendingNoteCreation(submitted)) {
        toast.error('新建笔记结果待核对，再次点击可核对或重试原请求')
      } else {
        if (submitted) clearCreation(submitted)
        toast.error(`新建笔记失败：${String(error)}`)
      }
    } finally {
      activeCreations.delete(key)
      setCreating(false)
    }
  }

  return { createNote, creating }
}

/** 笔记列表投影行（审计 P2-6）：不携带 markdown 大字段，正文不进列表内存。
 *  v16 起不含归属（folderId 已迁 member link）——归属一律走 useNoteFolderIdOf 索引 */
export interface NoteListItem {
  id: string
  title: string
  tags: string[]
  updatedAt: number
}

/** 投影版笔记列表：只取 id/title/tags/updatedAt，摘要与搜索均不依赖 markdown
 *  （提及已迁 links：列表角标/搜索走 mentionLinks.ts 的 useMentionLinkIndex） */
export function useNoteList(): NoteListItem[] {
  const rows = useCollection<NoteListItem>('notes', ['id', 'title', 'tags', 'updatedAt'])
  return useMemo(() => rows.map((row) => ({ ...row, tags: readNoteTags(row.tags) })), [rows])
}

interface NoteOverview {
  noteCount: number
  totalWords: number
  favorites: Pick<Note, 'id' | 'title' | 'updatedAt'>[]
}

export function useNoteOverview(): NoteOverview | undefined {
  return useQuery(async () => {
    const overview: NoteOverview = { noteCount: 0, totalWords: 0, favorites: [] }
    // 逐条统计，首页订阅只接收汇总数字与收藏标题。
    await db.notes.each((note) => {
      if (note.deleted) return
      overview.noteCount++
      overview.totalWords += wordCount(note.markdown ?? '')
      if (isFavoriteNote(note.tags)) {
        overview.favorites.push({
          id: note.id,
          title: note.title?.trim() || UNTITLED_NOTE,
          updatedAt: note.updatedAt,
        })
      }
    })
    overview.favorites.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    return overview
  }, [])
}

/**
 * 笔记 → 文件夹归属索引（Phase 3 读侧收口）：Map<noteId, folderId>，liveQuery 订阅 links。
 * 新建/移动/级联/恢复/同步对 member link 的任何变更都自动重渲染消费组件。
 */
export function useNoteFolderIdOf(): Map<string, string> {
  const rows =
    useQuery<Link[]>(
      () =>
        db.links
          .where('kind')
          .equals('member')
          .filter((l) => !l.deleted && l.fromType === 'notes' && l.toType === 'noteFolders')
          .toArray(),
      [],
    ) ?? EMPTY_MEMBER_ROWS
  return memberIndexOf(rows)
}

const EMPTY_MEMBER_ROWS: Link[] = []

/**
 * 笔记详情（审计 P2-11 直链修复）—— 三态返回：
 * undefined = 查询进行中（首帧/loading，调用方显示加载态，避免闪「不存在」）；
 * null = 查询已完成且记录不存在或已软删；
 * Note = 就绪。
 */
export function useNoteRecord(id: string | undefined): Note | null | undefined {
  return useQuery<Note | null>(
    () => (id ? db.notes.get(id).then((n) => (n && !n.deleted ? { ...n, tags: readNoteTags(n.tags) } : null)) : Promise.resolve(null)),
    [id],
  )
}

/**
 * 反向链接：其他笔记的 markdown 中 @提及（含链接文本）了本笔记标题。
 * 简化实现（Phase 4 约定）：扫描其他笔记 markdown 是否包含本笔记标题。
 */
export function useBacklinks(note: Pick<Note, 'id' | 'title'> | undefined): Note[] {
  const { id, title } = note ?? {}
  const list = useQuery<Note[]>(
    () =>
      id && title
        ? db.notes
            .filter((n) => !n.deleted && n.id !== id && !!n.title && n.markdown.includes(title))
            .toArray()
        : Promise.resolve(EMPTY),
    [id, title],
  )
  return list ?? EMPTY
}

// ===== 笔记文件夹（文件树体系，数据层与 todo 自定义清单同款事务纪律） =====

/** 订阅文件夹（按名称排序，过滤软删） */
export function useNoteFolders(): NoteFolder[] {
  const folders = useQuery<NoteFolder[]>(async () => {
    const all = await db.noteFolders.toArray()
    return all.filter((f) => !f.deleted).sort((a, b) => a.name.localeCompare(b.name, 'zh'))
  }, [])
  return folders ?? []
}

/**
 * 新建文件夹（重名直接复用既有文件夹，避免重复节点）
 *
 * ⚠️ 写入口纪律（2026-10-21 审计 P1 收口）：本模块**禁止** `db.transaction` 直写，
 * 写一律经 `storage.transaction`（StorageAdapter 原语），读仍走 `db.*`。
 */
export async function createNoteFolder(name: string): Promise<NoteFolder> {
  const trimmed = name.trim()
  const existing = await storage.list<NoteFolder>('noteFolders')
  const hit = existing.find((f) => !f.deleted && f.name === trimmed)
  if (hit) return hit
  const now = Date.now()
  const folder: NoteFolder = {
    id: newId('nf'),
    name: trimmed,
    createdAt: now,
    updatedAt: now,
    deleted: 0,
    rev: 1,
  }
  await storage.transaction(['noteFolders', 'syncQueue'], async (tx) => {
    await tx.put('noteFolders', folder)
    await tx.enqueue('noteFolders', folder.id, 'upsert', now)
  })
  // Issue #169 P1-B：本模块 4 个文件夹写函数里原本只有 moveNoteToFolder 触发同步，
  // 建/改/删三个只入队不唤醒引擎 → 变更只能等 30s 心跳（用户建完文件夹立刻关标签页，
  // 本机可见、其他设备要等到下次心跳；属延迟而非丢失，但对「刚建就看得到」是硬缺陷）。
  storage.requestSync()
  return folder
}

/** 重命名文件夹 */
export async function renameNoteFolder(id: string, name: string): Promise<void> {
  const now = Date.now()
  await storage.transaction(['noteFolders', 'syncQueue'], async (tx) => {
    const prev = await tx.get<NoteFolder>('noteFolders', id)
    if (!prev || prev.deleted) return
    await tx.put('noteFolders', { ...prev, name: name.trim(), updatedAt: now, rev: prev.rev + 1 })
    await tx.enqueue('noteFolders', id, 'upsert', now)
  })
  storage.requestSync()
}

/**
 * 删除文件夹（Phase 3 集合层版：成员 = member link，删除即统一墓碑化）
 *
 * 旧路径（解绑 folderId 字段 + mode:'set' 快照）随 v16 整体退役：名下笔记的 member link
 * 由 cascadeSoftDeleteLinks 与文件夹软删同事务墓碑化（含已软删笔记的 link —— 与旧口径
 * 一致），快照 `cascadeLinkIds` 留档；恢复时按「两端存活」逐条复活。笔记行全程不动 ——
 * 不属于任何文件夹的笔记自然落入根层（无 member link = 根层口径）。
 */
export async function deleteNoteFolderCascade(id: string): Promise<void> {
  const now = Date.now()
  await storage.transaction(['noteFolders', 'notes', 'links', 'syncQueue'], async (tx) => {
    const prev = await tx.get<NoteFolder>('noteFolders', id)
    if (!prev || prev.deleted) return
    const cascadeLinkIds = await cascadeSoftDeleteLinks(tx, [{ type: 'noteFolders', id }], now)
    const trashSnapshot: TrashSnapshot = {
      children: [],
      links: [],
      ...(cascadeLinkIds.length ? { cascadeLinkIds } : {}),
    }
    await tx.update('noteFolders', id, {
      deleted: 1,
      updatedAt: now,
      rev: prev.rev + 1,
      deletedAt: now,
      restoredAt: undefined,
      trashSnapshot,
    })
    await tx.enqueue('noteFolders', id, 'delete', now)
  })
  storage.requestSync()
}

/** 移动笔记到文件夹（folderId=undefined 即移回根层）—— v16 起只动 member link */
export async function moveNoteToFolder(
  noteId: string,
  folderId: string | undefined,
): Promise<void> {
  await setNoteFolder(noteId, folderId)
}
