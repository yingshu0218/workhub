import { useEffect, useMemo, useState } from 'react'
import { Icon } from '@/design-system/Icon'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { deleteNoteCascade, setNoteFavorite } from '@/repositories'
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  PageHeader,
  PromptDialog,
  inputCls,
} from '@/design-system/ui'
import { useToast } from '@/design-system/Toast'
import { downloadText } from '@/shared/download'
import dayjs from 'dayjs'
import { NOTE_PROSE_CSS, renderMarkdown, tagStyle } from './shared'
import { FAVORITE_NOTE_TAG, isFavoriteNote, wordCount } from './metadata'
import {
  useNoteList,
  useNoteFolders,
  useNoteFolderIdOf,
  useNoteRecord,
  useCreateNote,
  createNoteFolder,
  renameNoteFolder,
  deleteNoteFolderCascade,
  moveNoteToFolder,
} from './hooks'
import { useMentionLinkIndex, useNoteMentions } from './mentionLinks'
import type { NoteFolder } from '@/db/types'
import { staggerStyle } from '@/shared/stagger'

/** 相对时间（列表行右侧） */
function fmtTime(ts: number): string {
  const d = dayjs(ts)
  if (d.isSame(dayjs(), 'day')) return d.format('HH:mm')
  if (d.isSame(dayjs().subtract(1, 'day'), 'day')) return '昨日'
  return d.format('MM-DD')
}

type Scope = { kind: 'all' } | { kind: 'folder'; folder: NoteFolder } | { kind: 'root' }

