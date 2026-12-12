#!/usr/bin/env node
/**
 * skill / MCP tools schema 生成器 —— 方案 §五 / §10.1（P1 第 6 步）
 *
 * 单源原则：skill 文档与 MCP tools schema **都由 `src/agent/skillSource.ts`（即 agentOps 的 zod schema）生成**。
 * 任何工具改动只需改 zod 一处，跑本脚本即同步文档与 schema，杜绝「实现 / 文档 / MCP schema」三份漂移。
 *
 * 产出：
 *   docs/skills/README.md          —— 工具总览 + 协议与安全说明（Agent 推理上下文入口）
 *   docs/skills/<tool>.md          —— 每个工具一份（参数 + 副作用 + 风险级 + 幂等 + 关联规则 + 示例）
 *   docs/skills/mcp-tools.json     —— MCP `tools/list` 的静态快照（供离线 Agent / 校验用）
 *
 * 用法：node scripts/gen-skills.mjs
 */
import { build } from 'esbuild'
import { mkdir, writeFile, rm, readdir, readFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import { MCP_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from '../relay/mcp-relay.mjs'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(dirname, '..')
const outDir = path.join(root, 'docs', 'skills')

/** 用 esbuild 把 TS 单源打包成可 import 的 ESM（带 @ 别名），再动态载入 */
async function loadSkillSource() {
  const tmp = path.join(root, `node_modules/.cache-workhub-skill-${process.pid}.mjs`)
  await build({
    entryPoints: [path.join(root, 'src/agent/skillSource.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: tmp,
    logLevel: 'silent',
    alias: { '@': path.join(root, 'src') },
  })
  const mod = await import(pathToFileURL(tmp).href)
  await rm(tmp, { force: true })
  return mod
}

/** 把 JSON Schema 渲染成 markdown 参数表 */
function paramsTable(schema) {
  const props = schema.properties ?? {}
  const required = new Set(schema.required ?? [])
  const rows = Object.entries(props).map(([name, v]) => {
    const type = v.enum ? `enum(${v.enum.join(' / ')})` : v.type ?? (v.anyOf ? 'anyOf' : '?')
    const defv = v.default === undefined ? '—' : `\`${JSON.stringify(v.default)}\``
    return `| \`${name}\` | ${type} | ${required.has(name) ? '是' : '否'} | ${defv} | ${v.description ?? ''} |`
  })
  if (!rows.length) rows.push('| — | — | — | — | 无入参 |')
  return ['| 参数 | 类型 | 必填 | 默认 | 说明 |', '|---|---|---|---|---|', ...rows].join('\n')
}

function renderToolDoc(t, definition, meta) {
  const { inputSchema, risk, domain } = definition
  const events = (meta.TOOL_EVENTS ?? {})[t.name] ?? []
  const isPreviewCommand = t.personalKind === 'preview'
  const isCommitCommand = t.personalKind === 'commit'
  const isCancelCommand = t.personalKind === 'cancel'
  const isLegacyWrite = !t.personalKind && !t.readOnly
  const requestGuide = isPreviewCommand
    ? '必填顶层字段 requestId 与 generation；requestId 在本客户端和当前世代内固定绑定完整输入。结果未知先按原 requestId 查回执，不要换号重录。'
    : isCommitCommand
      ? '使用原 requestId、generation 和 previewId。新提交携 confirm_preview 签发的 confirmToken；无有效票据时只核对原预览的有界提交回执。'
      : isCancelCommand
        ? '用原待确认操作的 requestId 与 generation；仅该预览发起客户端可撤回，不能撤回已提交操作。'
        : isLegacyWrite
          ? '低风险直接写入在首次调用前必须提供稳定 requestId 与当前 generation。中/高风险首次预览若缺少这两项，服务端可补齐并返回实际值；之后的取票、查询回执与重试必须沿用原参数及返回的 requestId/generation。改变意图使用新 requestId 并重新预览。'
          : t.personalKind === 'query'
            ? '只读请求按当前凭据的授权范围执行。分页或分段续读沿用响应给出的 generation、revision、watermark、nextCursor 等原上下文；上下文失效时重新查询。'
            : ''
  const argumentExamples = (t.inputExamples ?? []).map((example) =>
    `### ${example.label}\n\n\`\`\`json\n${JSON.stringify(example.args, null, 2)}\n\`\`\`${example.note ? `\n\n${example.note}` : ''}`,
  )
  const confirmGuide = isPreviewCommand
    ? '预览保存待确认计划。按返回的 risk 和 changes 向用户说明影响并取得确认，再原样用 `confirmHint.args` 调用 `confirm_preview` 取票，携票提交 `' + meta.COMMIT_OPERATION + '`。'
    : isCommitCommand
      ? '工具风险按最高级标注。本次确认以对应 `preview_*` 返回的 risk 为准。用户确认具体计划后，按 `confirmHint.args` 调用 `confirm_preview`，携原 requestId、generation、previewId 和一次性 confirmToken 提交。'
      : isCancelCommand
        ? '撤回只作用于本客户端自己的待确认操作，不需要确认票；执行前核对原 requestId 与 generation。'
        : risk === 'medium' || risk === 'high'
          ? `${risk === 'high' ? '高' : '中'}风险：首次调用只返回预览。向用户转述该次预览中的参数与实际影响并取得确认；随后按返回的 \`confirmHint.args\` 调用 \`confirm_preview\`，再用同一业务参数和 relay 返回的一次性 \`confirmToken\` 重试。不要自行重建 hint。`
          : t.readOnly ? '只读查询可直接调用。' : '低风险写入使用稳定 requestId 与 generation。结果未知时先核对原回执。'
  return `# \`${t.name}\`

> 域：\`${domain}\` · 风险级：**${risk}** · ${t.readOnly ? '读工具（只读，不产事件）' : '写工具'}

## 能力

${t.summary}

## 参数

${paramsTable(inputSchema)}
${t.parameterGuide ? `\n## 参数使用说明\n\n${t.parameterGuide}\n` : ''}${requestGuide ? `\n## 请求上下文与权限\n\n${requestGuide} 工具目录只描述可发现能力；服务端会按 Agent 凭据能力、部署白名单、数据世代和客户端身份逐请求授权。工具可见不代表调用获准。\n` : ''}${argumentExamples.length ? `\n## MCP 入参示例\n\n${argumentExamples.join('\n\n')}\n` : ''}

## 副作用

${t.sideEffect}

## 事件

${events.length ? events.map((e) => `- \`${e}\``).join('\n') : '本工具不产生领域事件。'}

## 幂等语义

${t.idempotency}

## 实体引用规则

${t.entityRule}

## 典型说法

${t.examples.map((e) => `- 「${e}」`).join('\n')}

## 确认流程

${confirmGuide}

---
_本文件由 \`scripts/gen-skills.mjs\` 从 \`src/agent/skillSource.ts\`（agentOps zod schema）自动生成，请勿手改。_
`
}

function renderReadme(meta) {
  const all = meta.ALL_TOOL_SKILLS
  const rows = all
    .map((t) => {
      const risk = meta.TOOL_RISK[t.name] ?? 'low'
      const domain = meta.TOOL_DOMAIN[t.name] ?? 'unknown'
      return `| [\`${t.name}\`](./${t.name}.md) | ${domain} | ${risk} | ${t.summary} |`
    })
    .join('\n')
  return `# 寻鸽工作台 · Agent 工具目录

> ⚠️ **自动生成**：由 \`scripts/gen-skills.mjs\` 从 \`src/agent/skillSource.ts\`（agentOps zod schema）生成，
> 与业务工具的公共 \`inputSchema\` **同源一份定义**。请勿手改本目录；入参示例仅用于说明，不是额外权限。

## 怎么用

- 本目录写给**外部 Agent 的推理上下文**：工具 schema、作用、副作用、重试和参数示例；
- \`mcp-tools.json\` 供机器校验，业务工具只读标注使用 MCP 的 \`annotations.readOnlyHint\`；
- 静态目录包含 ${all.length} 个业务工具。独立接入先按凭据与部署域筛选。全域默认展示 20 项，含 6 个预览和共用的提交入口。小型专用清单会保留已授权的专用工具。
- 需要单独创建笔记、待办、查询账本或直接建联时，如缺少工具，可在 \`tools/list\` 的 \`params._meta\` 中传 \`{"workhub/catalog":"full"}\`，或在 MCP 地址后加 \`?catalog=full\` 并重连。完整目录仍受原权限约束。
- 独立接入仅在清单有中高风险操作时由 relay 加入 \`confirm_preview\`。只读待办有 5 项。旧共享桥保留完整目录，上限 51 项。

## 协议与安全边界

- 新接入使用标准 **MCP Streamable HTTP**：\`POST <url>/relay/mcp\`，请求携带 \`Authorization: Bearer <独立 token>\`；无需本地仓库或浏览器在线；
- 个人数据权威在自托管 VPS 的 PocketBase。客户端有界镜像用于客户端缓存，不是服务端权威；
- 独立凭据由拥有者按客户端签发，服务端按请求校验 token 散列、能力、部署域与恢复世代；每个客户端可单独撤销；
- 常规列表与搜索限幅并返回截断/续页信息；正文、来源和操作历史按显式字段、版本、游标及能力读取；
- 旧共享浏览器桥仍是兼容路径，需要已登录页面在线；不能替代新独立凭据或直接 HTTP MCP。

## 工具总览（${all.length} 个）

| 工具 | 域 | 风险 | 能力 |
|---|---|---|---|
${rows}

## 通用纪律

1. **实体引用先消解**：人名/公司名/账本名等一律先调 \`resolveEntity\`；候选不唯一必须**反问用户**，禁止猜 id；
2. **权限先于可见性**：工具目录和 \`tools/list\` 不是授权；服务端每次检查独立凭据的域能力和部署白名单；
3. **写入复用稳定上下文**：相同意图重试复用原 \`requestId\` 与 \`generation\`；改变意图必须用新请求和新预览；
4. **按实际预览确认**：普通中/高风险操作使用返回的 \`confirmHint.args\`；个人命令用 \`preview_* → 用户确认 → confirm_preview → ${meta.COMMIT_OPERATION}\`。票据五分钟内一次有效，绑定原客户端与具体计划；
5. **分域读取正文/历史**：笔记正文用 \`get_record(fields:["markdown"])\`，历史用 \`view:"history"\`，续读复用 generation/revision/cursor；超限结果不能视为完整；
6. **兼容搜索受限**：独立 Agent 当前不能调用 \`searchEntities\`，请用 \`resolve_contacts\`、\`resolve_topics\`、\`query_tasks\`、\`search_activities\` 与 \`listNotes\` 等定域工具；\`listHabits\` 只读历史，且需要已有 \`habit:read\`（后台当前不签发）。
7. **独立接入建联**：用 \`link_link\`。旧 \`crm_addRelation\` 继续接受原参数与请求上下文，用于兼容调用和核对旧回执。
`
}

async function main() {
  const meta = await loadSkillSource()
  await mkdir(outDir, { recursive: true })
  // 退役工具不能继续留在自动生成目录里误导离线 Agent；只清理由本脚本署名的旧产物。
  const expected = new Set(meta.ALL_TOOL_SKILLS.map(t => `${t.name}.md`))
  for (const name of await readdir(outDir)) {
    if (name === 'README.md' || !name.endsWith('.md') || expected.has(name)) continue
    const file = path.join(outDir, name)
    if ((await readFile(file, 'utf8')).includes('_本文件由 `scripts/gen-skills.mjs`')) await rm(file)
  }
  const tools = []
  const definitions = new Map(meta.toolCatalog().map(tool => [tool.name, tool]))
  for (const t of meta.ALL_TOOL_SKILLS) {
    const definition = definitions.get(t.name)
    const { inputSchema, risk, domain, description, readOnlyHint } = definition
    await writeFile(path.join(outDir, `${t.name}.md`), renderToolDoc(t, definition, meta), 'utf8')
    tools.push({
      name: t.name,
      description,
      inputSchema,
      annotations: { risk, domain, readOnlyHint },
      events: (meta.TOOL_EVENTS ?? {})[t.name] ?? [],
    })
  }
  await writeFile(path.join(outDir, 'README.md'), renderReadme(meta), 'utf8')
  await writeFile(
    path.join(outDir, 'mcp-tools.json'),
    JSON.stringify(
      {
        generatedBy: 'scripts/gen-skills.mjs',
        source: 'src/agent/skillSource.ts',
        protocolVersion: MCP_PROTOCOL_VERSION,
        supportedProtocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
        toolCount: tools.length,
        tools,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  )
  process.stdout.write(`[gen-skills] 已生成 ${tools.length} 个工具 → docs/skills/（含 README.md 与 mcp-tools.json）\n`)
}

main().catch((e) => {
  process.stderr.write(`[gen-skills] 失败：${e?.stack ?? e}\n`)
  process.exit(1)
})
