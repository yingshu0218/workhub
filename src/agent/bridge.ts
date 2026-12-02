import { settingsRepo } from '@/repositories/localAdmin'
import { visibleToolNames, dispatchAgentTool } from './executor'
import { AGENT_TOOLS, type AgentOpResult } from './executor'
import { TOOL_DOMAIN } from './schema'
import { needsPreview, previewEnvelope } from './confirmFlow'
import { z } from 'zod'
import { toolJsonSchema } from './jsonSchema'

/**
 * 应用内 Agent 桥（浏览器侧） —— 方案 §9.6 / §10.1（P1 第 4 步）
 *
 * 方向：**浏览器主动连出 relay**（Outbound WS）——浏览器无 `listen` 能力（§9.1），
 * 权威数据始终在页面进程内，agentOps 在此执行，桥只收发「工具调用请求 / 结果」。
 *
 * 与 4 键硬约束对齐：
 * - 只调 `dispatchAgentTool`（agentOps 唯一入口），**不 import 任何 repositories 写函数**；
 * - 复用白名单闸门：关闭的域在 `tools/list` 里直接不出现；
 * - 中风险工具经 preview：本模块负责「预览材料 + 一次性 confirmToken」的浏览器侧编排，
 *   confirmToken 由 relay 签发（relay 侧台账防重放），桥仅透传与校验风险级；
 * - 不得外发数据：仅被动接收指令，无任何主动上行业务数据通道。
 */

/** 桥运行时状态（内存，不进同步库） */
export interface BridgeStatus {
  state: 'disabled' | 'connecting' | 'connected' | 'error'
  url?: string
  error?: string
}

/** 桥客户端可配置项（首版：地址 + token 走 settings `ai` 段扩展位） */
export interface BridgeConfig {
  url: string
  token: string
}

type Listener = (s: BridgeStatus) => void

/** relay 同源挂载路径（与 relay/server.mjs 默认 path、vite 插件、serve.mjs 对齐） */
export const SAME_ORIGIN_RELAY_PATH = '/relay'

/**
 * 解析桥要连的 relay 基址。
 *
 * 整合形态（Issue #33「把 relay 整合进项目」）：relay 由前端同源托管（dev 由 Vite 插件、
 * prod 由 scripts/serve.mjs），页面只需连**当前站点**的 `/relay`：
 *   - 留空 → `ws(s)://<当前 host>/relay`（协议跟随页面：https 页面自动用 wss，规避混合内容）；
 *   - 显式填地址 → 原样使用（兼容「relay 独立进程/独立端口」的既有用法，不破坏老配置）。
 */
