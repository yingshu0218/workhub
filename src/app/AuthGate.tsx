import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Button, Card } from '@/design-system/ui'
import { endpointFetch, endpointBase, setEndpoint, onConnectionChange } from '@/platform/endpoint'
import { activateClientSession, clientSession, suspendClientSession } from '@/storage/clientSession'
import { saveAuthSession, getAuthOwner, getAuthIdentity, clearAuthSession } from '@/shared/authToken'
import { isServerFirstWeb, isTauri } from '@/platform/env'

/** 生产与原生必须在线核实身份、恢复世代和客户端协议，失败时关闭业务界面。 */

// 键名与读取口收口在 shared/authToken（服务端唯一真源的写入适配器也要读同一份 token）
import {
  AUTH_TOKEN_KEY as TOKEN_KEY,
  AUTH_IDENTITY_KEY as IDENTITY_KEY,
  AUTH_USERID_KEY as USERID_KEY,
  getAuthToken as readAuthToken,
} from '@/shared/authToken'
import { toLoginIdentity } from '@/shared/authIdentity'
import { DEFAULT_WORKSPACE_NAME, WORKSPACE_NAME_MAX } from '@/storage/workspace'

/** 供后续步骤（同步身份、relay 自动配对）复用 */
// 登录标识归一化收口到 shared/authIdentity（同步登录也要同一套规则，见该文件注释）
const toIdentity = toLoginIdentity

export function getAuthToken(): string {
  return readAuthToken()
}

export function clearAuth(): void {
  clearAuthSession()
  try {
    localStorage.removeItem(TOKEN_KEY)
    localStorage.removeItem(IDENTITY_KEY)
    localStorage.removeItem(USERID_KEY)
  } catch {
    /* 隐私模式下 localStorage 不可用时静默 */
  }
}

async function refreshToken(token: string): Promise<boolean> {
  try {
    const res = await endpointFetch('/api/collections/users/auth-refresh', {
      method: 'POST',
      headers: { Authorization: token },
    })
    if (res.status >= 500) throw new Error('认证服务暂时不可用，请重试')
    if (!res.ok) return false
    const body = (await res.json()) as { token?: string }
    if(!body.token)throw new Error('认证响应缺少有效凭据')
    // 续期后的 token 写回（PB 每次 refresh 会签发新 token，沿用旧的会在过期后突然失效）
    if (body?.token) saveAuthSession(body.token,getAuthIdentity(),getAuthOwner())
    return true
  } catch {
    throw new Error('认证服务暂时不可用，请重试')
  }
}

type Phase = 'unavailable' | 'checking' | 'open' | 'login' | 'change' | 'setup'
type ChangeCompletion = 'reauth' | 'marker' | 'session'
type ChangeCompletionError = Error & { status?: number; completionStage?: Exclude<ChangeCompletion, 'reauth'> }

function httpError(message: string, status: number): Error & { status: number } {
  return Object.assign(new Error(message), { status })
}

function errorStatus(error: unknown): number | undefined {
  return error instanceof Error && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined
}