/** 笔记列表页（文库体系：文件夹文件树 + 标签云），路由 /notes */
export default function NotesPage() {
  const navigate = useNavigate()
  const [search, setSearch] = useSearchParams()
  const activeTag = search.get('tag')
  const favorites = activeTag === FAVORITE_NOTE_TAG
  // 投影查询（审计 P2-6）：只取 id/title/tags/updatedAt/folderId，markdown 不进列表内存
  const notes = useNoteList()
  // 提及已迁 links：角标/搜索统一走 mention link 索引（liveQuery 自动刷新）
  const mentionIndex = useMentionLinkIndex()
  const folders = useNoteFolders()
  // 归属已迁 links（v16 member）：Map<noteId, folderId> 索引代替行字段
  const folderIdOf = useNoteFolderIdOf()
  const [keyword, setKeyword] = useState('')
  const { createNote, creating } = useCreateNote()
  const [scope, setScope] = useState<Scope>({ kind: 'all' })
  const [newFolderName, setNewFolderName] = useState('')
  const [addingFolder, setAddingFolder] = useState(false)
  // 查看弹窗：当前正在弹窗预览的笔记 id（null=关闭）
  const [viewId, setViewId] = useState<string | null>(null)
  // 删除确认弹窗（应用风格，替代 window.confirm）
  const [confirmFolder, setConfirmFolder] = useState<NoteFolder | null>(null)
  // 重命名文件夹输入弹窗（应用风格，替代 window.prompt）
  const [renameTarget, setRenameTarget] = useState<NoteFolder | null>(null)
  const favoriteCount = notes.filter((note) => isFavoriteNote(note.tags)).length

  function setActiveTag(tag: string | null) {
    setSearch(
      (previous) => {
        const next = new URLSearchParams(previous)
        if (tag) next.set('tag', tag)
        else next.delete('tag')
        return next
      },
      { replace: true },
    )
  }

  /** 标签聚合（含计数），按引用次数降序 */
  const tagCloud = useMemo(() => {
    const counts = new Map<string, number>()
    notes.forEach((n) => n.tags.forEach((t) => counts.set(t, (counts.get(t) ?? 0) + 1)))
    return [...counts.entries()].sort((a, b) => b[1] - a[1])
  }, [notes])

  const folderCounts = useMemo(() => {
    const counts = new Map<string, number>()
    notes.forEach((n) => {
      const fid = folderIdOf.get(n.id)
      if (fid) counts.set(fid, (counts.get(fid) ?? 0) + 1)
    })
    return counts
  }, [notes, folderIdOf])

  const list = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    return notes
      .filter((n) => {
        // 文件树范围过滤：全部 / 指定文件夹 / 未归档根层
        if (scope.kind === 'folder' && folderIdOf.get(n.id) !== scope.folder.id) return false
        if (scope.kind === 'root' && folderIdOf.get(n.id)) return false
        if (favorites ? !isFavoriteNote(n.tags) : activeTag && !n.tags.includes(activeTag)) {
          return false
        }
        if (!kw) return true
        // 搜索范围：标题 + 标签 + 提及实体名（提及名来自 mention link 的 meta.label）
        const mentionLabels = (mentionIndex.get(n.id) ?? [])
          .map((l) => (typeof l.meta?.label === 'string' ? l.meta.label : ''))
          .join(' ')
        return [n.title, n.tags.join(' '), mentionLabels].join(' ').toLowerCase().includes(kw)
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }, [notes, keyword, activeTag, favorites, scope, mentionIndex, folderIdOf])

  async function handleAddFolder() {
    const name = newFolderName.trim()
    if (!name) return
    await createNoteFolder(name)
    setNewFolderName('')
    setAddingFolder(false)
  }

  function handleRenameFolder(f: NoteFolder) {
    setRenameTarget(f)
  }

  /** 确认重命名：名称未变或为空则忽略 */
  async function doRenameFolder(f: NoteFolder, raw: string) {
    const name = raw.trim()
    if (!name || name === f.name) return
    await renameNoteFolder(f.id, name)
    if (scope.kind === 'folder' && scope.folder.id === f.id)
      setScope({ kind: 'folder', folder: { ...f, name } })
  }

  async function handleDeleteFolder(f: NoteFolder) {
    setConfirmFolder(f)
  }

  function scopeLabel(): string {
    if (scope.kind === 'folder') return scope.folder.name
    if (scope.kind === 'root') return '未归档'
    return favorites ? '收藏笔记' : '全部笔记'
  }

  return (
    <div className="mx-auto max-w-[1200px]">
      <PageHeader
        title="笔记"
        actions={
          <Button
            icon="add"
            onClick={() => void createNote(scope.kind === 'folder' ? scope.folder.id : null)}
            disabled={creating}
          >
            新建笔记
          </Button>
        }
      />

      <div className="flex flex-col gap-4 md:flex-row">
        {/* 左栏：文件树体系（文件夹 + 搜索 + 智能彩色标签云） */}
        <Card className="w-full shrink-0 self-start p-4 md:w-64">
          <div className="mb-3 text-[0.8571rem] font-medium uppercase tracking-wide text-on-surface-variant">
            文库体系（{notes.length}）
          </div>
          <input
            className={inputCls}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索笔记、标签、实体…"
          />

          {/* 文件夹文件树 */}
          <div className="mb-2 mt-4 flex items-center justify-between text-[0.8571rem] font-medium uppercase tracking-wide text-on-surface-variant">
            <span>文件夹</span>
            <button
              className="rounded p-0.5 text-outline transition-colors hover:bg-surface-hover-high hover:text-on-surface"
              title="新建文件夹"
              onClick={() => {
                setAddingFolder(true)
                setNewFolderName('')
              }}
            >
              <Icon name="create_new_folder" size={16} />
            </button>
          </div>
          <div className="flex flex-col gap-0.5">
            <TreeNode
              icon="library_books"
              label="全部笔记"
              count={notes.length}
              active={scope.kind === 'all' && !activeTag}
              onClick={() => {
                setScope({ kind: 'all' })
                setActiveTag(null)
              }}
            />
            <TreeNode
              icon="star"
              label="收藏笔记"
              count={favoriteCount}
              active={scope.kind === 'all' && favorites}
              onClick={() => {
                setScope({ kind: 'all' })
                setActiveTag(FAVORITE_NOTE_TAG)
              }}
            />
            {folders.map((f) => (
              <TreeNode
                key={f.id}
                icon="folder"
                label={f.name}
                count={folderCounts.get(f.id) ?? 0}
                active={scope.kind === 'folder' && scope.folder.id === f.id}
                onClick={() => setScope({ kind: 'folder', folder: f })}
                actions={
                  <>
                    <button
                      className="rounded p-0.5 text-outline transition-colors hover:bg-surface-hover-high hover:text-on-surface"
                      title="重命名"
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleRenameFolder(f)
                      }}
                    >
                      <Icon name="edit" size={13} />
                    </button>
                    <button
                      className="rounded p-0.5 text-outline transition-colors hover:bg-error-container hover:text-error"
                      title="删除文件夹"
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleDeleteFolder(f)
                      }}
                    >
                      <Icon name="delete" size={13} />
                    </button>
                  </>
                }
              />
            ))}
            {folders.some((f) => folderCounts.get(f.id)) && (
              <TreeNode
                icon="folder_open"
                label="未归档"
                count={notes.filter((n) => !folderIdOf.get(n.id)).length}
                active={scope.kind === 'root'}
                onClick={() => setScope({ kind: 'root' })}
              />
            )}
          </div>
          {addingFolder && (
            <div className="mt-1.5 flex items-center gap-1">
              <input
                autoFocus
                className="min-w-0 flex-1 rounded-md border border-outline-variant bg-surface-container-lowest px-2 py-1 text-[0.8571rem] outline-none focus:border-primary"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleAddFolder()
                  if (e.key === 'Escape') setAddingFolder(false)
                }}
                onBlur={() => void handleAddFolder()}
                placeholder="文件夹名称，回车确认"
              />
            </div>
          )}

          <div className="mb-2 mt-4 text-[0.8571rem] font-medium uppercase tracking-wide text-on-surface-variant">
            智能彩色标签
          </div>
          {tagCloud.length === 0 ? (
            <div className="text-[0.8571rem] text-outline">暂无标签</div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {tagCloud.map(([tag, count]) => {
                const active = activeTag === tag
                return (
                  <button
                    key={tag}
                    onClick={() => setActiveTag(active ? null : tag)}
                    className="rounded-full px-2.5 py-0.5 text-[0.8571rem] font-medium transition-opacity hover:opacity-80"
                    style={{
                      ...tagStyle(tag),
                      outline: active ? '2px solid currentColor' : 'none',
                      outlineOffset: 1,
                    }}
                    title={`${count} 篇笔记`}
                  >
                    #{tag} · {count}
                  </button>
                )
              })}
            </div>
          )}
        </Card>

        {/* 右侧：笔记列表（updatedAt 降序），点击行打开查看弹窗 */}
        {list.length === 0 ? (
          <Card className="min-w-0 flex-1 p-6">
            <EmptyState
              icon="description"
              title={
                favorites && favoriteCount === 0
                  ? '暂无收藏笔记'
                  : notes.length === 0
                    ? '还没有笔记'
                    : '没有符合条件的笔记'
              }
              description={
                favorites && favoriteCount === 0
                  ? '在全部笔记中点击星标收藏'
                  : notes.length === 0
                    ? '点击右上角「新建笔记」开始记录'
                    : '调整关键字、文件夹或标签筛选条件'
              }
            />
          </Card>
        ) : (
          <Card className="min-w-0 flex-1 divide-y divide-outline-variant/30 px-4 py-1 md:px-5">
            <div className="flex items-center justify-between py-2 text-[0.8571rem] text-outline">
              <span>
                当前范围：
                <span className="font-medium text-on-surface-variant">{scopeLabel()}</span>
              </span>
              <span>{list.length} 篇</span>
            </div>
            {list.map((n, i) => (
              <div
                key={n.id}
                onClick={() => setViewId(n.id)}
                style={staggerStyle(i)}
                className="anim-list-item group flex h-11 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2 -mx-2 transition-colors hover:bg-surface-hover-low"
              >
                <Icon name="description" className="shrink-0 text-[1.2857rem] text-primary" />
                <span className="min-w-0 flex-1 truncate text-[1rem] font-medium group-hover:text-primary">
                  {n.title}
                </span>
                <NoteFavoriteButton id={n.id} title={n.title} favorite={isFavoriteNote(n.tags)} />
                {/* 属性区固定靠行尾：tag / 关联 / 文件夹 / 时间，不随 hover 变化 */}
                <span className="flex shrink-0 items-center gap-1.5 overflow-hidden">
                  {n.tags.slice(0, 3).map((t) => (
                    <span
                      key={t}
                      className="hidden rounded-full px-2 py-0.5 text-[0.7857rem] font-medium leading-none sm:inline-block"
                      style={tagStyle(t)}
                    >
                      #{t}
                    </span>
                  ))}
                  {n.tags.length > 3 && (
                    <span className="hidden text-[0.7857rem] text-outline sm:inline">
                      +{n.tags.length - 3}
                    </span>
                  )}
                  {(mentionIndex.get(n.id) ?? []).length > 0 && (
                    <span
                      className="flex shrink-0 items-center gap-0.5 text-[0.7857rem] text-outline"
                      title={(mentionIndex.get(n.id) ?? [])
                        .map((l) => (typeof l.meta?.label === 'string' ? l.meta.label : ''))
                        .join('、')}
                    >
                      <Icon name="hub" size={13} />
                      {(mentionIndex.get(n.id) ?? []).length}
                    </span>
                  )}
                  {(() => {
                    const f = folders.find((x) => x.id === folderIdOf.get(n.id))
                    if (!f) return null
                    return (
                      <span className="hidden shrink-0 items-center gap-0.5 rounded-full bg-surface-container-low px-2 py-0.5 text-[0.7857rem] text-on-surface-variant md:flex">
                        <Icon name="folder" size={12} />
                        {f.name}
                      </span>
                    )
                  })()}
                  <span className="w-10 shrink-0 text-right text-[0.7857rem] text-outline">
                    {fmtTime(n.updatedAt)}
                  </span>
                </span>
              </div>
            ))}
          </Card>
        )}
      </div>

      {/* 查看弹窗：背景虚化遮罩 + 居中卡片，关闭即返回列表 */}
      <ConfirmDialog
        open={!!confirmFolder}
        title={`删除文件夹「${confirmFolder?.name ?? ''}」`}
        message={
          confirmFolder && (folderCounts.get(confirmFolder.id) ?? 0) > 0
            ? `名下 ${folderCounts.get(confirmFolder.id)} 篇笔记将移回「未归档」。文件夹可在回收站恢复（30 天内），原在其中的笔记会一并回位。`
            : '文件夹可在回收站恢复（30 天内），原在其中的笔记会一并回位。'
        }
        confirmText="删除"
        danger
        onConfirm={() => {
          if (confirmFolder) void deleteNoteFolderCascade(confirmFolder.id)
          if (confirmFolder && scope.kind === 'folder' && scope.folder.id === confirmFolder.id)
            setScope({ kind: 'all' })
          setConfirmFolder(null)
        }}
        onCancel={() => setConfirmFolder(null)}
      />

      {/* 重命名文件夹输入弹窗（应用风格，替代 window.prompt） */}
      <PromptDialog
        open={renameTarget !== null}
        title="重命名文件夹"
        label="文件夹名称"
        defaultValue={renameTarget?.name ?? ''}
        confirmText="保存"
        onCancel={() => setRenameTarget(null)}
        onConfirm={(value) => {
          const target = renameTarget
          setRenameTarget(null)
          if (target) void doRenameFolder(target, value)
        }}
      />

      {viewId && (
        <NoteViewModal
          noteId={viewId}
          onClose={() => setViewId(null)}
          onEdit={(id) => navigate(`/notes/${id}?edit=1`)}
        />
      )}
    </div>
  )
}