export function resolveBridgeBase(url: string | undefined, loc: Location | undefined = typeof location !== 'undefined' ? location : undefined): string {
  const raw = (url ?? '').trim()
  if (raw) return raw
  if (!loc) return `ws://127.0.0.1:8787`
  const proto = loc.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${loc.host}${SAME_ORIGIN_RELAY_PATH}`
}

/** 浏览器侧桥单例：只连接、只转发，不持有工具实现 */
export class AgentBridge {
  private ws: WebSocket | null = null
  private status: BridgeStatus = { state: 'disabled' }
  private listeners = new Set<Listener>()
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private manualClose = false

  getStatus(): BridgeStatus {
    return { ...this.status }
  }

  onStatus(fn: Listener): () => void {
    this.listeners.add(fn)
    fn(this.getStatus())
    return () => this.listeners.delete(fn)
  }

  private setStatus(s: BridgeStatus): void {
    this.status = s
    for (const fn of this.listeners) fn(this.getStatus())
  }

  /** 启用并连接（url 形如 ws://127.0.0.1:8787，留空则用当前站点同源 /relay） */
  connect(cfg: BridgeConfig): void {
    this.disconnect()
    this.manualClose = false
    // 整合形态（Issue #33）：relay 与站点同源，地址留空即自动推导为当前站点的 `/relay`。
    // 这样用户**不需要记端口、不需要填地址**——打开页面、点启用即可。显式填了地址仍按填的走（兼容独立 relay）。
    const base = resolveBridgeBase(cfg.url)
    const url = `${base.replace(/\/$/, '')}/?role=browser&token=${encodeURIComponent(cfg.token)}`
    this.setStatus({ state: 'connecting', url: base })
    let ws: WebSocket
    try {
      ws = new WebSocket(url)
    } catch (e) {
      this.setStatus({ state: 'error', url: base, error: (e as Error).message })
      return
    }
    this.ws = ws
    ws.onopen = () => this.setStatus({ state: 'connected', url: base })
    ws.onmessage = (ev) => void this.onMessage(String(ev.data))
    ws.onerror = () => this.setStatus({ state: 'error', url: base, error: 'WebSocket 连接错误（请确认 relay 已启动、token 与地址正确）' })
    ws.onclose = () => {
      this.ws = null
      if (this.manualClose) return
      this.setStatus({ state: 'connecting', url: base })
      this.scheduleReconnect(cfg)
    }
  }

  private scheduleReconnect(cfg: BridgeConfig): void {
    if (this.reconnectTimer) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (!this.manualClose) this.connect(cfg)
    }, 3000)
  }

  disconnect(): void {
    this.manualClose = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      this.ws.onclose = null
      this.ws.close()
      this.ws = null
    }
    this.setStatus({ state: 'disabled' })
  }

  /** 处理 relay 下发的请求（tools/list / tools/call） */
  private async onMessage(raw: string): Promise<void> {
    let msg: { type?: string; requestId?: string; kind?: string; name?: string; args?: unknown; meta?: { confirmToken?: string } }
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }
    if (msg.type !== 'agentops:call' || !msg.requestId) return
    const requestId = msg.requestId
    try {
      if (msg.kind === 'tools/list') {
        const domains = await this.loadDomains()
        // 白名单关闭的域：工具在清单里直接不出现（§四.3）
        this.respond(requestId, true, { tools: buildToolsList(domains) })
        return
      }
      if (msg.kind === 'tools/call') {
        const name = String(msg.name ?? '')
        const domains = await this.loadDomains()
        // 中/高风险 + 未携带 confirmToken：返回预览材料（闸门判定与信封形状收口 confirmFlow，
        // P3 起服务端执行器走同一模块，两端逐字段一致）
        if (needsPreview(name, msg.meta)) {
          this.respond(requestId, true, previewEnvelope(name, msg.args))
          return
        }
        const result: AgentOpResult = await dispatchAgentTool(name, msg.args, domains)
        this.respond(requestId, result.ok, result.ok ? result.data : undefined, result.error)
        return
      }
      this.respond(requestId, false, undefined, `未知桥请求 kind：${String(msg.kind)}`)
    } catch (e) {
      this.respond(requestId, false, undefined, (e as Error).message)
    }
  }

  private respond(requestId: string, ok: boolean, data?: unknown, error?: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
    this.ws.send(JSON.stringify({ type: 'agentops:result', requestId, ok, data, error }))
  }

  /** 读能力白名单（settings `ai.domains`，本地 singleton，不进同步队列） */
  private async loadDomains(): Promise<Partial<Record<string, boolean>>> {
    const settings = await settingsRepo.get()
    return settings.ai?.domains ?? {}
  }
}

/** 工具描述（首版由域前缀 + 风险级生成；skill 文档提供完整语义，§五） */
let bridgeToolDefinitions: Map<string, {
  name: string; description: string; risk: string; domain: string; inputSchema: ReturnType<typeof toolJsonSchema>
}> | undefined

function describeTool(name: string, risk: string): string {
  if (name === 'listHabits') return '读取有界历史习惯记录；习惯打卡与成就奖杯功能已下线，只供历史核对。'
  return `${name}（域：${name.split('_')[0]}，风险：${risk}）—— 参数见 inputSchema；实体引用须先 resolveEntity，候选不唯一必须反问用户。`
}

/**
 * 构造 MCP `tools/list` 的下发清单 —— **运行期唯一路径**。
 *
 * 为什么抽成导出函数：`skill.parity.test.ts` 要断言「运行期 schema 与
 * `docs/skills/mcp-tools.json` 逐字段一致」。若测试里另写一份映射，就等于又添了一处
 * 会漂移的实现 —— 而这轮修的正是「生成器抄了一份拷贝、运行期改它没跟」那类问题（§五 单源）。
 * 让测试与运行期走**同一个函数**，漂移才无处可藏。
 */
export function buildToolsList(domains?: Partial<Record<string, boolean>>) {
  bridgeToolDefinitions ??= new Map(Object.entries(AGENT_TOOLS).map(([name, entry]) => [name, {
    name,
    description: describeTool(name, entry.risk),
    risk: entry.risk,
    domain: TOOL_DOMAIN[name],
    inputSchema: toolJsonSchema(name, entry.schema),
  }]))
  const definitions = bridgeToolDefinitions
  return visibleToolNames(domains).map(name => definitions.get(name)!)
}

/** 全局单例（App 启动时按 settings.ai.bridgeEnabled 决定是否 connect） */
export const agentBridge = new AgentBridge()

/** 供测试/工具数校验：可见工具名（与白名单同源） */
export { visibleToolNames }

/** zod → JSON Schema 的最小转换（MCP tools inputSchema 需要） */
export { zodToJsonSchema } from './jsonSchema'

/** 供 UI 读取风险级 */
export { TOOL_RISK as toolRisk } from './schema'
export type { z }
