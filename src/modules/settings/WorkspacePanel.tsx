import { useEffect, useState } from 'react'
import { Button, Card, inputCls } from '@/design-system/ui'
import { Icon } from '@/design-system/Icon'
import { renameWorkspace } from '@/repositories/workspaces'
import { useWorkspaceName } from '@/modules/workspace/hooks'
import { DEFAULT_WORKSPACE_NAME, WORKSPACE_NAME_MAX } from '@/storage/workspace'

/**
 * 工作空间改名面板（2026-11-18）。
 *
 * ## 为什么放在「账号与服务器」而不是「外观与偏好」
 *
 * 名字写的是服务端 `workspaces` 表的 `ws-main` 记录 —— 它是**账号级、跨设备**的数据，
 * 与「本机显示名」（identity，仍在外观页）不是一回事。此前它被塞在外观页的一个输入框里，
 * 存 localStorage：换台设备就变回默认名，侧栏副标题还压根不读它（写死 'Nexus Workspace'）。
 *
 * ## 为什么不用受控输入实时写
 *
 * 每次按键都提交一次服务端命令既吵又贵；改为「改完点保存」，
 * 保存成功后由 `useWorkspaceName` 的 liveQuery 自动刷新侧栏与灵感页。
 */
export function WorkspacePanel() {
  const current = useWorkspaceName()
  const [draft, setDraft] = useState(current)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)

  // 远端拉回新名字（或另一台设备改了）时，把未改动的草稿对齐过去。
  // 只在草稿与旧值一致时覆盖，避免把用户正在输入的内容冲掉。
  useEffect(() => {
    setDraft((prev) => (prev === current || !prev.trim() ? current : prev))
    setSaved(false)
  }, [current])

  const trimmed = draft.trim()
  const unchanged = trimmed === current
  const invalid = !trimmed || trimmed.length > WORKSPACE_NAME_MAX

  async function save() {
    if (busy || invalid || unchanged) return
    setBusy(true)
    setError('')
    try {
      await renameWorkspace(trimmed)
      setSaved(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="space-y-4 p-6">
      <h2 className="flex items-center gap-2 text-[1.0714rem] font-semibold">
        <Icon name="folder" className="text-primary" />
        工作空间
      </h2>
      <p className="text-sm text-on-surface-variant">
        显示在侧栏与灵感页的副标题。保存在服务器上，登录同一账号的设备看到的是同一个名字。
      </p>
      <label className="block space-y-1.5 text-sm text-on-surface-variant">
        工作空间名称
        <input
          className={inputCls}
          value={draft}
          maxLength={WORKSPACE_NAME_MAX}
          placeholder={DEFAULT_WORKSPACE_NAME}
          onChange={(e) => {
            setDraft(e.target.value)
            setSaved(false)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void save()
            }
          }}
        />
      </label>
      <div className="flex items-center gap-3">
        <Button onClick={() => void save()} disabled={busy || invalid || unchanged}>
          {busy ? '保存中…' : '保存名称'}
        </Button>
        {saved && !unchanged ? (
          <span className="text-[0.8214rem] text-success">已保存，侧栏已更新</span>
        ) : null}
        {unchanged && !saved ? (
          <span className="text-[0.8214rem] text-outline">当前：{current}</span>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-[0.8214rem] text-error">
          {error}
        </p>
      ) : null}
    </Card>
  )
}