function completionStage(error: unknown): Exclude<ChangeCompletion, 'reauth'> | undefined {
  return error instanceof Error && 'completionStage' in error &&
    (error.completionStage === 'marker' || error.completionStage === 'session')
    ? error.completionStage
    : undefined
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 与服务端 `scripts/setupRoutes.mjs#parseSetupInput` 同口径（客户端先拦，省一次往返） */
const IDENTITY_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/

export function AuthGate({ children }: { children: ReactNode }) {
  const [retry, setRetry] = useState(0)
  const [cacheKey,setCacheKey] = useState('')
  const [server, setServer] = useState(endpointBase)
  const [needsServer, setNeedsServer] = useState(() => isTauri() && !endpointBase())
  const [changeCompletion,setChangeCompletion] = useState<ChangeCompletion | null>(null)
  const openSession = useCallback(async () => {
    if(isServerFirstWeb()){
      let res: Response
      try {
        res=await endpointFetch('/api/workhub/client-state',{headers:{Authorization:getAuthToken()}})
      } catch {
        throw new Error('工作台服务暂时不可用，请检查连接后重试')
      }
      if(!res.ok){
        if(res.status===401||res.status===403)
          throw httpError(`登录状态已失效或无权访问工作台（HTTP ${res.status}），请重新登录`,res.status)
        if(res.status>=500)
          throw httpError(`工作台服务暂时不可用（HTTP ${res.status}），请重试`,res.status)
        throw httpError(`读取工作台状态失败（HTTP ${res.status}）`,res.status)
      }
      let state: {owner:string;generation:string;schema:number;syncProtocol:number}
      try {
        state=await res.json() as {owner:string;generation:string;schema:number;syncProtocol:number}
      } catch {
        throw new Error('服务器返回的工作台状态无效，请重试')
      }
      if(state.syncProtocol!==1)throw new Error('UPGRADE_REQUIRED: 服务器尚不支持当前客户端协议')
      saveAuthSession(getAuthToken(),getAuthIdentity(),state.owner)
      const session=activateClientSession(state.owner,state.generation,state.schema);setCacheKey(session.key)
    }
    setPhase('open')
  }, [])
  const finishPasswordChange = useCallback(async (startAt: Exclude<ChangeCompletion, 'reauth'>) => {
    let stage = startAt
    try {
      if(stage==='marker'){
        const token=getAuthToken()
        if(!token)throw httpError('登录状态已失效',401)
        const marker=await endpointFetch('/relay/admin-initialized',{
          method:'POST',
          headers:{Authorization:token},
        })
        if(!marker.ok){
          let detail=''
          try { detail=String((await marker.json() as {error?:unknown}).error || '') } catch { /* no body */ }
          throw httpError(`写入密码初始化标记失败（HTTP ${marker.status}）${detail?`：${detail}`:''}`,marker.status)
        }
        stage='session'
        setChangeCompletion(stage)
      }
      await openSession()
      setChangeCompletion(null)
    } catch (error) {
      setChangeCompletion(stage)
      const failure=error instanceof Error ? error as ChangeCompletionError : new Error(String(error)) as ChangeCompletionError
      failure.completionStage=stage
      throw failure
    }
  }, [openSession])
  const [phase, setPhase] = useState<Phase>('checking')
  const [identity, setIdentity] = useState('')
  const [password, setPassword] = useState('')
  const [newPw, setNewPw] = useState('')
  const [confirmPw, setConfirmPw] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // 初始化引导用独立状态：它与登录表单不是同一件事，共用 state 会让「切到登录页」时残留半截密码
  const [setupIdentity, setSetupIdentity] = useState('')
  const [setupPw, setSetupPw] = useState('')
  const [setupConfirm, setSetupConfirm] = useState('')
  const [setupWorkspace, setSetupWorkspace] = useState(DEFAULT_WORKSPACE_NAME)
  const [setupError, setSetupError] = useState('')
  const [setupBusy, setSetupBusy] = useState(false)

  const clearForms = useCallback(() => {
    // 不把旧站尚未提交的身份、密码或初始化步骤带到新站。旧站缓存和草稿仍按站点隔离。
    setIdentity('')
    setPassword('')
    setNewPw('')
    setConfirmPw('')
    setChangeCompletion(null)
    setSetupIdentity('')
    setSetupPw('')
    setSetupConfirm('')
    setSetupWorkspace(DEFAULT_WORKSPACE_NAME)
    setSetupError('')
    setError('')
  }, [])
  useEffect(() => {
    let stopped = false
    const fault = () => {
      // 暂停会话也会发出连接变更。同步接口持续失败时必须等待手动重试，防止反复挂载私人页面。
      stopped = true
      suspendClientSession()
      clearForms()
      setError('工作台连接中断，请检查服务器后重试')
      setPhase('unavailable')
    }
    const off = onConnectionChange(() => {
      // 地址表单提交会触发下方认证流程，避免在同一次切换中重复请求。
      if (needsServer) return
      queueMicrotask(() => {
        if (stopped) return
        const session = clientSession()
        if (session?.server === endpointBase()) return
        if (session) {
          clearForms()
          suspendClientSession()
          return
        }
        setPhase('checking')
        setRetry(n => n + 1)
      })
    })
    window.addEventListener('workhub:auth-fault', fault)
    return () => {
      stopped = true
      off()
      window.removeEventListener('workhub:auth-fault', fault)
    }
  }, [needsServer, retry, clearForms])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      if(needsServer)return
      setPhase('checking')
      try {
      // 首启引导优先于一切：空库时登录页毫无意义（没有任何账号可登）。
      // 走 env 建号的部署在 entrypoint 阶段就先建好了账号，所以这里只在真正空库时命中。
      try {
        const res = await endpointFetch('/setup/status', { cache: 'no-store' })
        if (!res.ok && isServerFirstWeb()) throw new Error('初始化状态不可用')
        const body = (await res.json()) as { needsSetup?: boolean }
        if (body?.needsSetup) {
          if (!cancelled) setPhase('setup')
          return
        }
      } catch (err) {
        if (isServerFirstWeb()) throw err
        // 旧版 serve.mjs 没有这个端点（404）→ 按普通流程继续
      }
      if (cancelled) return

      let enabled = false
      let initialized = true
      try {
        const res = await endpointFetch('/relay/auth-status', { cache: 'no-store' })
        if (!res.ok) throw new Error('认证服务暂时不可用')
        const body = (await res.json()) as { enabled?: boolean; initialized?: boolean }
        enabled = Boolean(body?.enabled)
        initialized = body?.initialized !== false
      } catch (err) {
        if (isServerFirstWeb()) throw err
        // 拿不到状态时按「未启用」处理：宁可先不挡，也不能把用户关在门外
        enabled = false
      }
      if (cancelled) return
      if (!enabled && !isServerFirstWeb()) {
        await openSession()
        return
      }
      const token = getAuthToken()
      if (token && (await refreshToken(token))) {
        if (cancelled) return
        // 已登录但还没改过初始密码 → 仍然先改密
        if(initialized)await openSession();else setPhase('change')
        return
      }
      if (!cancelled) setPhase('login')
      } catch (err) {
        if (!cancelled) {
          setError(errorMessage(err))
          setPhase('unavailable')
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [retry,needsServer,openSession])

  const submitLogin = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault()
      if (busy) return
      setError('')
      setBusy(true)
      try {
        const res = await endpointFetch('/api/collections/users/auth-with-password', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identity: toIdentity(identity), password }),
        })
        const body = (await res.json().catch(() => ({}))) as {
          token?: string
          record?: { id?: string }
          message?: string
        }
        if (!res.ok || !body.token) {
          throw new Error(body.message || `登录失败（HTTP ${res.status}）`)
        }
        saveAuthSession(body.token,identity.trim(),body.record?.id || '')

        // PATCH 已成功而自动重认证失败时，后续用新密码登录只完成剩余步骤，不再次改密。
        if(changeCompletion==='reauth'){
          setPassword('')
          setChangeCompletion('marker')
          try {
            await finishPasswordChange('marker')
          } catch (completionError) {
            const status=errorStatus(completionError)
            if(status===401||status===403){
              clearAuth()
              setChangeCompletion('reauth')
              setPhase('login')
              setError(`密码已更改，但新会话尚未完成初始化（${errorMessage(completionError)}）。请使用新密码重新登录。`)
            }else{
              const failedStage=completionStage(completionError)||'marker'
              setPhase('change')
              setError(`密码已更改，但${failedStage==='session'?'工作台状态验证':'初始化标记'}尚未完成（${errorMessage(completionError)}）。私人数据仍保持关闭；请点击“重试完成设置”。`)
            }
          }
          return
        }

        // 初始密码还没被替换掉 → 强制先改密（初始值是 compose 默认值，公开可知）
        const statusResponse=await endpointFetch('/relay/auth-status', { cache: 'no-store' })
        if(!statusResponse.ok)throw new Error('认证状态不可用，请重试')
        const st=await statusResponse.json() as {initialized?:boolean}
        if(st?.initialized===false)setPhase('change');else await openSession()
        if (st?.initialized !== false) setPassword('')
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(false)
      }
    },
    [busy, changeCompletion, finishPasswordChange, identity, openSession, password],
  )

  async function submitChange(e: React.FormEvent) {
      e.preventDefault()
      if (busy) return
      setError('')
      if (newPw.length < 8) {
        setError('新密码至少 8 位')
        return
      }
      if (newPw !== confirmPw) {
        setError('两次输入的新密码不一致')
        return
      }
      if (newPw === password) {
        setError('新密码不能与当前密码相同')
        return
      }
      setBusy(true)
      try {
        const token = getAuthToken()
        const userId = getAuthOwner()
        if (!token || !userId) throw new Error('登录态已失效，请重新登录')
        const loginIdentity = getAuthIdentity() || identity.trim()
        const res = await endpointFetch(`/api/collections/users/records/${userId}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', Authorization: token },
          body: JSON.stringify({ oldPassword: password, password: newPw, passwordConfirm: newPw }),
        })
        if (!res.ok) {
          const b = (await res.json().catch(() => ({}))) as { message?: string }
          throw new Error(b.message || `修改密码失败（HTTP ${res.status}）`)
        }
        // PATCH 成功后旧 token 可能立刻失效。此后只用新密码重认证取得的 token。
        setChangeCompletion('reauth')
        setPassword('')
        setNewPw('')
        setConfirmPw('')

        let auth: { token?: string; record?: { id?: string }; message?: string }
        try {
          if (!loginIdentity) throw new Error('当前登录账号不可用')
          const login = await endpointFetch('/api/collections/users/auth-with-password', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ identity: toIdentity(loginIdentity), password: newPw }),
          })
          auth = await login.json().catch(() => ({})) as {
            token?: string
            record?: { id?: string }
            message?: string
          }
          if (!login.ok || !auth.token) {
            throw httpError(auth.message || `新密码登录失败（HTTP ${login.status}）`,login.status)
          }
          // 统一保存页面会话，后续初始化标记和 client-state 都只能使用这个新 token。
          saveAuthSession(auth.token,loginIdentity,auth.record?.id || userId)
          setChangeCompletion('marker')
        } catch (err) {
          clearAuth()
          setIdentity(loginIdentity)
          setChangeCompletion('reauth')
          setPhase('login')
          const status=errorStatus(err)
          const reason=status===401||status===403
            ? '新密码认证被拒绝'
            : status && status>=500
              ? '认证服务暂时不可用'
              : '自动重新登录失败'
          setError(`密码已更改，但${reason}（${errorMessage(err)}）。请在登录页使用新密码手动登录。`)
          return
        }

        setChangeCompletion('marker')
        try {
          await finishPasswordChange('marker')
        } catch (err) {
          const status=errorStatus(err)
          if(status===401||status===403){
            clearAuth()
            setIdentity(loginIdentity)
            setPhase('login')
            setChangeCompletion('reauth')
            setError(`密码已更改，但新会话未能完成初始化（${errorMessage(err)}）。请在登录页使用新密码重新登录。`)
          }else{
            const failedStage=completionStage(err)||'marker'
            setError(`密码已更改，但${failedStage==='session'?'工作台状态验证':'初始化标记'}尚未完成（${errorMessage(err)}）。私人数据仍保持关闭；请点击“重试完成设置”。`)
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(false)
      }
  }

  async function retryPasswordCompletion() {
    if (busy || !changeCompletion) return
    if(changeCompletion==='reauth'){
      setPhase('login')
      setError('密码已更改，请使用新密码重新登录以继续完成设置。')
      return
    }
    setBusy(true)
    setError('')
    try {
      await finishPasswordChange(changeCompletion)
    } catch (err) {
      const status=errorStatus(err)
      if(status===401||status===403){
        const loginIdentity=getAuthIdentity()||identity.trim()
        clearAuth()
        setIdentity(loginIdentity)
        setPassword('')
        setPhase('login')
        setChangeCompletion('reauth')
        setError(`密码已更改，但新会话未能完成初始化（${errorMessage(err)}）。请在登录页使用新密码重新登录。`)
      }else{
        const failedStage=completionStage(err)||changeCompletion
        setError(`密码已更改，但${failedStage==='session'?'工作台状态验证':'初始化标记'}尚未完成（${errorMessage(err)}）。私人数据仍保持关闭；请点击“重试完成设置”。`)
      }
    } finally {
      setBusy(false)
    }
  }

  /**
   * 首启初始化：建号 → 直接用新账号登录 → 进应用。
   *
   * 为什么要「建完立刻登录」而不是回登录页让用户再输一遍：这是首次启动，
   * 用户刚把账号密码定下来，再让他抄一遍纯属折腾；而失败路径（409 = 已被初始化）
   * 会切回登录页并说明原因，不会让人卡在一个永远失败的按钮上。
   */
  const submitSetup = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault()
      if (setupBusy) return
      setSetupError('')
      const user = setupIdentity.trim()
      if (user.length < 3 || user.length > 32) {
        setSetupError('用户名需 3–32 位')
        return
      }
      if (!IDENTITY_PATTERN.test(user)) {
        setSetupError('用户名只能用字母、数字、下划线、点、横线，且不能以点或横线开头')
        return
      }
      if (setupPw.length < 8) {
        setSetupError('密码至少 8 位')
        return
      }
      if (setupPw !== setupConfirm) {
        setSetupError('两次输入的密码不一致')
        return
      }
      const workspaceName = setupWorkspace.trim()
      if (!workspaceName) {
        setSetupError('请填写工作空间名称')
        return
      }
      if (workspaceName.length > WORKSPACE_NAME_MAX) {
        setSetupError(`工作空间名称最多 ${WORKSPACE_NAME_MAX} 位`)
        return
      }
      setSetupBusy(true)
      try {
        const res = await endpointFetch('/setup/user', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          // ⚠️ 这里必须传**原始用户名**：后端 parseSetupInput 会校验「不能含 @」并自行拼
          // `<用户名>@workhub.local` 作为 PB 的 email。传 toIdentity(user) 会被判非法。
          // workspaceName 随建号一起下发：服务端在同一事务里落 workspaces 表的 ws-main 记录。
          body: JSON.stringify({ identity: user, password: setupPw, workspaceName }),
        })
        const body = (await res.json().catch(() => ({}))) as { error?: string; ok?: boolean }
        if (!res.ok) {
          if (res.status === 409) {
            // 别人先初始化了：让位给登录页，别让用户对着一个必然失败的按钮反复点
            setSetupPw('')
            setSetupConfirm('')
            setIdentity(user)
            setError(body.error || '已完成初始化，请直接登录')
            setPhase('login')
            return
          }
          throw new Error(body.error || `创建账号失败（HTTP ${res.status}）`)
        }

        const login = await endpointFetch('/api/collections/users/auth-with-password', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identity: toIdentity(user), password: setupPw }),
        })
        const auth = (await login.json().catch(() => ({}))) as {
          token?: string
          record?: { id?: string }
          message?: string
        }
        if (!login.ok || !auth.token) {
          throw new Error(auth.message || `账号已创建，但自动登录失败（HTTP ${login.status}），请到登录页手动登录`)
        }
        saveAuthSession(auth.token,user,auth.record?.id || '')
        setSetupPw('')
        setSetupConfirm('')
        await openSession()
      } catch (err) {
        setSetupError(err instanceof Error ? err.message : String(err))
      } finally {
        setSetupBusy(false)
      }
    },
    [openSession, setupBusy, setupConfirm, setupIdentity, setupPw, setupWorkspace],
  )

  const box = 'w-full max-w-sm rounded-xl border border-outline-variant bg-surface-container-lowest p-6'
  const label = 'mt-3 block text-[0.8214rem] font-medium text-on-surface-variant'
  const input =
    'mt-1 w-full rounded-lg border border-outline-variant bg-surface px-3 py-2 text-[0.9286rem] text-on-surface'

  function editServer() {
    clearForms()
    setServer(endpointBase())
    setNeedsServer(true)
  }

  if (needsServer) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface px-4">
        <form className={box} noValidate onSubmit={e => {
          e.preventDefault()
          try {
            setEndpoint(server)
            setError('')
            setPhase('checking')
            setNeedsServer(false)
          } catch (err) {
            setError(err instanceof TypeError ? '请填写完整的 HTTPS 站点地址' : errorMessage(err))
          }
        }}>
          <h1 className="text-[1.1429rem] font-semibold text-on-surface">连接个人服务器</h1>
          <label className={label}>
            VPS HTTPS 地址
            <input className={input} type="url" autoCapitalize="none" spellCheck={false}
              value={server} onChange={e => setServer(e.target.value)} autoFocus />
          </label>
          <p className="mt-2 text-sm text-on-surface-variant">切换服务器会重新验证身份，原站点的草稿会保留在本机。</p>
          {error && <p role="alert" className="mt-3 text-sm text-error">{error}</p>}
          <Button type="submit" className="mt-4 w-full justify-center">连接并登录</Button>
        </form>
      </div>
    )
  }

  const serverChoice = isTauri() && phase !== 'open' && phase !== 'checking' ? (
    <div className="mt-4 border-t border-outline-variant pt-3 text-center">
      <p className="break-all text-sm text-on-surface-variant">{endpointBase()}</p>
      <Button type="button" variant="ghost" disabled={busy || setupBusy} onClick={editServer}>
        更换服务器
      </Button>
    </div>
  ) : null

  if (phase === 'unavailable') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface px-4">
        <div className={box}>
          <p role="alert" className="break-words text-on-surface">{error || '认证服务暂时不可用，请重试'}</p>
          <Button className="mt-4 w-full justify-center" onClick={() => { setError(''); setRetry(n => n + 1) }}>重试</Button>
          {serverChoice}
        </div>
      </div>
    )
  }

  if (phase === 'checking') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface text-on-surface-variant">
        <span className="text-[0.9286rem]">正在检查登录状态…</span>
      </div>
    )
  }

  if (phase === 'setup') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface px-4">
        <Card className="w-full max-w-sm p-6">
          <form onSubmit={submitSetup}>
            <h1 className="text-[1.1429rem] font-semibold text-on-surface">初始化工作台</h1>
            <p className="mt-1 text-[0.8214rem] text-on-surface-variant">
              这是第一次启动，请设置你的账号与工作空间
            </p>

            <label className={label}>
              用户名
              <input
                className={input}
                value={setupIdentity}
                onChange={(e) => setSetupIdentity(e.target.value)}
                autoComplete="username"
                autoFocus
                placeholder="3–32 位，字母/数字/下划线/点/横线"
              />
            </label>
            <label className={label}>
              密码（至少 8 位）
              <input
                type="password"
                className={input}
                value={setupPw}
                onChange={(e) => setSetupPw(e.target.value)}
                autoComplete="new-password"
              />
            </label>
            <label className={label}>
              确认密码
              <input
                type="password"
                className={input}
                value={setupConfirm}
                onChange={(e) => setSetupConfirm(e.target.value)}
                autoComplete="new-password"
              />
            </label>
            {/* 工作空间名随建号一起落服务端 workspaces 表（跨设备一致），之后可在设置页随时改 */}
            <label className={label}>
              工作空间名称
              <input
                className={input}
                value={setupWorkspace}
                onChange={(e) => setSetupWorkspace(e.target.value)}
                autoComplete="organization"
                maxLength={WORKSPACE_NAME_MAX}
                placeholder={DEFAULT_WORKSPACE_NAME}
              />
            </label>

            {setupError && (
              <p role="alert" className="mt-3 text-[0.8214rem] text-error">
                {setupError}
              </p>
            )}

            {/* 必须显式 type="submit"：Button 刻意不设默认 type（缺省值虽是 submit，
                但依赖默认值会让「点了没反应」这类故障极难排查）。 */}
            <Button type="submit" className="mt-4 w-full justify-center" disabled={setupBusy || !setupIdentity.trim() || !setupPw || !setupConfirm || !setupWorkspace.trim()}>
              {setupBusy ? '创建中…' : '创建并进入'}
            </Button>
            {serverChoice}
          </form>
        </Card>
      </div>
    )
  }

  if (phase === 'login') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface px-4">
        <form onSubmit={submitLogin} className={box}>
          <h1 className="text-[1.1429rem] font-semibold text-on-surface">寻鸽工作台</h1>
          <p className="mt-1 text-[0.8214rem] text-on-surface-variant">请使用管理员账号登录</p>

          <label className={label}>
            用户名或邮箱
            <input
              className={input}
              value={identity}
              onChange={(e) => setIdentity(e.target.value)}
              autoComplete="username"
              autoFocus
            />
          </label>
          <label className={label}>
            密码
            <input
              type="password"
              className={input}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
            />
          </label>

          {error && <p className="mt-3 text-[0.8214rem] text-error">{error}</p>}

          <Button type="submit" disabled={busy || !identity.trim() || !password} className="mt-4 w-full justify-center">
            {busy ? '登录中…' : '登录'}
          </Button>
          {serverChoice}
        </form>
      </div>
    )
  }

  if (phase === 'change') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface px-4">
        <form onSubmit={submitChange} className={box}>
          <h1 className="text-[1.1429rem] font-semibold text-on-surface">设置你的密码</h1>
          <p className="mt-1 text-[0.8214rem] text-on-surface-variant">
            初始密码是公开的默认值，必须换掉后才能进入工作台。改完即失效。
          </p>

          {changeCompletion ? (
            <>
              {error && <p role="alert" className="mt-3 text-[0.8214rem] text-error">{error}</p>}
              <Button type="button" onClick={retryPasswordCompletion} disabled={busy} className="mt-4 w-full justify-center">
                {busy ? '验证中…' : '重试完成设置'}
              </Button>
            </>
          ) : (
            <>
              <label className={label}>
                当前密码
                <input
                  type="password"
                  className={input}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  autoFocus
                />
              </label>
              <label className={label}>
                新密码（至少 8 位）
                <input
                  type="password"
                  className={input}
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  autoComplete="new-password"
                />
              </label>
              <label className={label}>
                确认新密码
                <input
                  type="password"
                  className={input}
                  value={confirmPw}
                  onChange={(e) => setConfirmPw(e.target.value)}
                  autoComplete="new-password"
                />
              </label>

              {error && <p role="alert" className="mt-3 text-[0.8214rem] text-error">{error}</p>}

              <Button type="submit" disabled={busy || !password || !newPw || !confirmPw} className="mt-4 w-full justify-center">
                {busy ? '提交中…' : '设置并进入'}
              </Button>
            </>
          )}
          {serverChoice}
        </form>
      </div>
    )
  }

  return <div key={cacheKey}>{children}</div>
}