function NoteFavoriteButton({
  id,
  title,
  favorite,
}: {
  id: string
  title: string
  favorite: boolean
}) {
  const toast = useToast()
  const [saving, setSaving] = useState(false)

  async function toggle() {
    setSaving(true)
    try {
      await setNoteFavorite(id, !favorite)
    } catch (error) {
      toast.error(`收藏更新失败：${String(error)}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <button
      type="button"
      aria-label={`收藏笔记 ${title}`}
      aria-pressed={favorite}
      title={favorite ? '取消收藏' : '收藏笔记'}
      disabled={saving}
      onClick={(event) => {
        event.stopPropagation()
        void toggle()
      }}
      className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg hover:bg-surface-hover-high focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50 ${favorite ? 'text-primary' : 'text-outline'}`}
    >
      <Icon name="star" size={18} fill={favorite} />
    </button>
  )
}

/**
 * 笔记查看弹窗（非全屏）：遮罩 backdrop-blur 虚化背景，居中卡片渲染 markdown 成品。
 * 卡片底部「编辑」跳转编辑视图，「关闭」/Esc/点遮罩返回列表。
 */
function NoteViewModal({
  noteId,
  onClose,
  onEdit,
}: {
  noteId: string
  onClose: () => void
  onEdit: (id: string) => void
}) {
  const note = useNoteRecord(noteId)
  const folderIdOf = useNoteFolderIdOf()
  const folders = useNoteFolders()
  // 提及已迁 links：弹窗属性行的「关联」计数走 mention link（liveQuery 自动刷新）
  const mentionCount = useNoteMentions(noteId).length
  const mentionTitle = useNoteMentions(noteId)
    .map((l) => (typeof l.meta?.label === 'string' ? l.meta.label : ''))
    .join('、')
  const html = useMemo(() => renderMarkdown(note?.markdown ?? ''), [note?.markdown])
  // 删除确认弹窗（应用风格，替代 window.confirm）
  const [confirmDelete, setConfirmDelete] = useState(false)
  // 移动笔记：文件夹选择弹窗（应用风格，替代 window.prompt 输编号）
  const [moveOpen, setMoveOpen] = useState(false)
  const toast = useToast()

  // Esc 关闭 + 弹窗期间锁定背景滚动
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [onClose])

  if (!note) return null
  const cur = note // 局部常量：函数体内 TS 不保留 if 缩窄，改捕获非空引用
  const folder = folders.find((f) => f.id === folderIdOf.get(cur.id))

  function exportMd() {
    downloadText(
      cur.markdown,
      'text/markdown;charset=utf-8',
      (cur.title.trim() || '未命名笔记').replace(/[\\/:*?"<>|]/g, '_') + '.md',
    )
  }

  function handleDelete() {
    setConfirmDelete(true)
  }

  async function doDelete() {
    await deleteNoteCascade(cur.id)
    setConfirmDelete(false)
    onClose()
  }

  function handleMove() {
    if (folders.length === 0 && !folderIdOf.get(cur.id)) {
      toast.info('暂无文件夹，可先在左栏「新建文件夹」')
      return
    }
    setMoveOpen(true)
  }

  /** 移动笔记到指定文件夹（undefined = 移回未归档） */
  async function doMove(folderId: string | undefined) {
    setMoveOpen(false)
    await moveNoteToFolder(cur.id, folderId)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-8">
      <style>{NOTE_PROSE_CSS}</style>
      {/* 遮罩：背景虚化，点击返回 */}
      <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={onClose} />
      {/* 卡片：非全屏居中，最大 3xl 宽 / 88vh 高，内部滚动 */}
      <div className="relative flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-container-lowest shadow-[0_24px_64px_rgba(0,0,0,0.24)]">
        {/* 卡片头：标题 + 关闭 */}
        <div className="flex shrink-0 items-center gap-2 border-b border-outline-variant/40 px-5 py-3.5">
          <Icon name="description" className="shrink-0 text-[1.4286rem] text-primary" />
          <h2 className="min-w-0 flex-1 truncate text-[1.1429rem] font-bold tracking-tight">
            {note.title.trim() || '未命名笔记'}
          </h2>
          <button
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-on-surface-variant transition-colors hover:bg-surface-hover-high hover:text-on-surface"
            onClick={onClose}
            title="关闭，返回上个页面"
          >
            <Icon name="close" />
          </button>
        </div>
        {/* 属性行：标签 / 文件夹 / 关联 / 更新时间 / 字数（固定高度） */}
        <div className="flex h-9 shrink-0 items-center gap-2 overflow-hidden border-b border-outline-variant/30 px-5 text-[0.8571rem] text-on-surface-variant">
          {note.tags.map((t) => (
            <span
              key={t}
              className="rounded-full px-2 py-0.5 text-[0.7857rem] font-medium leading-none"
              style={tagStyle(t)}
            >
              #{t}
            </span>
          ))}
          {note.tags.length === 0 && <span className="text-outline">暂无标签</span>}
          <span className="ml-auto flex shrink-0 items-center gap-2 text-[0.7857rem] text-outline">
            {folder && (
              <span className="flex items-center gap-0.5">
                <Icon name="folder" size={12} />
                {folder.name}
              </span>
            )}
            {mentionCount > 0 && (
              <span className="flex items-center gap-0.5" title={mentionTitle}>
                <Icon name="hub" size={12} />
                {mentionCount} 个关联
              </span>
            )}
            <span>{dayjs(note.updatedAt).format('YYYY-MM-DD HH:mm')}</span>
            <span>{wordCount(note.markdown).toLocaleString('zh-CN')} 字</span>
          </span>
        </div>
        {/* 正文：markdown 最终预览成品 */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          <div
            className="note-prose mx-auto max-w-[720px]"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </div>
        {/* 卡片底操作条 */}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-outline-variant/40 px-5 py-3">
          <Button
            size="sm"
            variant="ghost"
            icon="drive_file_move"
            onClick={() => void handleMove()}
          >
            移动
          </Button>
          <Button size="sm" variant="ghost" icon="download" onClick={exportMd}>
            导出
          </Button>
          <Button size="sm" variant="ghost" icon="delete" onClick={() => void handleDelete()}>
            删除
          </Button>
          <Button size="sm" icon="edit" onClick={() => onEdit(note.id)}>
            编辑
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={confirmDelete}
        title={`删除笔记「${cur.title}」`}
        message="删除后可在回收站恢复（30 天内）。"
        confirmText="删除"
        danger
        onConfirm={() => void doDelete()}
        onCancel={() => setConfirmDelete(false)}
      />

      {/* 移动笔记：文件夹选择弹窗（应用风格，替代 window.prompt 输编号） */}
      {moveOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/25" onClick={() => setMoveOpen(false)} />
          <div className="relative w-full max-w-sm rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-6 shadow-[0_8px_32px_rgba(0,0,0,0.16)]">
            <h3 className="text-[1.0714rem] font-semibold">移动笔记</h3>
            <div className="mt-2 text-[0.9286rem] text-on-surface-variant">
              将「{cur.title.trim() || '未命名笔记'}」移动到：
            </div>
            <div className="mt-4 max-h-[300px] space-y-1 overflow-y-auto">
              {folders
                .filter((f) => f.id !== folderIdOf.get(cur.id))
                .map((f) => (
                  <button
                    key={f.id}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[0.9286rem] transition-colors hover:bg-surface-hover-high"
                    onClick={() => void doMove(f.id)}
                  >
                    <Icon name="folder" size={18} className="text-primary" />
                    <span className="flex-1 truncate">{f.name}</span>
                  </button>
                ))}
              {folderIdOf.get(cur.id) && (
                <button
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[0.9286rem] transition-colors hover:bg-surface-hover-high"
                  onClick={() => void doMove(undefined)}
                >
                  <Icon name="folder_open" size={18} className="text-outline" />
                  <span className="flex-1 truncate">移回未归档</span>
                </button>
              )}
            </div>
            <div className="mt-5 flex justify-end">
              <Button variant="ghost" onClick={() => setMoveOpen(false)}>
                取消
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** 文件树节点（文件夹行） */
function TreeNode({
  icon,
  label,
  count,
  active,
  onClick,
  actions,
}: {
  icon: string
  label: string
  count: number
  active: boolean
  onClick: () => void
  actions?: React.ReactNode
}) {
  return (
    <div
      onClick={onClick}
      className={`group flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[0.9286rem] transition-colors ${
        active
          ? 'bg-primary-container/15 font-medium text-primary'
          : 'text-on-surface-variant hover:bg-surface-hover-low hover:text-on-surface'
      }`}
    >
      <Icon name={icon} size={16} className={active ? 'text-primary' : 'text-outline'} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {actions && (
        <span
          className="hidden items-center gap-0.5 group-hover:flex"
          onClick={(e) => e.stopPropagation()}
        >
          {actions}
        </span>
      )}
      <span className="shrink-0 text-[0.7857rem] text-outline group-hover:hidden">{count}</span>
      {actions && (
        <span className="hidden shrink-0 text-[0.7857rem] text-outline group-hover:hidden">
          {count}
        </span>
      )}
    </div>
  )
}
