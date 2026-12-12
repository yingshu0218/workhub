/**
 * Relay 核心（可嵌入） —— Issue #33「把 relay 整合进项目」。
 *
 * 为什么要有这一层：此前 relay 是 `relay/index.mjs` 里的**进程入口**（自建 http server + listen），
 * 于是「跑 relay」天然变成一件独立的事——独立命令（`npm run relay`）、独立端口（8787）、
 * 独立部署（Docker/Nginx/systemd）以及派生出来的 CSP 放行、混合内容（https 页面连 ws://）等一堆问题。
 * 用户诉求直白：**这些东西都应该整合进项目里，不要再分头搞。**
 *
 * 本模块把 relay 从「进程」降级为「一段可挂载的处理逻辑」：
 * 只暴露 `handleUpgrade(req, socket)`，由**宿主**决定它跑在哪个 http server 上：
 *   - dev：挂在 Vite dev server 上 → 同源 `/relay`，单条 `npm run dev` 即可，无需额外进程/端口/CSP 改动；
 *   - prod：挂在 `scripts/serve.mjs`（同进程托管 dist + relay）上 → 同源 wss，无需 Nginx/Docker。
 *
 * 边界保持不变（方案 §四.1 / §7.4）：relay 不持有数据、不 import repositories，
 * 只转发「工具调用请求 / 结果」；token 鉴权、白名单、确认票据三道闸门原样保留。
 */
import { randomBytes, randomInt } from 'node:crypto'
import { acceptKey } from './ws-server.mjs'
import { createMcpRouter, generateToken, MCP_PROTOCOL_VERSION, confirmationFingerprint, safeEqual } from './mcp-relay.mjs'

/** 预览记录 TTL：中风险「预览 → 确认 → 执行」的绑定窗口 */
const PREVIEW_TTL_MS = 5 * 60 * 1000

/** 内置取票工具名（票据只能由 relay 签发） */
const CONFIRM_TOOL = 'confirm_preview'
const replacedToolNames = new Map([
  ['listTodos', 'query_tasks'],
  ['get_activity', 'get_record，并设置 table 为 activities'],
  ...['capture', 'amend', 'undo', 'merge', 'delete', 'purge'].map(action => ['commit_' + action, 'commit_operation']),
])
const confirmToolDefinition = {
  name: CONFIRM_TOOL,
  description: '向用户说明具体计划及风险并取得明确确认后，原样传入预览返回的 confirmHint.args，获取五分钟内有效的一次性 confirmToken。',
  risk: 'low',
  domain: 'read',
  readOnlyHint: false,
  inputSchema: {
    type: 'object',
    properties: {
      tool: { type: 'string', description: '预览指定的提交工具' },
      requestId: { type: 'string' },
      generation: { type: 'string' },
      planFingerprint: { type: 'string' },
      args: { type: 'object', description: '与该次预览完全一致的入参' },
    },
    required: ['tool', 'args'],
  },
}

/**
 * 把一次已校验的 upgrade 请求建成 WebSocket 连接（复用 ws-server 的握手/解帧实现）。
 * 这里不直接持有 WsConnection 类，而是通过 ws-server 导出的 createWsServer 之外的最小路径——
 * 为保持「零新增依赖 + 复用同一套帧实现」，我们复用 `acceptKey` 并内联一次 WsConnection 构造。
 */
import { WsConnection } from './ws-server.mjs'

/**
 * 创建可嵌入的 relay 实例。
 *
 * @param {object} opts
 * @param {string} [opts.token]            兼容桥运行期秘密（缺省随机生成；绝不输出明文）
 * @param {boolean} [opts.autoIssueConfirm] dev 便利：预览响应自动附一次性 confirmToken（自动联调用，勿用于生产）
 * @param {string} [opts.path]             relay 挂载路径，默认 `/relay`（同源反代/挂载用）
 * @param {(m:string)=>void} [opts.log]    日志出口
 * @param {(req: import('node:http').IncomingMessage, url: URL) => boolean | Promise<boolean>} [opts.authorizeMint]
 *   站点登录态的鉴权通道（`/pair/new` 签码 + `/device/approve` 授权共用）。
 *   默认只有持 relay token 才能签；传入本回调后，宿主可以用 PocketBase users token
 *   授权后台页面直接签码 / 确认设备授权 —— 这是「首次配对前没有 token」的出口。
 *   ⚠️ 回调必须自己做校验（serve.mjs 用 PB auth-refresh），relay 不 import 业务代码。
 * @param {(req: import('node:http').IncomingMessage, details: {code: string}) => Promise<{token: string, credentialId: string, name?: string}>} [opts.redeemAgentCredential]
 *   宿主注入：短码兑换独立 Agent 凭据；该路径没有共享 token 回退。
 * @param {{ listTools: (principal?:object, fullCatalog?:boolean)=>Array, callTool: (name:string, args:unknown)=>Promise<{ok:boolean,data?:object,error?:string}>, handles: (name:string)=>boolean }} [opts.serverExecutor]
 *   命中 `handles(name)` 的工具由服务端执行器转交 PB。独立凭据只发现和使用服务端工具，
 *   有可确认写入时返回取票工具。共享兼容会合并仍可用的浏览器工具，重名由服务端优先执行。
 * @returns {RelayHandle}
 */
