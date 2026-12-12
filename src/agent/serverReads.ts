import { projectRecord } from '@/commands/personal'
import { TABLE_DOMAIN } from '@/commands/core'
import { isRetiredHabitTool, RETIRED_FEATURE_MESSAGE } from '@/commands/retiredFeatures'
import { AsyncLocalStorage } from 'node:async_hooks'
import { COMMIT_OPERATION, PERSONAL_TOOL_MAP } from './personalTools'
import { agentToolVisibility, legacyReadDomain, type AgentToolPrincipal } from './discovery'
import { stagePlan, requestId as newRequestId } from '@/storage/commandPlan'
import type { StorageAdapter } from '@/storage/types'
import { eventBus, setEventInterceptor, type AppEvent } from '@/shared/eventBus'
import { createPocketBaseAdapter } from '@/storage/pocketbase'
import { setStorageAdapter } from '@/storage'
import { dispatchAgentTool, AGENT_TOOLS, LEGACY_READ_TOOLS, type AgentOpResult } from './executor'
import { TOOL_DOMAIN, resolveEntitySchema } from './schema'
import { toolCatalog } from './skillSource'
import { needsPreview, previewEnvelope } from './confirmFlow'
import { listTransactionsSchema } from './reads'

/**
 * 服务端执行器（agentOps 服务端化，方案 docs/agentOps服务端化方案.md）
 *
 * **独立打包入口**（`scripts/build-server-executor.mjs` → `dist-server/server-executor.mjs`）：
 * - 兼容读工具与个人助手查询都经服务端授权；
 * - 兼容写工具经 executor 同一份 dispatch（repositories 复合函数语义，
 *   数据关联关系与人在界面上操作一致），写入经 PocketBaseAdapter 落 PB 中心，
 *   客户端靠既有 pull 收敛。中/高风险写工具无票时返回 preview 信封（confirmFlow 共享模块，
 *   与浏览器桥逐字段一致）；票据签发/核销仍在 relay。
 *
 * ⚠️ 服务端事件边界（方案 §5.4，P4 处理）：写工具 emit 的领域事件在服务端 bundle 里
 * 无消费者（eventBus 空转）；通知从服务端已提交变更推导，习惯/奖杯退役后不再产生奖励通知。
 *
 * 白名单：initServerExecutor 显式传入（serve.mjs 从 WORKHUB_AI_DOMAINS env 读，
 * **默认全关**，方案 §7.5 拍板）；与浏览器白名单相互独立（两把闸门各管各的执行体）。
 */

/** 同一份静态定义供生成器和服务器使用，每次发现只计算本凭据可见项。 */
export function serverToolsList(
  domains: Record<string, boolean> = {},
  principal?: AgentToolPrincipal,
  fullCatalog = false,
) {
  const visible = principal?.agentKey ? agentToolVisibility(principal, domains) : undefined
  const allowed = toolCatalog().filter(tool =>
    domains[tool.domain] === true && (!visible || visible(tool.name, tool.domain)))
  // 先按权限筛选，轻量的专用凭据保留本域全部入口。为 relay 的确认工具预留一位。
  // 仅收窄发现，已保存的旧调用、撤回与回执依然走原来的逐次鉴权。
  if (!visible || fullCatalog || allowed.length <= 19) return allowed
  const primary: typeof allowed = []
  const extra: typeof allowed = []
  for (const tool of allowed) {
    if (PERSONAL_TOOL_MAP.has(tool.name) || tool.name === 'resolveEntity') primary.push(tool)
    else extra.push(tool)
  }
  // 只启用少数域时用已授权的专用入口补齐。保证仍有中高风险调用的凭据能发现取票入口。
  if (!primary.some(t => t.risk !== 'low')) {
    const index = extra.findIndex(t => t.risk !== 'low')
    if (index >= 0) primary.push(...extra.splice(index, 1))
  }
  return primary.concat(extra.slice(0, Math.max(0, 19 - primary.length)))
}