export function createRelay({
  token = generateToken(),
  autoIssueConfirm = false,
  path = '/relay',
  log = (m) => process.stderr.write(`${m}\n`),
  authorizeMint = null,
  serverExecutor = null,
  issueAgentCredential = null,
  redeemAgentCredential = null,
} = {}) {
  /** 当前已连出的浏览器连接（首版单浏览器配对；多标签页取最近一条） */
  let browserConn = null
  const browserCandidates = new Set()
  /** 浏览器回包等待表：requestId -> {resolve, reject, timer, track} */
  const pending = new Map()
  let seq = 0
  /** 当前活着的连接集合（close 时统一断开） */
  const connections = new Set()

  /** 浏览器不在线 → 明确失败（§三：应用在线才能操作，离线无权威数据） */
  function assertBrowser() {
    if (!browserConn) throw new Error('寻鸽工作台未连接 relay（请确保应用已打开且已启用 AI 桥）')
  }

  /**
   * 浏览器桥是否在线。用于把「应用没开」与「工具真的执行失败」两类错误分开上报：
   * 前者是可操作的前置条件缺失（告诉 Agent「去把应用打开并启用 AI 桥」），
   * 后者才是工具自身的执行异常。两者混为一谈会让 Agent 反复重试一个永远不可能成功的调用。
   */
  function isBrowserOnline() {
    return browserConn !== null
  }

  /** 唤醒浏览器：下发工具调用请求并等待回包 */
  function requestFromBrowser(payload) {
    assertBrowser()
    const requestId = `r${++seq}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(requestId)
        reject(new Error('浏览器响应超时（15s）'))
      }, 15_000)
      // track：tools/call 记录 {name,args}，供预览回包落地为 confirm_preview 的校验依据
      const track = payload.kind === 'tools/call' ? { name: payload.name, args: payload.args } : undefined
      if (pending.size >= 256) { clearTimeout(timer); reject(new Error('relay 请求繁忙，请稍后重试')); return }
      pending.set(requestId, { resolve, reject, timer, track, connection: browserConn })
      browserConn.send(JSON.stringify({ type: 'agentops:call', requestId, ...payload }))
    })
  }

  /**
   * preview 材料缓存（中风险「预览 → 确认 → 执行」的绑定环节）。
   *
   * 为什么必须在 relay 侧：preview 的入参只有浏览器侧知道（工具参数由页面进程的 agentOps schema 决定），
   * relay 若不缓存，「用户确认后取票」这一步就无从校验「票据对的是同一组参数」——
   * 会出现「Agent 预览了 A，却拿着票执行了 B」的越权路径（确认闸门被架空）。
   * 缓存以 tool:argsHash 为键、TTL 5 分钟、取票时消费即删（与 confirmToken 同生命周期）。
   */
  const previewStore = new Map()

  function argsHash(tool, args, meta = {}) {
    return confirmationFingerprint(tool, args, meta)
  }

  function boundedSet(map, key, value, max = 1024) {
    if (!map.has(key) && map.size >= max) map.delete(map.keys().next().value)
    map.set(key, value)
  }

  function rememberPreview(key, planFingerprint) {
    boundedSet(previewStore, key, {expiresAt:Date.now() + PREVIEW_TTL_MS,planFingerprint})
    for (const [k, rec] of previewStore) if (Date.now() > rec.expiresAt) previewStore.delete(k)
  }

  function consumePreview(key) {
    const exp = previewStore.get(key)
    if (exp === undefined) return false
    previewStore.delete(key)
    return Date.now() <= exp.expiresAt ? exp : false
  }

  /**
   * 确认票据签发入口（MCP 工具 `confirm_preview`）。
   *
   * 非 --dev 下的**唯一取票路径**：Agent 完成「预览 → 向用户转述 → 用户确认」后调用本工具，
   * relay 校验「该 (tool,args) 组合确实被 preview 过」才签发一次性 confirmToken。
   */
  function confirmPreview(args, meta = {}) {
    const tool = String(args?.tool ?? '')
    const toolArgs = args?.args ?? {}
    if (!tool) return { ok: false, error: 'confirm_preview 缺少 tool' }
    const context = {...args,clientId:meta.clientId}
    const key = argsHash(tool, toolArgs, context)
    const preview=consumePreview(key)
    if (!preview || (preview.planFingerprint && args?.planFingerprint!==preview.planFingerprint)) {
      return {
        ok: false,
        error: `未找到工具 ${tool} 的预览记录（须先以相同参数调用一次本工具取得预览，票据绑定该组参数且 5 分钟内有效）`,
      }
    }
    const issued = router.issueConfirm({ tool, args: toolArgs, requestId: args?.requestId, generation: args?.generation, clientId:meta.clientId,planFingerprint:preview.planFingerprint, source: 'confirm_preview' })
    return { ok: true, data: { ...issued, tool, note: '请以同一参数重试该工具，并携带 confirmToken。' } }
  }

  async function authenticateExternal(provided) {
    if(typeof provided!=='string' || !provided.trim())throw new Error('missing credential')
    const shared=Boolean(token) && safeEqual(provided,token)
    if(!serverExecutor?.authenticate){if(!shared)throw new Error('invalid credential');return undefined}
    // 只有实际匹配共享秘密才能构造过渡身份；空输入永远不是内部哨兵。
    const principal=await serverExecutor.authenticate(shared?{kind:'shared-transition'}:{kind:'agent',token:provided})
    if(!principal || typeof principal.clientId!=='string' || !principal.clientId)throw new Error('invalid principal')
    return {...principal,...(!shared?{agentKey:provided}:{})}
  }
  const router = createMcpRouter({
    token,
    authorizeToken: serverExecutor?.authenticate ? authenticateExternal : undefined,
    autoIssueConfirm,
    // 工具清单失败必须转成**返回的 JSON-RPC 错误**（mcp-relay 的 tools/list 分支捕获），
    // 不得让异常穿出 handle() —— 否则未处理的 Promise rejection 会打崩宿主进程。
    // 反例：直接返回空数组会让 Agent 误判「这个应用没有任何工具可用」，
    // 从而放弃重试、也拿不到可操作提示。
    // 浏览器离线语义（P2 起）：有服务端工具 → 清单照常返回（读工具 7×24 可用）；
    // 无服务端工具且浏览器离线 → listTools 内显式抛错转 -32001（与既有口径一致）。
    isBrowserOnline,
    listTools: async (principal, fullCatalog) => {
      const serverTools = serverExecutor?.listTools(principal, fullCatalog) ?? []
      if (principal?.agentKey) {
        // 空清单也是已核验凭据的有效结果；独立 Agent 不访问兼容浏览器连接。
        return serverTools.some(tool => tool.risk === 'medium' || tool.risk === 'high')
          ? [...serverTools, confirmToolDefinition]
          : serverTools
      }
      let browserTools = []
      if (isBrowserOnline()) {
        try {
          const serverNames = new Set(serverTools.map((t) => t.name))
          const response = await requestFromBrowser({ kind: 'tools/list' })
          // 旧页面仍在线时，避免它继续发布本版已移除的入口。
          browserTools = (response.data?.tools ?? []).filter(t =>
            !serverNames.has(t.name) && !replacedToolNames.has(t.name) && !t.name.startsWith('habit_'))
        } catch {
          // 浏览器在线但清单拉取失败（超时等）：降级为只返回服务端工具，不让整次清单失败
          browserTools = []
        }
      }
      // confirm_preview 由 relay 自己实现（票据只能由 relay 签发），与工具清单合并下发。
      // 浏览器离线时：只读服务端工具依然可用（P2），不再因浏览器缺席整体失败。
      if (!isBrowserOnline() && serverTools.length === 0) {
        throw new Error('寻鸽工作台未连接 relay（请确保应用已打开且已启用 AI 桥）')
      }
      return [...serverTools, ...browserTools, confirmToolDefinition]
    },
    callTool: (name, toolArgs, meta) => {
      const replacement = replacedToolNames.get(name)
      if (replacement) return Promise.resolve({ ok: false, error: 'TOOL_RETIRED: 请刷新工具清单并使用 ' + replacement })
      if (name === CONFIRM_TOOL) {
        try {
          return Promise.resolve(confirmPreview(toolArgs,meta))
        } catch (e) {
          return Promise.resolve({ ok: false, error: e?.message ?? String(e) })
        }
      }
      // P2/P3：服务端工具在 relay 进程内直接执行，不经浏览器；
      // 中/高风险写工具的无票回包（data.preview === true）同样记入 preview 台账——
      // 否则 Agent 转述用户确认后调 confirm_preview 会「找不到预览记录」（取票闸门死循环）
      if (serverExecutor?.handles(name)) {
        return serverExecutor
          .callTool(name, toolArgs, meta)
          .then((r) => {
            if (r.ok && r.data?.preview === true) {
              const hint = r.data.confirmHint?.args
              const key = hint?.tool && hint.args
                ? argsHash(hint.tool, hint.args, { ...hint, clientId: meta?.clientId })
                : argsHash(name, toolArgs, { ...r.data, clientId: meta?.clientId })
              rememberPreview(key, r.data.planFingerprint)
            }
            return r
          })
          .catch((e) => ({ ok: false, error: e?.message ?? String(e) }))
      }
      if (name.startsWith('habit_')) return Promise.resolve({ ok: false, error: 'FEATURE_RETIRED: 习惯写工具已退役，历史记录可通过 listHabits 查询' })
      if (meta?.replayOnly) return Promise.resolve({ ok: false, error: '票据已失效，请核对原操作或重新确认' })
      if (meta?.agentKey) return Promise.resolve({ok:false,error:'FORBIDDEN: 独立 Agent 凭据只允许受保护的服务端执行路径，不能回退旧浏览器桥'})
      return requestFromBrowser({
        kind: 'tools/call',
        name,
        args: toolArgs,
        meta: { confirmToken: meta?.confirmToken, requestId: meta?.requestId, generation: meta?.generation },
      })
    },
    log,
  })

  /** 处理浏览器回包 */
  function onBrowserMessage(raw, connection) {
    let msg
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }
    if (msg?.type === 'agentops:result' && msg.requestId) {
      if (process.env.WORKHUB_RELAY_DEBUG) log(`[relay] 浏览器回包：${raw.slice(0, 200)}`)
      const p = pending.get(msg.requestId)
      if (!p || p.connection !== connection) return
      pending.delete(msg.requestId)
      clearTimeout(p.timer)
      if (process.env.WORKHUB_RELAY_DEBUG) log(`[relay] 匹配到 pending，准备回给 MCP 客户端：${msg.requestId}`)
      // 浏览器回了预览材料 → 记下「(tool,args) 已预览」，供 confirm_preview 校验并绑定票据
      if (msg.ok && msg.data?.preview === true && p.track) {
        rememberPreview(argsHash(p.track.name, p.track.args))
      }
      if (msg.ok) p.resolve({ ok: true, data: msg.data ?? {} })
      else p.resolve({ ok: false, error: msg.error ?? '浏览器执行失败' })
    }
  }

  /**
   * 协议升级：把 http server 的 upgrade 事件交进来即可。
   *
   * `head` 参数必须接住并拼进连接缓冲：Node 在 upgrade 事件触发后，客户端紧随握手
   * 发出的首帧可能与 upgrade 事件**同批到达**，这些字节会经由 head 传出 —— 若丢弃，
   * 客户端在握手后 0ms 立即发的第一帧（真实 Agent 的 initialize 常见此形态）会被静默吞掉，
   * 表现为「initialize 永远无响应」。vite 插件 / serve.mjs 宿主已传 head，独立进程入口补齐。
   */
  function handleUpgrade(req, socket, head) {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    // 只接管本 relay 的挂载路径，其余路径放行给宿主（避免抢占宿主的其它 WS）
    if (url.pathname !== path && url.pathname !== `${path}/`) {
      // 宿主可能有别的 upgrade 处理者；无处理者时给出明确响应而不是挂死
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n')
      socket.destroy()
      return
    }
    if (connections.size >= 64) { socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n'); return }
    const key = req.headers['sec-websocket-key']
    const upgrade = String(req.headers.upgrade || '').toLowerCase()
    if (upgrade !== 'websocket' || !key) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n')
      socket.destroy()
      return
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
    )
    socket.setNoDelay(true)
    const conn = new WsConnection(socket, head)
    const authTimer = setTimeout(() => conn.close(), 5000)
    authTimer.unref?.()
    conn.on('close', () => clearTimeout(authTimer))
    connections.add(conn)
    conn.on('close', () => connections.delete(conn))

    const role = url.searchParams.get('role')
    const provided = url.searchParams.get('token')

    // 端点二选一（§10.1 双入口同进程）：
    // - `?role=browser` 是页面侧桥（连出）；
    // - 不带 role 的是 MCP Agent 端点（标准 tools/list + tools/call）。
    // **必须显式分支**：两者共用同一 upgrade 通道，若 Agent 连接落进 browser 分支，
    // 会把 browserConn 覆盖成 Agent 连接 —— 此后 relay 向「浏览器」下发的请求会打回 Agent 自己，
    // 而 Agent 只认 JSON-RPC 响应、不认 relay 内部协议，表现为「调用永久无响应」。
    if (role === 'browser') {
      // 与 Agent 端点（mcp-relay 的 initialize）统一用时间安全比较 safeEqual：
      // 同一进程两套 token 口径是审计 P3-2 指出的不一致，时序侧信道防线不该因入口不同而打折。
      if (!router.token || !safeEqual(provided ?? '', token)) {
        log('[relay] 浏览器 WS 连接 token 无效，已拒绝')
        conn.close()
        return
      }
      clearTimeout(authTimer)
      browserCandidates.add(conn)
      if (!browserConn) browserConn = conn
      log('[relay] 浏览器已连出，桥就绪')
      conn.on('message', raw => onBrowserMessage(raw, conn))
      conn.on('close', () => {
        browserCandidates.delete(conn)
        for (const [id, p] of pending) {
          if (p.connection !== conn) continue
          pending.delete(id); clearTimeout(p.timer)
          p.reject(new Error('执行连接断开；结果未知，请按原 requestId 核对，禁止自动换页重放'))
        }
        if (browserConn === conn) {
          browserConn = browserCandidates.values().next().value || null
          log('[relay] 浏览器已断开，桥离线')
        }
      })
      return
    }

    if (role === null) {
      // MCP Agent 端点：走标准 MCP 路由；鉴权在 initialize（accessToken）
      const ctx = { authed: false, fullCatalog: url.searchParams.get('catalog') === 'full' }
      let inFlight = 0
      conn.on('message', async (raw) => {
        if (inFlight >= 16) { conn.close(); return }
        inFlight++
        try {
        let msg
        try {
          msg = JSON.parse(raw)
        } catch {
          conn.send(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }))
          return
        }
        const out = await router.handle(msg, ctx)
        if (ctx.authed) clearTimeout(authTimer)
        if (out) conn.send(JSON.stringify(out))
        } catch { conn.close() } finally { inFlight-- }
      })
      log('[relay] MCP Agent 已连入（标准 MCP 端点），等待 initialize')
      return
    }

    log(`[relay] 拒绝未知 role 的 WS 连接（role=${role}）`)
    conn.close()
  }

  /** stdio MCP 入口：逐行 JSON-RPC（MCP over stdio，§10.1） */
  function attachStdio(input = process.stdin, output = process.stdout) {
    let buf = ''
    const ctx = { authed: false }
    log('[relay] stdio MCP 入口已开启')
    input.setEncoding('utf8')
    input.on('data', async (chunk) => {
      buf += chunk
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(idx, idx + 1) === '\n' ? buf.slice(0, idx).trim() : ''
        buf = buf.slice(idx + 1)
        if (!line) continue
        let msg
        try {
          msg = JSON.parse(line)
        } catch {
          output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n')
          continue
        }
        const out = await router.handle(msg, ctx)
        if (out) output.write(JSON.stringify(out) + '\n')
      }
    })
  }

  /* ------------------------- HTTP 传输：远程 Agent 直连 ------------------------- */

  /**
   * 为什么要有这一段：MCP 客户端只实现 **stdio** 与 **Streamable HTTP** 两种标准传输，
   * 没有一家支持裸 WebSocket。此前远程 Agent 只能在自己机器上跑 `relay/mcp-stdio-shim.mjs`
   * 做 WS→stdio 转换 —— 于是「想连服务器上的工作台」变成「先在本机装一份仓库」，
   * 这正是接入一直绕不开本地路径的根因。
   *
   * 把标准 MCP over HTTP 直接挂在 relay 上之后：远程 Agent 只需要
   * `url = https://<站点>/relay/mcp` + `Authorization: Bearer <token>`，零本地依赖。
   * 鉴权、白名单、确认票据三道闸门**全部沿用 router**（这里只换传输，不换语义）。
   */
  const PAIR_TTL_MS = 5 * 60 * 1000
  /** 去掉 0/O/1/I/B 等易混字符：配对码是**人手抄/嘴念**的，歧义字符等于可用性事故 */
  const PAIR_ALPHABET = 'ACDEFGHJKLMNPQRSTUVWXYZ23456789'
  const MAX_BODY = 1 << 20
  const MAX_PAIR_BODY = 2048
  /** 一次性配对码：code → 过期时间。刻意不落库 —— 重启即全体失效，符合「短期凭证」语义 */
  const pairCodes = new Map()
  /** 兑换限速：ip → { count, resetAt }，防枚举爆破（6 位码 + 5 分钟 + 每分钟 10 次） */
  const pairAttempts = new Map()

  /**
   * 设备授权（RFC 8628 风格的「一条命令 + 浏览器点授权」）。
   *
   * 为什么不用完整 OAuth：MCP 客户端对 OAuth 的支持参差不齐，而设备码流程只需要两件事 ——
   * CLI 能发 HTTP、用户能打开网页。CLI 拿 device_code 轮询，网页用**站点登录态**批准，
   * 因此不依赖客户端实现任何 OAuth 发现/回调。
   *
   * 安全性质与配对码一致：短期（10 分钟）、一次性、device_code 高熵、批准必须登录站点。
   */
  const DEVICE_TTL_MS = 10 * 60 * 1000
  const DEVICE_INTERVAL_S = 5
  /** device_code → { userCode, expiresAt, interval, status: 'pending'|'approved'|'denied' } */
  const devices = new Map()
  /** 归一化 user_code → device_code（批准时反查；网页上人手输入的码可能没带连字符） */
  const userCodeIndex = new Map()
  /** 轮询限速：ip → { count, resetAt }（CLI 每 5 秒一次，给足余量但不允许无限刷） */
  const devicePolls = new Map()

  const sendJson = (res, status, body) => {
    const text = JSON.stringify(body)
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(text)
  }

  function readBody(req, maxBytes = MAX_BODY) {
    return new Promise((resolve, reject) => {
      let size = 0
      const chunks = []
      req.on('data', (c) => {
        size += c.length
        if (size > maxBytes) {
          reject(new Error('请求体过大'))
          req.destroy()
          return
        }
        chunks.push(c)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', reject)
    })
  }

  /** 取请求携带的 token：`Authorization: Bearer`（标准）或 `?token=`（部分客户端只能配 url） */
  function authToken(req, url) {
    if(req.headers.authorization!==undefined){const m=/^Bearer\s+(.+)$/i.exec(String(req.headers.authorization));return m?m[1].trim():''}
    return String(url?.searchParams.get('token') ?? '')
  }

  const authOk = (req, url) => Boolean(token) && safeEqual(authToken(req, url), token)

  /**
   * 签发一次性配对码。
   *
   * `ttlMs: 0` = **不过期**，只在「首次启动的引导码」这一处使用：启动日志里打印的 5 分钟码
   * 对运维不现实（部署完过一会儿再去看日志，码早废了，而页面此时还没有 token、签不出新码，
   * 会形成死锁）。引导码一经兑换即删除，之后永不再出现。
   * 暴露面与「把长期 token 打进日志」相当（都需要服务器登录/日志权限），但码是一次性的。
   *
   * @param {number} [ttlMs] 有效期（毫秒）；传 0 = 不过期（仅引导码用）
   */
  function mintPairCode(ttlMs = PAIR_TTL_MS) {
    const now = Date.now()
    for (const [k, v] of pairCodes) if (now > v.expiresAt) pairCodes.delete(k)
    let code = ''
    do {
      code = Array.from({ length: 6 }, () => PAIR_ALPHABET[randomInt(PAIR_ALPHABET.length)]).join('')
    } while (pairCodes.has(code))
    const expiresAt = ttlMs > 0 ? now + ttlMs : Number.POSITIVE_INFINITY
    boundedSet(pairCodes, code, { expiresAt })
    return { code, expiresAt }
  }

  /** 限速：每分钟每 IP 10 次；超限返回 false（响应 429） */
  function allowPairAttempt(ip) {
    const now = Date.now()
    const rec = pairAttempts.get(ip)
    if (!rec || now > rec.resetAt) {
      boundedSet(pairAttempts, ip, { count: 1, resetAt: now + 60_000 }, 4096)
      return true
    }
    rec.count += 1
    return rec.count <= 10
  }

  /** 设备码轮询限速：每 IP 每分钟 120 次（CLI 12 次/分；留足重试与多实例余量） */
  function allowDevicePoll(ip) {
    const now = Date.now()
    const rec = devicePolls.get(ip)
    if (!rec || now > rec.resetAt) {
      boundedSet(devicePolls, ip, { count: 1, resetAt: now + 60_000 }, 4096)
      return true
    }
    rec.count += 1
    return rec.count <= 120
  }

  const normalizeUserCode = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

  /** 清掉过期设备码（用户码索引同步删，避免只删一半） */
  function sweepDevices() {
    const now = Date.now()
    for (const [deviceCode, rec] of devices) {
      if (now > rec.expiresAt) {
        devices.delete(deviceCode)
        userCodeIndex.delete(rec.userCode)
      }
    }
  }

  /** 签发一枚设备码：8 位用户码（XXXX-XXXX）+ 32 字节 device_code（只回给 CLI） */
  function mintDevice() {
    sweepDevices()
    if (devices.size >= 1024) {
      const oldest = devices.keys().next().value
      userCodeIndex.delete(devices.get(oldest).userCode); devices.delete(oldest)
    }
    const raw = Array.from({ length: 8 }, () => PAIR_ALPHABET[randomInt(PAIR_ALPHABET.length)]).join('')
    const userCode = `${raw.slice(0, 4)}-${raw.slice(4)}`
    const deviceCode = randomBytes(24).toString('base64url')
    devices.set(deviceCode, {
      userCode: normalizeUserCode(userCode),
      expiresAt: Date.now() + DEVICE_TTL_MS,
      interval: DEVICE_INTERVAL_S,
      status: 'pending',
    })
    userCodeIndex.set(normalizeUserCode(userCode), deviceCode)
    return { deviceCode, userCode }
  }

  /**
   * 外部可访问的站点 origin。
   * 与 `mcpUrlOf` 共用同一套 forwarded 头口径 —— 反代后 Host 被改写成 127.0.0.1 时，
   * 授权页地址必须仍是用户浏览器能打开的域名，否则「弹出来的页面打不开」比不弹更糟。
   */
  function originOf(req, url) {
    const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() || (req.socket.encrypted ? 'https' : 'http')
    const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? url.host)
    return `${proto}://${host}`
  }

  const mcpUrlOf = (req, url) => `${originOf(req, url)}${path}/mcp`

  /** `POST <path>/pair/new`：持 relay token 或宿主认可的站点登录态才能签发一次性码 */
  async function handlePairNew(req, res, url) {
    if (req.method !== 'POST') return sendJson(res, 405, { error: '只接受 POST' })
    // 与兑换共用限速实现，但**分开计数**：签码会出站打 PB 校验登录态，
    // 不能让任何人拿乱码 token 刷这个端点；同时不能挤占正常兑换的配额。
    const ip = req.socket.remoteAddress ?? 'unknown'
    if (!allowPairAttempt(`mint:${ip}`)) return sendJson(res, 429, { error: '尝试过于频繁，请稍后再试' })
    const byRelayToken = authOk(req, url)
    let bySiteLogin = false
    if (!byRelayToken && authorizeMint) {
      // 后台页面在首次配对前没有 relay token，只能拿 PocketBase 登录态来签码。
      // 校验失败一律当作未授权（不要区分「没登录」与「校验服务挂了」，避免信息泄露）。
      try {
        bySiteLogin = Boolean(await authorizeMint(req, url))
      } catch {
        bySiteLogin = false
      }
    }
    if (!byRelayToken && !bySiteLogin) {
      return sendJson(res, 401, { error: '签发配对码需要接入 token 或站点登录态' })
    }
    const { code, expiresAt } = mintPairCode()
    log(
      `[relay] 已签发一次性配对码（5 分钟、仅可兑换一次；签发方式：${
        bySiteLogin ? '站点登录态' : '接入 token'
      }）`,
    )
    return sendJson(res, 200, { code, expiresAt, ttlSeconds: Math.round(PAIR_TTL_MS / 1000), url: mcpUrlOf(req, url) })
  }

  /** `POST <path>/pair`：`{ code }` → `{ token }`。码兑换即作废，长期 token 只回给持有码的那一方 */
  async function handlePairRedeem(req, res, url) {
    if (req.method !== 'POST') return sendJson(res, 405, { error: '只接受 POST' })
    const ip = req.socket.remoteAddress ?? 'unknown'
    if (!allowPairAttempt(ip)) return sendJson(res, 429, { error: '尝试过于频繁，请稍后再试' })
    let code = ''
    try {
      code = String(JSON.parse((await readBody(req)) || '{}')?.code ?? '').trim().toUpperCase()
    } catch {
      return sendJson(res, 400, { error: '请求体不是合法 JSON' })
    }
    const rec = pairCodes.get(code)
    // 无效/过期/已兑换一律同一句：不给枚举者任何「这个码曾经存在过」的区分信息
    if (!rec || Date.now() > rec.expiresAt) {
      pairCodes.delete(code)
      return sendJson(res, 401, { error: '配对码无效或已过期（5 分钟有效、仅可兑换一次）' })
    }
    pairCodes.delete(code)
    log('[relay] 配对码已兑换，长期 token 已下发（码已作废）')
    return sendJson(res, 200, { token, url: mcpUrlOf(req, url), protocolVersion: MCP_PROTOCOL_VERSION })
  }

  /** `POST <path>/agent/pair/redeem`：兑换 PB 持久化的独立凭据短码，不使用共享 token。 */
  async function handleAgentPairRedeem(req, res, url) {
    if (req.method !== 'POST') return sendJson(res, 405, { error: '只接受 POST' })
    res.setHeader('Cache-Control', 'no-store')
    const ip = req.socket.remoteAddress ?? 'unknown'
    if (!allowPairAttempt(`agent-redeem:${ip}`)) return sendJson(res, 429, { error: '配对尝试过于频繁，请稍后再试' })
    // 不能只因为宿主注入了 PB 兑换回调就消费短码：没有独立凭据验证执行器时，
    // 兑换得到的 token 无法通过本 Relay 的认证；先失败可避免留下已签发但不能使用的凭据。
    if (!redeemAgentCredential || !serverExecutor?.authenticate) {
      return sendJson(res, 503, { error: '当前部署未启用独立凭据执行器，暂不支持安全配对' })
    }
    let code = ''
    try {
      const body = JSON.parse((await readBody(req, MAX_PAIR_BODY)) || '{}')
      code = typeof body?.code === 'string' ? body.code.toUpperCase().replace(/[\s-]/g, '') : ''
    } catch {
      return sendJson(res, 401, { error: '配对码无效、已过期或已兑换' })
    }
    if (!code || code.length > 64) return sendJson(res, 401, { error: '配对码无效、已过期或已兑换' })
    let result
    try {
      result = await redeemAgentCredential(req, { code })
    } catch (error) {
      if (error?.code === 'INVALID_PAIR_CODE' || error?.status === 401 || error?.status === 400) {
        return sendJson(res, 401, { error: '配对码无效、已过期或已兑换' })
      }
      log(`[relay] 独立配对服务不可用：${error?.message ?? 'unknown error'}`)
      return sendJson(res, 503, { error: '配对服务暂不可用。若兑换结果未知，请在后台检查状态；已兑换凭据需撤销后重新配对' })
    }
    if (typeof result?.token !== 'string' || !result.token.trim() || typeof result?.credentialId !== 'string') {
      log('[relay] 独立配对响应缺少凭据')
      return sendJson(res, 503, { error: '配对服务响应异常。若兑换结果未知，请在后台检查状态；已兑换凭据需撤销后重新配对' })
    }
    log('[relay] 独立 Agent 配对码已兑换并签发凭据')
    return sendJson(res, 200, {
      token: result.token,
      credentialId: result.credentialId,
      name: result.name,
      url: mcpUrlOf(req, url),
      protocolVersion: MCP_PROTOCOL_VERSION,
    })
  }

  /** 公开且不含凭据的能力探测，供后台在展示一次性码前避免不支持的 dev/preview 假成功。 */
  function handleAgentPairStatus(req, res) {
    res.setHeader('Cache-Control', 'no-store')
    if (req.method !== 'GET') return sendJson(res, 405, { error: '只接受 GET' })
    return sendJson(res, 200, {
      pairingSupported: Boolean(redeemAgentCredential && serverExecutor?.authenticate),
      deviceAuthorizationSupported: Boolean(issueAgentCredential && serverExecutor?.authenticate),
    })
  }

  /** `POST <path>/device/code`：CLI 取设备码与用户码（无需鉴权，批准才需要登录） */
  function handleDeviceCode(req, res, url) {
    if (req.method !== 'POST') return sendJson(res, 405, { error: '只接受 POST' })
    const ip = req.socket.remoteAddress ?? 'unknown'
    if (!allowPairAttempt(`device:${ip}`)) return sendJson(res, 429, { error: '尝试过于频繁，请稍后再试' })
    const { deviceCode, userCode } = mintDevice()
    const origin = originOf(req, url)
    log('[relay] 已签发设备授权码（10 分钟、仅可批准一次）')
    return sendJson(res, 200, {
      device_code: deviceCode,
      user_code: userCode,
      verification_uri: `${origin}/authorize`,
      verification_uri_complete: `${origin}/authorize?user_code=${encodeURIComponent(userCode)}`,
      expires_in: Math.round(DEVICE_TTL_MS / 1000),
      interval: DEVICE_INTERVAL_S,
    })
  }

  /** `POST <path>/device/approve|deny`：**必须持站点登录态**（后台页面替用户点确认） */
  async function handleDeviceDecision(req, res, url, decision) {
    if (req.method !== 'POST') return sendJson(res, 405, { error: '只接受 POST' })
    if (decision === 'approved' && (!issueAgentCredential || !serverExecutor?.authenticate)) {
      return sendJson(res, 503, { error: '当前部署未启用独立凭据执行器，暂不支持设备授权' })
    }
    // 校验登录态会出站打 PB：同样限速，避免拿乱码 token 刷这个端点
    const ip = req.socket.remoteAddress ?? 'unknown'
    if (!allowPairAttempt(`approve:${ip}`)) return sendJson(res, 429, { error: '尝试过于频繁，请稍后再试' })
    if (!authorizeMint) {
      return sendJson(res, 401, { error: '当前部署未启用站点登录，无法在页面授权' })
    }
    let allowed = false
    try {
      allowed = Boolean(await authorizeMint(req, url))
    } catch {
      allowed = false
    }
    if (!allowed) return sendJson(res, 401, { error: '需要有效的站点登录态' })

    let rawCode = ''
    try {
      const body = JSON.parse((await readBody(req)) || '{}')
      rawCode = String(body?.user_code ?? body?.code ?? '')
    } catch {
      return sendJson(res, 400, { error: '请求体不是合法 JSON' })
    }
    sweepDevices()
    const normalized = normalizeUserCode(rawCode)
    const deviceCode = userCodeIndex.get(normalized)
    const rec = deviceCode ? devices.get(deviceCode) : null
    if (!rec) return sendJson(res, 404, { error: '授权码不存在或已过期' })
    if (rec.status !== 'pending') return sendJson(res, 409, { error: '该授权码已被处理，请重新发起命令' })

    if(decision==='approved' && issueAgentCredential){
      try { rec.credential=await issueAgentCredential(req,{name:'Agent '+normalized}) } catch (_) { return sendJson(res,503,{error:'Agent 凭据签发失败，请稍后重试'}) }
    }
    rec.status = decision
    log(`[relay] 设备授权已${decision === 'approved' ? '批准' : '拒绝'}`)
    return sendJson(res, 200, { ok: true, status: rec.status })
  }

  /** `POST <path>/device/token`：CLI 轮询；批准后返回 relay 的长期 token（一次性） */
  async function handleDeviceToken(req, res, url) {
    if (req.method !== 'POST') return sendJson(res, 405, { error: '只接受 POST' })
    const ip = req.socket.remoteAddress ?? 'unknown'
    if (!allowDevicePoll(ip)) return sendJson(res, 429, { error: '轮询过于频繁' })
    let deviceCode = ''
    try {
      deviceCode = String(JSON.parse((await readBody(req)) || '{}')?.device_code ?? '')
    } catch {
      return sendJson(res, 400, { error: '请求体不是合法 JSON' })
    }
    sweepDevices()
    const rec = devices.get(deviceCode)
    if (!rec) {
      return sendJson(res, 400, { error: 'expired_token', error_description: '授权码不存在或已过期' })
    }
    if (rec.status === 'pending') {
      // RFC 8628 用 400 + authorization_pending；CLI 据此继续等，不当作失败
      return sendJson(res, 400, {
        error: 'authorization_pending',
        error_description: '等待用户在浏览器中确认授权',
      })
    }
    if (rec.status === 'denied') {
      devices.delete(deviceCode)
      userCodeIndex.delete(rec.userCode)
      return sendJson(res, 403, { error: 'access_denied', error_description: '用户拒绝了本次授权' })
    }

    if (!serverExecutor?.authenticate) {
      return sendJson(res, 503, { error: '当前部署未启用独立凭据执行器，不能兑现设备授权' })
    }

    // approved：只下发明确签发的独立凭据。绝不回退到共享 relay token。
    if (!rec.credential?.token) {
      devices.delete(deviceCode)
      userCodeIndex.delete(rec.userCode)
      return sendJson(res, 503, { error: '独立凭据已不可用，请重新发起授权' })
    }
    devices.delete(deviceCode)
    userCodeIndex.delete(rec.userCode)
    log('[relay] 设备授权已兑换，独立凭据已下发（授权码已作废）')
    return sendJson(res, 200, {
      access_token: rec.credential.token,
      token_type: 'Bearer',
      url: mcpUrlOf(req, url),
      expires_in: 0,
    })
  }

  /** `POST <path>/mcp`：标准 MCP over HTTP（stateless）。GET/DELETE 按规范回可接受的响应 */
  async function handleMcpHttp(req, res, url) {
    const provided=authToken(req,url)
    let principal
    try {principal=await authenticateExternal(provided)} catch (_) {
      sendJson(res,401,{jsonrpc:'2.0',id:null,error:{code:-32001,message:'接入凭据缺失、无效、已撤销或过期'}})
      return
    }
    if (req.method === 'GET') {
      // 规范里 GET 用于建服务端→客户端的 SSE 流；本实现不推送，明确告知而不是挂住连接
      res.writeHead(405, { Allow: 'POST, DELETE', 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: '本端点不支持服务端推送流，请用 POST 发送 JSON-RPC' }))
      return
    }
    if (req.method === 'DELETE') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end('{}')
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST, DELETE' }).end()
      return
    }
    let msg
    try {
      msg = JSON.parse((await readBody(req)) || 'null')
    } catch {
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }
    // 每个 HTTP 请求独立核验 bearer，batch 中的消息沿用本次身份。
    const fullCatalog = url.searchParams.get('catalog') === 'full'
    const once = m => router.handleVerifiedHttp(m, principal, fullCatalog)
    if (Array.isArray(msg)) {
      const out = (await Promise.all(msg.map(once))).filter(Boolean)
      if (!out.length) {
        res.writeHead(202).end()
        return
      }
      sendJson(res, 200, out)
      return
    }
    const out = await once(msg)
    if (!out) {
      res.writeHead(202).end()
      return
    }
    sendJson(res, 200, out)
  }

  /**
   * HTTP 入口：宿主（serve.mjs / vite 插件）在每个请求上调用一次。
   * 返回 true 表示「已由 relay 处理」，宿主不应再走静态资源逻辑。
   */
  function handleHttp(req, res) {
    let url
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1')
    } catch {
      return false
    }
    const p = url.pathname.replace(/\/+$/, '')
    const safe = (fn) => {
      const onError = (e) => {
        log(`[relay] HTTP 处理异常：${e?.message ?? e}`)
        if (!res.headersSent) sendJson(res, 500, { error: 'relay 内部错误' })
        else res.end()
      }
      try {
        Promise.resolve(fn()).catch(onError)
      } catch (e) {
        onError(e)
      }
    }
    if (p === `${path}/mcp`) {
      safe(() => handleMcpHttp(req, res, url))
      return true
    }
    if (p === `${path}/pair`) {
      safe(() => handlePairRedeem(req, res, url))
      return true
    }
    if (p === `${path}/agent/pair/redeem`) {
      safe(() => handleAgentPairRedeem(req, res, url))
      return true
    }
    if (p === `${path}/agent/pair/status`) {
      safe(() => handleAgentPairStatus(req, res))
      return true
    }
    if (p === `${path}/pair/new`) {
      safe(() => handlePairNew(req, res, url))
      return true
    }
    if (p === `${path}/device/code`) {
      safe(() => handleDeviceCode(req, res, url))
      return true
    }
    if (p === `${path}/device/approve`) {
      safe(() => handleDeviceDecision(req, res, url, 'approved'))
      return true
    }
    if (p === `${path}/device/deny`) {
      safe(() => handleDeviceDecision(req, res, url, 'denied'))
      return true
    }
    if (p === `${path}/device/token`) {
      safe(() => handleDeviceToken(req, res, url))
      return true
    }
    return false
  }

  /** 断开所有连接（进程退出 / 宿主关停时调用） */
  function close() {
    for (const c of connections) c.close()
    connections.clear()
    for (const [, p] of pending) {
      clearTimeout(p.timer)
      p.reject(new Error('relay 已关闭'))
    }
    pending.clear()
    browserConn = null
  }

  return {
    token,
    path,
    protocolVersion: MCP_PROTOCOL_VERSION,
    handleUpgrade,
    /** HTTP 传输（远程 Agent 直连）：`<path>/mcp` · `<path>/pair` · `<path>/pair/new` */
    handleHttp,
    /** 供宿主/CLI 直接签发一次性配对码（与 HTTP 的 /pair/new 同一实现） */
    mintPairCode,
    attachStdio,
    close,
    issueConfirm: router.issueConfirm,
    confirmStore: router.confirmStore,
    isBrowserOnline,
    handle: router.handle,
  }
}

/** @typedef {ReturnType<typeof createRelay>} RelayHandle */