/** 服务端兼容读保留错误信封；执行与浏览器使用同一份注册。 */
export async function dispatchServerReadTool(name: string, input: unknown): Promise<AgentOpResult> {
  if (!Object.hasOwn(LEGACY_READ_TOOLS, name)) {
    return { ok: false, error: `未知工具：${name}（服务端兼容读入口仅承载读工具）` }
  }
  try {
    return await LEGACY_READ_TOOLS[name as keyof typeof LEGACY_READ_TOOLS].run(input)
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

export interface ServerExecutorOptions {
  /** PocketBase 连接（服务端执行器与 PB 同机走回环地址） */
  pb: {
    baseUrl: string
    /** 可选：集合规则未公开时才需要（公开读/写走匿名） */
    account?: string
    password?: string
  }
  /** 服务端域白名单（名称→开关；未列出的域视为关闭）。缺省全关 */
  domains?: Record<string, boolean>
}

export interface ServerToolCallMeta {
  confirmToken?: string
  requestId?: string
  generation?: string
  replayOnly?: boolean
  agentKey?: string
  clientId?: string
  capabilities?: string[]
  planFingerprint?: string
}

/**
 * 初始化服务端执行器：注入 PocketBaseAdapter（替代浏览器 DexieAdapter）并返回 relay 接线接口。
 * 由 `scripts/serve.mjs` 在 `WORKHUB_SERVER_EXECUTOR=1` 时调用；bundle 外不经任何 storage 路径。
 *
 * 工具路由（P3 起）：
 * - 读工具：领域查询用 PB；兼容读复用 executor 注册表；
 * - 写工具：经 executor.dispatchAgentTool（**同一份业务编排**），白名单域内才放行；
 * - 中/高风险写工具：无票先 preview（confirmFlow 共享闸门），带票（relay 已核销）才真正执行。
 */
export function initServerExecutor(opts: ServerExecutorOptions): {
  listTools: (principal?: AgentToolPrincipal, fullCatalog?: boolean) => ReturnType<typeof serverToolsList>
  callTool: (name: string, input: unknown, meta?: ServerToolCallMeta) => Promise<AgentOpResult>
  handles: (name: string) => boolean
  authenticate: (credential: {kind:'agent';token:string}|{kind:'shared-transition'}) => Promise<Record<string, unknown>>
} {
  const domains = opts.domains ?? {}
  const pbAdapter = createPocketBaseAdapter({ ...opts.pb, writeDomains: domains })
  const agentPb = { baseUrl: opts.pb.baseUrl, writeDomains: domains }
  const agentAdapter = createPocketBaseAdapter(agentPb)
  const context = new AsyncLocalStorage<{ adapter: StorageAdapter; events: { type: keyof AppEvent; payload: unknown; occurredAt: number }[] }>()
  setStorageAdapter({
    commandMode: true,
    get: (...args) => (context.getStore()?.adapter || pbAdapter).get(...args),
    list: (...args) => (context.getStore()?.adapter || pbAdapter).list(...args),
    query: (...args) => (context.getStore()?.adapter || pbAdapter).query!(...args),
    transaction: (...args) => (context.getStore()?.adapter || pbAdapter).transaction(...args),
    requestSync() {},
  })
  setEventInterceptor((type, payload) => {
    const current = context.getStore()
    if (!current) return false
    current.events.push({ type, payload, occurredAt: Date.now() })
    return true
  })
  /** 服务端白名单闸门：域开关（与浏览器 settings.ai.domains 相互独立） */
  function domainAllowed(name: string): boolean {
    const domain = TOOL_DOMAIN[name]
    if (!domain) return false
    return domains[domain] === true
  }

  return {
    listTools: (principal, fullCatalog) => serverToolsList(domains, principal, fullCatalog),
    authenticate: async credential => credential.kind === 'agent'
      ? agentAdapter.personal('agents/verify', credential)
      : pbAdapter.personal('agents/verify', credential),
    handles: (name: string) =>
      isRetiredHabitTool(name) || ((PERSONAL_TOOL_MAP.has(name) || Object.hasOwn(AGENT_TOOLS, name)) && domainAllowed(name)),
    callTool: async (name, input, meta) => {
      if(meta?.clientId && meta.clientId!=='shared-transition' && !meta.agentKey)
        return {ok:false,error:'UNAUTHORIZED: 独立 Agent 请求缺少 PB 权威校验凭据'}
      const personal = PERSONAL_TOOL_MAP.get(name)
      if (personal) {
        try {
          if (!domainAllowed(name)) throw new Error('FORBIDDEN: 服务端 read 域未开放')
          const adapter = meta?.agentKey ? agentAdapter : pbAdapter
          const d = personal.schema.parse(input) as Record<string, unknown>
          if (personal.kind === 'query') {
            return { ok: true, data: await adapter.personal('personal/query', { name, input: d }, undefined, meta?.agentKey) }
          }
          if (personal.kind === 'cancel') {
            return { ok: true, data: await adapter.personal('personal/cancel', d, undefined, meta?.agentKey) }
          }
          if (personal.kind === 'preview') {
            const data = await adapter.personal('personal/preview', { ...d, kind: personal.action }, undefined, meta?.agentKey)
            if (data.preview) {
              const args = { requestId: d.requestId, generation: d.generation, previewId: data.previewId }
              data.confirmHint = {
                tool: 'confirm_preview',
                args: { tool: COMMIT_OPERATION, args, requestId: d.requestId, generation: d.generation, planFingerprint: data.planFingerprint },
                note: '按预览风险说明整组影响。用户确认后取票，携原提交参数和 confirmToken 调用 commit_operation。',
              }
            }
            return { ok: true, data }
          }
          const replayOnly = !meta?.confirmToken || meta.replayOnly === true
          const headers = replayOnly ? undefined : { 'X-Workhub-Plan': meta.planFingerprint || '' }
          return { ok: true, data: await adapter.personal('personal/commit', { ...d, replayOnly }, headers, meta?.agentKey) }
        } catch (e) { return { ok: false, error: (e as Error).message } }
      }
      if (input && typeof input === 'object') {
        const clean = { ...(input as Record<string, unknown>) }
        delete clean.requestId
        delete clean.generation
        delete clean.confirmToken
        input = clean
      }
      // 兼容写入需要一个请求内的适配器编排计划；共享过渡复用已建立的拥有者连接。
      const readLinkTombstones = name === 'crm_addRelation' ||
        // 改派后再选回原客户或清单时，会复用确定性 ID，预览要绑定旧边的实际版本。
        (name === 'todo_updateTodo' && meta?.capabilities?.includes('link:read') === true) ||
        (name === 'link_link' && (input as Record<string, unknown> | undefined)?.kind === 'relation')
      const legacyAdapter = () => meta?.agentKey
        ? createPocketBaseAdapter({ ...agentPb, agentKey: meta.agentKey, agentCapabilities: meta.capabilities, readLinkTombstones })
        : pbAdapter
      if (isRetiredHabitTool(name)) {
        // 已提交回执是历史事实；退役不能让响应丢失的旧客户端误判为尚未执行。
        // 旧预览和新请求一律拒绝，绝不沿用其待提交计划继续写入。
        if (meta?.requestId && meta.generation) {
          try {
            const prior = await legacyAdapter().transport.lookup(meta.requestId, meta.generation, { tool: name, input })
            if (prior.committed && prior.receipt) {
              const receipt = prior.receipt
              const result = receipt.result as AgentOpResult
              return { ...result, data: { ...result.data, requestId: meta.requestId, operationId: receipt.operationId, generation: meta.generation, retrySafe: true } }
            }
          } catch (e) { return { ok: false, error: (e as Error).message } }
        }
        return { ok: false, error: RETIRED_FEATURE_MESSAGE }
      }
      if (!domainAllowed(name)) {
        return {
          ok: false,
          error: `工具 ${name} 不在服务端白名单内（域：${TOOL_DOMAIN[name] ?? '未知'}；服务端白名单由部署配置 WORKHUB_AI_DOMAINS 控制，与浏览器设置相互独立）`,
        }
      }
      const isRead = Object.hasOwn(LEGACY_READ_TOOLS, name)
      const capabilities = Array.isArray(meta?.capabilities)
        ? meta.capabilities
        : meta?.clientId && meta.clientId!=='shared-transition' ? [] : ['*']
      if (isRead && !capabilities.includes('*')) {
        const domain = legacyReadDomain(name, String((input as Record<string, unknown>)?.type))
        if (!domain || !capabilities.includes(domain + ':read')) return { ok: false, error: 'FORBIDDEN: 缺少读取能力' }
      }
      const requestAdapter = legacyAdapter()

      if (isRead) {
        try {
          if (name === 'resolveEntity' && ['customer','project'].includes(String((input as Record<string,unknown>)?.type))) {
            const d=resolveEntitySchema.parse(input),r=await requestAdapter.personal('personal/query',{name:d.type==='customer'?'resolve_contacts':'resolve_topics',input:{query:d.query}})
            const candidates=(r.candidates as Array<Record<string,unknown>>).map(c=>({...c,type:d.type,label:c.company?String(c.company)+' · '+String(c.name):String(c.name),sub:c.match}))
            return {ok:true,data:{...r,candidates}}
          }
          if (name === 'listTransactions') return { ok: true, data: await requestAdapter.queryFinance(listTransactionsSchema.parse(input || {})) }
          const result = await context.run({adapter:requestAdapter,events:[]},()=>dispatchServerReadTool(name, input))
          return result.ok ? { ...result, data: { ...result.data, generation: await requestAdapter.transport.generation(), protocol: 1 } } : result
        } catch (e) { return { ok: false, error: (e as Error).message } }
      }
      try {
        if (!meta?.requestId && !needsPreview(name, meta)) throw new Error('REQUEST_CONTEXT_REQUIRED: 写入必须携带稳定 requestId 和原 generation；缺少原上下文的旧请求不可自动补新标识重录，请先核对既有事实')
        if (meta?.requestId && !meta.generation) throw new Error('GENERATION_REQUIRED: 稳定请求必须携带原数据世代，恢复后禁止自动重录')
        if (meta?.confirmToken && (!meta.requestId || !meta.generation)) throw new Error('PREVIEW_REQUIRED: 确认时必须携带具体预览的 requestId 和 generation')
        const generation = meta?.generation || await requestAdapter.transport.generation()
        const id = meta?.requestId || newRequestId()
        const intent = { tool: name, input }
        // 已提交请求优先读持久回执，票据消费或进程重启都不影响安全重试。
        const prior = await requestAdapter.transport.lookup(id, generation, intent)
        const reply = (receipt: import('@/storage/commandPlan').Receipt): AgentOpResult => { const r = receipt.result as AgentOpResult; return { ...r, data: { ...r.data, requestId: id, operationId: receipt.operationId, generation, retrySafe: !!meta?.requestId } } }
        if (prior.committed && prior.receipt) return reply(prior.receipt)
        if (meta?.replayOnly) return { ok: false, error: '确认票据已失效且没有提交回执，请重新预览确认' }
        const preview = (command: import('@/commands/core').Command): AgentOpResult => ({ok:true,data:{...previewEnvelope(name,input),requestId:id,generation,confirmHint:{...previewEnvelope(name,input).confirmHint,args:{tool:name,args:input,requestId:id,generation}},targets:command.reads,changes:command.writes.map(w=>({...w,value:w.value?projectRecord({can:table=>capabilities.includes('*') || capabilities.includes((TABLE_DOMAIN[table] || table)+':read')},w.table,w.value):null}))}})
        if (prior.pending) {
          if (needsPreview(name, meta)) return preview(prior.pending)
          return reply(await requestAdapter.transport.commit(prior.pending))
        }
        const plan = stagePlan(requestAdapter)
        const events: { type: keyof AppEvent; payload: unknown; occurredAt: number }[] = []
        const adapter: StorageAdapter = {
          get: plan.tx.get, list: plan.tx.list, query: plan.tx.query,
          transaction: async (_tables, fn) => fn(plan.tx), requestSync() {},
        }
        const result = await context.run({ adapter, events }, () => dispatchAgentTool(name, input, domains))
        if (!result.ok) return result as AgentOpResult
        const command = plan.command(generation, id, intent, result)
        command.events = events
        if (needsPreview(name, meta)) return preview(await requestAdapter.transport.preview!(command))
        const receipt = await requestAdapter.transport.commit(command)
        // 真实事务结束后才向本进程观察者投递，通知记录已在同一事务持久化。
        for (const ev of events) eventBus.emit(ev.type, ev.payload as never)
        return reply(receipt)
      } catch (e) {
        return { ok: false, error: (e as Error).message }
      }
    },
  }
}
