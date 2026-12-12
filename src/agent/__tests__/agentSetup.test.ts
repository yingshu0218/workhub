/**
 * `scripts/agent-setup.mjs` 回归（Issue #33 · 一键接入）
 *
 * 这个脚本会往**用户级配置文件**里写东西（~/.codex/config.toml、~/.hermes/config.yaml…），
 * 所以它的正确性标准比一般脚本高：改错了就是用户自己的 Agent 环境出问题。
 * 三组断言固定住这个标准：
 *
 *   ① **不越界**：只动托管块 / 只动我们那一个键，用户自己的配置一个字节不动；
 *   ② **幂等**：连跑两次结果完全一致（否则「一条命令」会变成「每次跑都有 diff」）；
 *   ③ **可回退**：--uninstall 把写入的全部摘干净，且不误删用户自己的服务器条目。
 *
 * 集成用例用临时 HOME + 临时项目根（`WORKHUB_PROJECT_ROOT`），不碰真实环境。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  upsertManagedBlock,
  stripManagedBlock,
  upsertYamlMcpServers,
  renderCodexBlock,
  renderHermesEntry,
  renderToolSkill,
  collectToolSkills,
  parseArgs,
  httpBaseFromRelayUrl,
  siteFromCred,
  isManagedToolSkillContent,
  TARGETS,
  REPO_ROOT,
  SERVER_NAME,
  SKILL_NAME,
} from '../../../scripts/agent-setup.mjs'

const SETUP = path.join(REPO_ROOT, 'scripts', 'agent-setup.mjs')
const LEGACY_SKILL_FIXTURES = path.join(__dirname, 'fixtures', 'legacy-generated-skills')
const legacyHighRiskSkill = () => readFileSync(path.join(LEGACY_SKILL_FIXTURES, 'legacy-history-crm-deletecustomer.txt'), 'utf8')
const legacyRetiredHabitSkill = () => readFileSync(path.join(LEGACY_SKILL_FIXTURES, 'legacy-history-habit-checkin.txt'), 'utf8')

function runSkillsOnly(home: string, project: string, args: string[] = []) {
  return spawnSync(process.execPath, [SETUP, '--skills-only', ...args], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      WORKHUB_AGENT_HOME: home,
      WORKHUB_PROJECT_ROOT: project,
      WORKHUB_RELAY_TOKEN: 'skills-only-must-not-touch-credentials',
    },
    encoding: 'utf8',
  })
}

/* ============================ ① 托管块（Markdown / TOML） ============================ */

describe('托管块：只替换我们写的那一段', () => {
  it('文件为空时直接落下区块', () => {
    const out = upsertManagedBlock('', 'hello', 'html')
    expect(out).toContain('<!-- >>> workhub-agent-setup >>> -->')
    expect(out).toContain('hello')
    expect(out.endsWith('<!-- <<< workhub-agent-setup <<< -->\n')).toBe(true)
  })

  it('用户已有内容原样保留，我们的区块追加在后', () => {
    const user = '# 我的项目规则\n\n不要动我。\n'
    const out = upsertManagedBlock(user, '托管内容', 'html')
    expect(out.startsWith(user)).toBe(true)
    expect(out).toContain('托管内容')
  })

  it('重复 upsert 幂等（第二次不产生新内容）', () => {
    const once = upsertManagedBlock('用户前言\n', 'BODY', 'html')
    const twice = upsertManagedBlock(once, 'BODY', 'html')
    expect(twice).toBe(once)
  })

  it('body 变化时只换区块内部，用户前言不动', () => {
    const once = upsertManagedBlock('用户前言\n', 'OLD', 'html')
    const twice = upsertManagedBlock(once, 'NEW', 'html')
    expect(twice).toContain('用户前言')
    expect(twice).toContain('NEW')
    expect(twice).not.toContain('OLD')
    expect(twice.match(/workhub-agent-setup >>>/g)).toHaveLength(1)
  })

  it('只有开标记没有闭标记（上次写到一半被打断）时也能自愈，不会越写越乱', () => {
    const broken = '用户前言\n<!-- >>> workhub-agent-setup >>> -->\n半截内容没有收尾\n'
    const fixed = upsertManagedBlock(broken, 'NEW', 'html')
    expect(fixed).toContain('用户前言')
    expect(fixed).toContain('NEW')
    expect(fixed).not.toContain('半截内容')
    expect(fixed.match(/<<< workhub-agent-setup <<</g)).toHaveLength(1)
  })

  it('hash 风格（TOML/YAML）用 # 注释标记', () => {
    const out = upsertManagedBlock('[a]\nb = 1\n', 'x = 1', 'hash')
    expect(out).toContain('# >>> workhub-agent-setup >>>')
    expect(out).toContain('# <<< workhub-agent-setup <<<')
  })

  it('strip 摘掉区块、留下用户内容', () => {
    const once = upsertManagedBlock('用户前言\n', 'BODY', 'html')
    const out = stripManagedBlock(once, 'html')
    expect(out).toContain('用户前言')
    expect(out).not.toContain('BODY')
    expect(out).not.toContain('workhub-agent-setup')
  })

  it('Codex 区块形状正确且可重复插入不叠加', () => {
    const block = renderCodexBlock()
    expect(block).toContain(`[mcp_servers.${SERVER_NAME}]`)
    expect(block).toMatch(/^command = "/m)
    expect(block).toMatch(/^args = \["/m)
    const once = upsertManagedBlock('', block, 'hash')
    expect(upsertManagedBlock(once, block, 'hash')).toBe(once)
  })
})

/* ============================ ② Hermes YAML：段落内合并 ============================ */

describe('Hermes YAML：合并进 mcp_servers 段落，不碰别处', () => {
  const userYaml = ['model:', '  default: x', '', '', '# 备注', 'terminal:', '  backend: local', ''].join('\n')

  it('没有 mcp_servers 时追加一段', () => {
    const out = upsertYamlMcpServers(userYaml, { uninstall: false })
    expect(out).toContain('mcp_servers:')
    expect(out).toContain(`  ${SERVER_NAME}:`)
    // 用户的缩进内容一字不改
    expect(out).toContain('model:\n  default: x')
    expect(out).toContain('terminal:\n  backend: local')
  })

  it('段落为空对象 {} 时能就地展开（不留下重复的顶层键）', () => {
    const out = upsertYamlMcpServers('model:\n  default: x\nmcp_servers: {}\n', { uninstall: false })
    expect(out.match(/^mcp_servers:/gm)).toHaveLength(1)
    expect(out).not.toContain('{}')
    expect(out).toContain(`  ${SERVER_NAME}:`)
  })

  it('保留用户已有的其它 MCP 服务器', () => {
    const withOther = `mcp_servers:\n  other-server:\n    command: "other"\n    args:\n      - "x"\n\nmodel:\n  default: y\n`
    const out = upsertYamlMcpServers(withOther, { uninstall: false })
    expect(out).toContain('other-server:')
    expect(out).toContain('command: "other"')
    expect(out).toContain(`  ${SERVER_NAME}:`)
    expect(out).toContain('model:\n  default: y')
    expect(out.match(/^mcp_servers:/gm)).toHaveLength(1)
  })

  it('幂等：连续两次结果完全一致', () => {
    const once = upsertYamlMcpServers(userYaml, { uninstall: false })
    expect(upsertYamlMcpServers(once, { uninstall: false })).toBe(once)
  })

  it('幂等（已有其它服务器的情况下同样成立）', () => {
    const src = 'mcp_servers:\n  other:\n    command: "o"\n\nmodel:\n  default: y\n'
    const once = upsertYamlMcpServers(src, { uninstall: false })
    expect(upsertYamlMcpServers(once, { uninstall: false })).toBe(once)
  })

  it('重跑时替换我们的条目（node 路径变了要跟着更新）', () => {
    const once = upsertYamlMcpServers('mcp_servers:\n', { uninstall: false })
    const changed = once.replace(/command: .*/, 'command: "/old/node"')
    const out = upsertYamlMcpServers(changed, { uninstall: false })
    expect(out).not.toContain('/old/node')
    expect(out.match(new RegExp(`  ${SERVER_NAME}:`, 'g'))).toHaveLength(1)
  })

  it('uninstall 只摘我们自己，别人的服务器留着', () => {
    const src = 'mcp_servers:\n  other:\n    command: "o"\n\nmodel:\n  default: y\n'
    const added = upsertYamlMcpServers(src, { uninstall: false })
    const out = upsertYamlMcpServers(added, { uninstall: true })
    expect(out).not.toContain(SERVER_NAME)
    expect(out).toContain('other:')
    expect(out).toContain('command: "o"')
    expect(out).toContain('model:\n  default: y')
  })

  it('uninstall 后段落空了就连顶层键一起摘掉，不留空壳', () => {
    const added = upsertYamlMcpServers('model:\n  default: x\n', { uninstall: false })
    const out = upsertYamlMcpServers(added, { uninstall: true })
    expect(out).not.toContain('mcp_servers')
    expect(out).toContain('model:\n  default: x')
  })

  it('行内 flow 写法宁可报错也不写坏用户配置', () => {
    expect(() => upsertYamlMcpServers('mcp_servers: {a: {command: "x"}}\n', { uninstall: false })).toThrow(
      /行内写法/,
    )
  })

  it('条目形状符合 Hermes 的 mcp_servers 约定（command + args 序列）', () => {
    const out = renderHermesEntry(2)
    expect(out.split('\n')[0]).toBe(`  ${SERVER_NAME}:`)
    expect(out).toContain('    command: ')
    expect(out).toContain('    args:')
    expect(out).toContain('      - ')
  })
})

/* ============================ ③ skills 渲染 ============================ */

describe('skills：slug 合规 + 与生成源同源', () => {
  it('工具名的下划线/大写被规范化成合法的 agentskills.io slug', () => {
    const { slug, content } = renderToolSkill('fin_recordTransaction', '记一笔', '# 标题\n\n正文')
    expect(slug).toBe('fin-recordtransaction')
    expect(slug).toMatch(/^[a-z0-9-]+$/)
    expect(content).toContain(`name: ${slug}`)
    // 正文里保留真实工具名，否则 Agent 对不上 MCP 工具清单
    expect(content).toContain('fin_recordTransaction')
  })

  it('描述里的双引号被转义，frontmatter 不会被破坏', () => {
    const { content } = renderToolSkill('x_tool', '带"引号"的描述', '正文')
    const fm = content.split('---')[1]
    expect(fm).toContain('\\"')
  })

  it('全量技能与 mcp-tools.json 工具集一一对应且 slug 互不冲突', () => {
    const skills = collectToolSkills()
    const meta = JSON.parse(readFileSync(path.join(REPO_ROOT, 'docs', 'skills', 'mcp-tools.json'), 'utf8')) as {
      tools: { name: string }[]
    }
    expect(skills).toHaveLength(meta.tools.length)
    expect(new Set(skills.map((s) => s.slug)).size).toBe(skills.length)
    for (const s of skills) expect(s.slug).toMatch(/^[a-z0-9-]+$/)
  })

  it('Codex 项目技能写入 .agents/skills，Codex 与 Hermes 共享目录', () => {
    expect(TARGETS.find((target) => target.id === 'codex')?.skills?.dir).toBe('.agents/skills')
    expect(TARGETS.find((target) => target.id === 'hermes')?.skills?.dir).toBe('.agents/skills')
  })

  it('识别精确旧生成摘要，覆盖旧高风险页并清理已退役习惯写页', () => {
    const oldHighRisk = legacyHighRiskSkill()
    const oldRetired = legacyRetiredHabitSkill()
    expect(isManagedToolSkillContent(oldHighRisk)).toBe(true)
    expect(isManagedToolSkillContent(oldRetired)).toBe(true)

    const home = mkdtempSync(path.join(tmpdir(), 'workhub-skills-home-'))
    const project = mkdtempSync(path.join(tmpdir(), 'workhub-skills-proj-'))

    const oldHighRiskFile = path.join(project, '.claude', 'skills', 'crm-deletecustomer', 'SKILL.md')
    const oldRetiredFile = path.join(project, '.claude', 'skills', 'habit-checkin', 'SKILL.md')
    const customFile = path.join(project, '.claude', 'skills', 'my-own-skill', 'SKILL.md')
    mkdirSync(path.dirname(oldHighRiskFile), { recursive: true })
    mkdirSync(path.dirname(oldRetiredFile), { recursive: true })
    mkdirSync(path.dirname(customFile), { recursive: true })
    writeFileSync(oldHighRiskFile, oldHighRisk)
    writeFileSync(oldRetiredFile, oldRetired)
    writeFileSync(customFile, '# 用户自定义技能\n')

    try {
      const result = runSkillsOnly(home, project, ['--only', 'claude', '--skills', 'full'])
      expect(result.status).toBe(0)
      expect(readFileSync(oldHighRiskFile, 'utf8')).toContain('Generated by scripts/agent-setup.mjs from docs/skills')
      expect(readFileSync(oldHighRiskFile, 'utf8')).not.toBe(oldHighRisk)
      expect(existsSync(oldRetiredFile)).toBe(false)
      expect(readFileSync(customFile, 'utf8')).toBe('# 用户自定义技能\n')
      expect(existsSync(path.join(home, '.workhub', 'relay.json'))).toBe(false)
      expect(existsSync(path.join(home, '.claude', '.mcp.json'))).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(project, { recursive: true, force: true })
    }
  })

  it('技能刷新移除已发布的退役工具页，保留用户改过的同名页', () => {
    const retired = readFileSync(path.join(LEGACY_SKILL_FIXTURES, 'legacy-retired-listtodos-marked.txt'), 'utf8')
    const edited = retired + '\n这段由用户补充。\n'
    const home = mkdtempSync(path.join(tmpdir(), 'workhub-skills-home-'))
    const project = mkdtempSync(path.join(tmpdir(), 'workhub-skills-proj-'))
    const owned = path.join(project, '.claude', 'skills', 'listtodos', 'SKILL.md')
    const custom = path.join(project, '.agents', 'skills', 'listtodos', 'SKILL.md')
    mkdirSync(path.dirname(owned), { recursive: true })
    mkdirSync(path.dirname(custom), { recursive: true })
    writeFileSync(owned, retired)
    writeFileSync(custom, edited)
    try {
      const result = runSkillsOnly(home, project, ['--only', 'claude,codex', '--skills', 'full'])
      expect(result.status).toBe(0)
      expect(existsSync(owned)).toBe(false)
      expect(readFileSync(custom, 'utf8')).toBe(edited)
      expect(existsSync(path.join(project, '.agents', 'skills', 'query-tasks', 'SKILL.md'))).toBe(true)
      expect(existsSync(path.join(project, '.agents', 'skills', 'commit-operation', 'SKILL.md'))).toBe(true)
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(project, { recursive: true, force: true })
    }
  })

  it('--skills-only 不触碰未选中的客户端或其自定义技能', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'workhub-skills-home-'))
    const project = mkdtempSync(path.join(tmpdir(), 'workhub-skills-proj-'))
    const customMeta = path.join(project, '.agents', 'skills', 'workhub-bridge', 'SKILL.md')
    const otherSkill = path.join(project, '.claude', 'skills', 'custom-flow', 'SKILL.md')
    mkdirSync(path.dirname(customMeta), { recursive: true })
    mkdirSync(path.dirname(otherSkill), { recursive: true })
    writeFileSync(customMeta, '# 我的 Codex 专用规则\n')
    writeFileSync(otherSkill, '# Claude 自定义工作流\n')

    try {
      const result = runSkillsOnly(home, project, ['--only', 'codex'])
      expect(result.status).toBe(0)
      expect(readFileSync(customMeta, 'utf8')).toBe('# 我的 Codex 专用规则\n')
      expect(readFileSync(otherSkill, 'utf8')).toBe('# Claude 自定义工作流\n')
      expect(existsSync(path.join(home, '.workhub', 'relay.json'))).toBe(false)
      expect(existsSync(path.join(home, '.codex', 'config.toml'))).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(project, { recursive: true, force: true })
    }
  })

  it('默认 skills-only 只处理探测到的目标', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'workhub-skills-home-'))
    const project = mkdtempSync(path.join(tmpdir(), 'workhub-skills-proj-'))
    const emptyPath = mkdtempSync(path.join(tmpdir(), 'workhub-empty-path-'))
    try {
      const result = spawnSync(process.execPath, [SETUP, '--skills-only'], {
        cwd: REPO_ROOT,
        env: { ...process.env, PATH: emptyPath, WORKHUB_AGENT_HOME: home, WORKHUB_PROJECT_ROOT: project },
        encoding: 'utf8',
      })
      expect(result.status).toBe(0)
      expect(existsSync(path.join(project, '.agents'))).toBe(false)
      expect(existsSync(path.join(project, '.claude'))).toBe(false)
      expect(existsSync(path.join(project, '.opencode'))).toBe(false)
    } finally {
      rmSync(emptyPath, { recursive: true, force: true })
      rmSync(home, { recursive: true, force: true })
      rmSync(project, { recursive: true, force: true })
    }
  })

  it('自动探测识别 PATH 上的可执行文件和现有配置目录', () => {
    const sandbox = mkdtempSync(path.join(tmpdir(), 'workhub-skill-discovery-'))
    const home = path.join(sandbox, 'accounts')
    const project = path.join(sandbox, 'project')
    const bin = path.join(sandbox, 'bin')
    const ext = process.platform === 'win32' ? '.EXE' : ''
    mkdirSync(path.join(home, '.codex'), { recursive: true })
    mkdirSync(path.join(bin, 'workbuddy' + ext), { recursive: true })
    writeFileSync(path.join(bin, 'opencode' + ext), 'fixture', { mode: 0o755 })
    writeFileSync(path.join(bin, 'claude'), 'fixture', { mode: 0o644 })
    try {
      const result = spawnSync(process.execPath, [SETUP, '--skills-only'], {
        cwd: REPO_ROOT,
        env: { ...process.env, PATH: bin, WORKHUB_AGENT_HOME: home, WORKHUB_PROJECT_ROOT: project },
        encoding: 'utf8',
      })
      expect(result.status).toBe(0)
      for (const dir of ['.opencode', '.agents']) expect(existsSync(path.join(project, dir, 'skills', SKILL_NAME, 'SKILL.md'))).toBe(true)
      expect(existsSync(path.join(project, '.claude'))).toBe(false)
      expect(existsSync(path.join(project, '.workbuddy'))).toBe(false)
      expect(result.stderr).not.toContain('DEP0190')
    } finally { rmSync(sandbox, { recursive: true, force: true }) }
  })

  it('--skills-only 跳过指向项目外的 skills 符号链接', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'workhub-skills-home-'))
    const project = mkdtempSync(path.join(tmpdir(), 'workhub-skills-proj-'))
    const outside = mkdtempSync(path.join(tmpdir(), 'workhub-outside-skills-'))
    const outsideSkill = path.join(outside, 'workhub-bridge', 'SKILL.md')
    mkdirSync(path.dirname(outsideSkill), { recursive: true })
    writeFileSync(outsideSkill, '# 外部自定义技能\n')
    mkdirSync(path.join(project, '.agents'), { recursive: true })
    symlinkSync(outside, path.join(project, '.agents', 'skills'), 'dir')
    try {
      const result = runSkillsOnly(home, project, ['--only', 'codex', '--skills', 'full'])
      expect(result.status).toBe(0)
      expect(readFileSync(outsideSkill, 'utf8')).toBe('# 外部自定义技能\n')
    } finally {
      rmSync(outside, { recursive: true, force: true })
      rmSync(home, { recursive: true, force: true })
      rmSync(project, { recursive: true, force: true })
    }
  })

  it('元技能带合法 frontmatter（缺 frontmatter 的技能文件不会被任何工具加载）', async () => {
    const { renderMetaSkill } = await import('../../../scripts/agent-setup.mjs')
    const md = renderMetaSkill()
    expect(md.startsWith('---\n')).toBe(true)
    expect(md).toContain(`name: ${SKILL_NAME}`)
    expect(md).toMatch(/description: .+/)
  })
})

/* ============================ ④ 参数解析 ============================ */

describe('参数解析', () => {
  it('缺省值合理（默认 dry-run 关闭、技能粒度 meta）', () => {
    const o = parseArgs([])
    expect(o.dryRun).toBe(false)
    expect(o.uninstall).toBe(false)
    expect(o.skills).toBe('meta')
    expect(o.opencodeSchema).toBe('auto')
  })

  it('--only 逗号分隔且去空白', () => {
    expect(parseArgs(['--only', 'codex, hermes']).only).toEqual(['codex', 'hermes'])
  })

  it('取值的选项不会把下一个 flag 当成值', () => {
    const o = parseArgs(['--transport', '--dry-run'])
    expect(o.transport).toBe('')
    expect(o.dryRun).toBe(true)
  })

  /**
   * `npm run agent:setup --url …`（少了 `--`）时 npm 会把裸参数当自己的配置吃掉：
   * 真地址变成位置参数、`--url` 变成 `url=true`、`--dry-run` 变成 `dry_run=true`。
   * 危险的是后者 —— 「预览」会静默变成真写。这两条都必须能取回。
   */
  it('npm 转手的参数能取回，且布尔开关照样生效', () => {
    const o = parseArgs(['wss://x/relay'], { npm_config_url: 'true', npm_config_dry_run: 'true' })
    expect(o.url).toBe('wss://x/relay') // 位置参数里的地址
    expect(o.dryRun).toBe(true) // dry-run 没被吞
    expect(o.swallowedByNpm).toBe(true) // 要告警，不许静默采用
  })

  it('npm 的 `url=true` 占位不会被当成地址', () => {
    const o = parseArgs([], { npm_config_url: 'true' })
    expect(o.url).toBe('')
    expect(o.swallowedByNpm).toBe(false)
  })

  it('正常写法不报警（`-- --url …`）', () => {
    const o = parseArgs(['--url', 'wss://x/relay'], {})
    expect(o.url).toBe('wss://x/relay')
    expect(o.token).toBe('')
    expect(o.swallowedByNpm).toBe(false)
  })

  it('拒绝把长期 token 放在命令行参数中', () => {
    expect(() => parseArgs(['--url', 'wss://x/relay', '--token', 'secret'], {})).toThrow(/不接受命令行 token/)
  })

  it('--pair 是独立凭据主路径', () => {
    expect(parseArgs(['--url', 'wss://x/relay', '--pair'], {}).pair).toBe(true)
  })

  it('--login 可单独开启（设备授权模式，不需要预先有 token）', () => {
    const o = parseArgs(['--url', 'wss://team.example.com/relay', '--login'], {})
    expect(o.login).toBe(true)
    expect(o.token).toBe('')
  })

  it('设备授权的 HTTP 基址：ws→http、wss→https、去掉尾斜杠', () => {
    expect(httpBaseFromRelayUrl('wss://team.fpigeon.fun/relay')).toBe('https://team.fpigeon.fun/relay')
    expect(httpBaseFromRelayUrl('ws://127.0.0.1:9001/relay/')).toBe('http://127.0.0.1:9001/relay')
    expect(httpBaseFromRelayUrl('')).toBe('')
    const url = 'wss://site.example.test/relay/?catalog=full'
    expect(httpBaseFromRelayUrl(url)).toBe('https://site.example.test/relay')
    expect(siteFromCred({ url })).toBe('https://site.example.test')
  })
})

/* ============================ ⑤ 真实落盘：集成（临时 HOME） ============================ */

describe('集成：真实写入 / 幂等 / 回退（临时 HOME + 临时项目根）', () => {
  let home: string
  let proj: string

  const run = (extra: string[] = []) =>
    spawnSync(
      process.execPath,
      [SETUP, '--transport', 'local', '--port', '9001', ...extra],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, WORKHUB_AGENT_HOME: home, WORKHUB_RELAY_TOKEN: 'test-token-abcdefghijklmnop', WORKHUB_PROJECT_ROOT: proj },
        encoding: 'utf8',
      },
    )

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'workhub-home-'))
    proj = mkdtempSync(path.join(tmpdir(), 'workhub-proj-'))
    mkdirSync(path.join(home, '.codex'), { recursive: true })
    mkdirSync(path.join(home, '.hermes'), { recursive: true })
    mkdirSync(path.join(home, '.workbuddy'), { recursive: true })
    writeFileSync(path.join(proj, 'AGENTS.md'), '# 项目规则\n')
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
    rmSync(proj, { recursive: true, force: true })
  })

  it('写入后：Codex/Hermes 得到 MCP 条目，且用户已有的键都还在', () => {
    writeFileSync(
      path.join(home, '.codex', 'config.toml'),
      '[projects."/some/where"]\ntrust_level = "trusted"\n',
    )
    writeFileSync(
      path.join(home, '.hermes', 'config.yaml'),
      'model:\n  default: x\nmcp_servers:\n  user-server:\n    command: "user"\n',
    )

    const r = run(['--only', 'codex,hermes'])
    expect(r.status).toBe(0)

    const toml = readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')
    expect(toml).toContain(`[mcp_servers.${SERVER_NAME}]`)
    expect(toml).toContain('[projects."/some/where"]')
    expect(toml).toContain('trust_level = "trusted"')

    const yaml = readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8')
    expect(yaml).toContain(`  ${SERVER_NAME}:`)
    expect(yaml).toContain('user-server:') // 用户的服务器没被吞
    expect(yaml).toContain('model:\n  default: x')
  })

  it('幂等：第二次运行对同一批文件不再产生任何改动', () => {
    const files = ['.codex/config.toml', '.hermes/config.yaml', '.workbuddy/mcp.json']
    for (const f of files) writeFileSync(path.join(home, f), '')
    writeFileSync(path.join(home, '.hermes', 'config.yaml'), 'model:\n  default: x\n')

    expect(run(['--only', 'codex,hermes,workbuddy']).status).toBe(0)
    const snapshot = files.map((f) => readFileSync(path.join(home, f), 'utf8'))
    expect(run(['--only', 'codex,hermes,workbuddy']).status).toBe(0)
    const after = files.map((f) => readFileSync(path.join(home, f), 'utf8'))
    expect(after).toEqual(snapshot)
  })

  it('token 绝不出现在可入库的项目级配置里（只有凭据文件有）', () => {
    writeFileSync(path.join(home, '.workbuddy', 'mcp.json'), JSON.stringify({ mcpServers: {} }))
    expect(run(['--only', 'workbuddy,opencode']).status).toBe(0)

    const token = 'test-token-abcdefghijklmnop'
    const projectFiles = [path.join(proj, 'opencode.json')]
    for (const f of projectFiles) {
      if (existsSync(f)) expect(readFileSync(f, 'utf8')).not.toContain(token)
    }
    // 反向确认：凭据文件里确实写了（否则上面的断言可能只是因为什么都没写）
    expect(readFileSync(path.join(home, '.workhub', 'relay.json'), 'utf8')).toContain(token)
  })

  it('--dry-run 一个文件都不落盘', () => {
    writeFileSync(path.join(home, '.codex', 'config.toml'), '')
    const r = run(['--only', 'codex,hermes', '--dry-run'])
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('dry-run')
    expect(readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')).toBe('')
    expect(existsSync(path.join(home, '.hermes', 'config.yaml'))).toBe(false)
    expect(existsSync(path.join(home, '.workhub', 'relay.json'))).toBe(false)
  })

  it('--uninstall 摘干净我们写的，用户自己的条目留着', () => {
    writeFileSync(path.join(home, '.workbuddy', 'mcp.json'), JSON.stringify({ mcpServers: { mine: {} } }, null, 2))
    writeFileSync(path.join(home, '.hermes', 'config.yaml'), 'mcp_servers:\n  user-server:\n    command: "user"\n')
    // Codex 单独放一份用户内容：它的卸载曾经写错分支（走 upsert 把托管块**又写回去**，
    // 表面报成功、实际什么都没清），所以这里必须逐字断言区块真的消失了
    writeFileSync(path.join(home, '.codex', 'config.toml'), '[projects."/keep/me"]\ntrust_level = "trusted"\n')
    expect(run(['--only', 'workbuddy,codex,hermes,opencode']).status).toBe(0)
    expect(readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')).toContain(`[mcp_servers.${SERVER_NAME}]`)

    const r = run(['--only', 'workbuddy,codex,hermes,opencode', '--uninstall'])
    expect(r.status).toBe(0)

    const mcp = JSON.parse(readFileSync(path.join(home, '.workbuddy', 'mcp.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>
    }
    expect(mcp.mcpServers[SERVER_NAME]).toBeUndefined()
    expect(mcp.mcpServers.mine).toBeDefined()

    const yaml = readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8')
    expect(yaml).not.toContain(`  ${SERVER_NAME}:`)
    expect(yaml).toContain('user-server:')

    const toml = readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')
    expect(toml).not.toContain(SERVER_NAME)
    expect(toml).not.toContain('workhub-agent-setup')
    expect(toml).toContain('[projects."/keep/me"]')

    // opencode.json 当初是本脚本创建的空壳（只有 $schema），卸载后应整文件消失而不是留一个 `{}`
    expect(existsSync(path.join(proj, 'opencode.json'))).toBe(false)
    expect(existsSync(path.join(home, '.workhub', 'relay.json'))).toBe(false)
  })

  it('--uninstall 不误删用户自己写过的 opencode.json', () => {
    writeFileSync(
      path.join(proj, 'opencode.json'),
      JSON.stringify({ $schema: 'https://opencode.ai/config.json', model: 'anthropic/claude-sonnet-4-5' }, null, 2),
    )
    expect(run(['--only', 'opencode']).status).toBe(0)
    expect(run(['--only', 'opencode', '--uninstall']).status).toBe(0)

    const cfg = JSON.parse(readFileSync(path.join(proj, 'opencode.json'), 'utf8')) as Record<string, unknown>
    expect(cfg.model).toBe('anthropic/claude-sonnet-4-5')
    expect(JSON.stringify(cfg)).not.toContain(SERVER_NAME)
  })

  it('只卸载 Codex 时保留 Hermes 共用的 .agents/skills 目录', () => {
    expect(run(['--only', 'codex', '--skills', 'full']).status).toBe(0)
    const metaSkill = path.join(proj, '.agents', 'skills', 'workhub-bridge', 'SKILL.md')
    const toolSkill = path.join(proj, '.agents', 'skills', 'crm-deletecustomer', 'SKILL.md')
    expect(existsSync(metaSkill)).toBe(true)
    expect(existsSync(toolSkill)).toBe(true)

    expect(run(['--only', 'codex', '--skills', 'full', '--uninstall']).status).toBe(0)
    expect(existsSync(metaSkill)).toBe(true)
    expect(existsSync(toolSkill)).toBe(true)
    expect(existsSync(path.join(proj, '.agents', 'skills'))).toBe(true)
  })

  it('规则壳（Gemini）建了能删：卸载后不留空的 GEMINI.md，也不留 .bak', () => {
    // 强制目标：临时 HOME 里没有 ~/.gemini，靠 --only 走「强制写入」分支
    expect(run(['--only', 'gemini']).status).toBe(0)
    const geminiMd = path.join(proj, 'GEMINI.md')
    expect(readFileSync(geminiMd, 'utf8')).toContain('AGENTS.md')

    expect(run(['--only', 'gemini', '--uninstall']).status).toBe(0)
    // 托管块摘掉后什么都不剩 → 整个文件删掉（它当初就是本脚本创建的）
    expect(existsSync(geminiMd)).toBe(false)
    // 备份在卸载后已无意义，顺手清掉，不在用户 HOME / 仓库里留一地 .bak
    expect(existsSync(`${geminiMd}.bak-workhub-agent-setup`)).toBe(false)
  })

  it('普通安装器运行在默认 meta 模式下也清理已核验的退役习惯页', () => {
    const retiredFile = path.join(proj, '.claude', 'skills', 'habit-checkin', 'SKILL.md')
    const customFile = path.join(proj, '.claude', 'skills', 'custom-workflow', 'SKILL.md')
    mkdirSync(path.dirname(retiredFile), { recursive: true })
    mkdirSync(path.dirname(customFile), { recursive: true })
    writeFileSync(retiredFile, legacyRetiredHabitSkill())
    writeFileSync(customFile, '# 自定义工作流\n')

    const result = run(['--only', 'claude'])
    expect(result.status).toBe(0)
    expect(existsSync(retiredFile)).toBe(false)
    expect(readFileSync(customFile, 'utf8')).toBe('# 自定义工作流\n')
  })

  it('卸载时移除两份已核验的旧工具页并保留自定义技能', () => {
    const oldHighRiskFile = path.join(proj, '.claude', 'skills', 'crm-deletecustomer', 'SKILL.md')
    const oldRetiredFile = path.join(proj, '.claude', 'skills', 'habit-checkin', 'SKILL.md')
    const customFile = path.join(proj, '.claude', 'skills', 'custom-workflow', 'SKILL.md')
    mkdirSync(path.dirname(oldHighRiskFile), { recursive: true })
    mkdirSync(path.dirname(oldRetiredFile), { recursive: true })
    mkdirSync(path.dirname(customFile), { recursive: true })
    writeFileSync(oldHighRiskFile, legacyHighRiskSkill())
    writeFileSync(oldRetiredFile, legacyRetiredHabitSkill())
    writeFileSync(customFile, '# 我的技能\n')

    const result = run(['--only', 'claude', '--skills', 'full', '--uninstall'])
    expect(result.status).toBe(0)
    expect(existsSync(oldHighRiskFile)).toBe(false)
    expect(existsSync(oldRetiredFile)).toBe(false)
    expect(readFileSync(customFile, 'utf8')).toBe('# 我的技能\n')
  })

  it('规则壳不吞用户内容：已有 CLAUDE.md 时只追加托管块，卸载后用户内容留着', () => {
    const claudeMd = path.join(proj, 'CLAUDE.md')
    writeFileSync(claudeMd, '# 我自己的约定\n\n不要动这一段。\n')
    expect(run(['--only', 'claude']).status).toBe(0)
    expect(readFileSync(claudeMd, 'utf8')).toContain('我自己的约定')

    expect(run(['--only', 'claude', '--uninstall']).status).toBe(0)
    const after = readFileSync(claudeMd, 'utf8')
    expect(after).toContain('我自己的约定')
    expect(after).not.toContain('workhub-agent-setup')
  })

  it('缺少 AGENTS.md 时报错退出（规则单一事实源不在 = 接入等于没接）', () => {
    rmSync(path.join(proj, 'AGENTS.md'))
    writeFileSync(path.join(home, '.codex', 'config.toml'), '')
    const r = run(['--only', 'codex'])
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('AGENTS.md')
  })

  it('CodeBuddy 写用户级 mcp.json 且带 type: stdio（其文档示例的必需形状）', () => {
    expect(run(['--only', 'codebuddy']).status).toBe(0)
    const cfg = JSON.parse(readFileSync(path.join(home, '.codebuddy', 'mcp.json'), 'utf8')) as {
      mcpServers: Record<string, { type?: string; command?: string; args?: string[] }>
    }
    expect(cfg.mcpServers[SERVER_NAME]?.type).toBe('stdio')
    expect(cfg.mcpServers[SERVER_NAME]?.command).toBeTruthy()
    expect(cfg.mcpServers[SERVER_NAME]?.args?.length).toBe(1)

    expect(run(['--only', 'codebuddy', '--uninstall']).status).toBe(0)
    expect(existsSync(path.join(home, '.codebuddy', 'mcp.json'))).toBe(false)
  })

  it('--pair 在同一设备上按 credentialId 隔离凭据，第二个 --only 不覆盖第一个客户端', async () => {
    const tokenA = 'independent-token-A-never-print-this'
    const tokenB = 'independent-token-B-never-print-this'
    const receivedCodes: string[] = []
    const server = createServer((req, res) => {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (chunk) => { body += chunk })
      req.on('end', () => {
        const parsed = JSON.parse(body) as { code?: string }
        receivedCodes.push(String(parsed.code || ''))
        const paired = parsed.code === 'PAIR-CODE-A'
          ? { token: tokenA, credentialId: 'credA123', name: 'Codex laptop' }
          : { token: tokenB, credentialId: 'credB456', name: 'Hermes laptop' }
        res.setHeader('content-type', 'application/json')
        res.setHeader('cache-control', 'no-store')
        res.end(JSON.stringify(paired))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test relay did not bind a port')
    try {
      const pair = async (client: 'codex' | 'hermes', code: string) => {
        const child = spawn(
          process.execPath,
          [SETUP, '--url', `ws://127.0.0.1:${address.port}/relay`, '--pair', '--only', client, '--skills', 'none'],
          {
            cwd: REPO_ROOT,
            env: { ...process.env, WORKHUB_AGENT_HOME: home, WORKHUB_PROJECT_ROOT: proj },
            stdio: ['pipe', 'pipe', 'pipe'],
          },
        )
        let stdout = ''
        let stderr = ''
        child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
        child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
        const result = await new Promise<{ status: number | null }>((resolve, reject) => {
          child.once('error', reject)
          child.once('close', (status) => resolve({ status }))
          child.stdin.end(`${code}\n`)
        })
        return { ...result, output: stdout + stderr }
      }

      const first = await pair('codex', 'PAIR-CODE-A')
      expect(first.status).toBe(0)
      expect(first.output).not.toContain(tokenA)
      expect(first.output).not.toContain('PAIR-CODE-A')
      const credentialA = path.join(home, '.workhub', 'agents', 'credA123.json')
      expect(JSON.parse(readFileSync(credentialA, 'utf8')).token).toBe(tokenA)
      expect(statSync(credentialA).mode & 0o777).toBe(0o600)
      expect(statSync(path.join(home, '.workhub')).mode & 0o777).toBe(0o700)
      expect(statSync(path.dirname(credentialA)).mode & 0o777).toBe(0o700)
      const codex = readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')
      expect(codex).toContain(`WORKHUB_RELAY_CRED_FILE = "${credentialA}"`)
      expect(codex).not.toContain(tokenA)

      const second = await pair('hermes', 'PAIR-CODE-B')
      expect(second.status).toBe(0)
      expect(second.output).not.toContain(tokenB)
      expect(second.output).not.toContain('PAIR-CODE-B')
      const credentialB = path.join(home, '.workhub', 'agents', 'credB456.json')
      expect(JSON.parse(readFileSync(credentialA, 'utf8')).token).toBe(tokenA)
      expect(JSON.parse(readFileSync(credentialB, 'utf8')).token).toBe(tokenB)
      const codexAfterSecondPair = readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')
      expect(codexAfterSecondPair).toContain(`WORKHUB_RELAY_CRED_FILE = "${credentialA}"`)
      expect(codexAfterSecondPair).not.toContain(credentialB)
      const hermes = readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8')
      expect(hermes).toContain(`WORKHUB_RELAY_CRED_FILE: "${credentialB}"`)
      expect(hermes).not.toContain(tokenB)

      // 选中独立身份后，继承的旧共享 URL/token 不能让安装器重配时覆盖该文件。
      const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
      const credentialAHash = hash(credentialA)
      const reconfigureA = spawnSync(
        process.execPath,
        [SETUP, '--credential-id', 'credA123', '--only', 'codex', '--skills', 'none'],
        {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            WORKHUB_AGENT_HOME: home,
            WORKHUB_PROJECT_ROOT: proj,
            WORKHUB_RELAY_URL: 'ws://127.0.0.1:9/relay',
            WORKHUB_RELAY_TOKEN: 'legacy-shared-token-must-not-replace-A',
          },
          encoding: 'utf8',
        },
      )
      expect(reconfigureA.status).toBe(0)
      expect(hash(credentialA)).toBe(credentialAHash)
      expect(JSON.parse(readFileSync(credentialA, 'utf8'))).toEqual({
        url: `ws://127.0.0.1:${address.port}/relay`,
        token: tokenA,
        note: '由 npm run agent:setup 写入；token 轮换后请重跑本命令',
      })
      expect(reconfigureA.stdout + reconfigureA.stderr).not.toContain('legacy-shared-token-must-not-replace-A')
      expect(readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')).toContain(
        `WORKHUB_RELAY_CRED_FILE = "${credentialA}"`,
      )

      // 选择缺失/损坏的独立文件时，命令行 URL 与 legacy token 都不能兜底成功。
      for (const [id, fileContent] of [['missing123', null], ['broken123', '{not-json']] as const) {
        const badPath = path.join(home, '.workhub', 'agents', `${id}.json`)
        if (fileContent !== null) writeFileSync(badPath, fileContent)
        const selectedBad = spawnSync(
          process.execPath,
          [SETUP, '--credential-id', id, '--url', 'wss://wrong.example/relay', '--only', 'codex', '--skills', 'none'],
          {
            cwd: REPO_ROOT,
            env: {
              ...process.env,
              WORKHUB_AGENT_HOME: home,
              WORKHUB_PROJECT_ROOT: proj,
              WORKHUB_RELAY_TOKEN: 'legacy-shared-token-must-not-rescue-selected-file',
            },
            encoding: 'utf8',
          },
        )
        expect(selectedBad.status).not.toBe(0)
        expect(selectedBad.stdout + selectedBad.stderr).toContain('不会回退到共享环境变量')
        expect(selectedBad.stdout + selectedBad.stderr).not.toContain('legacy-shared-token-must-not-rescue-selected-file')
      }
      expect(receivedCodes).toEqual(['PAIR-CODE-A', 'PAIR-CODE-B'])
      expect(existsSync(path.join(home, '.workhub', 'relay.json'))).toBe(false)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  /**
   * 「一条指令」的取值标准：**整段复制给任意 Agent 也不算泄密，且不依赖本机**。
   * 三条都必须锁住：无长期 token（只有一次性码）、无本机路径、不写任何文件。
   */
  it('--print-prompt 输出由后台签发配对码的说明，不生成共享配对码或长期凭据', () => {
    const r = run(['--print-prompt'])
    expect(r.status).toBe(0)
    // 长期 token 绝不出现
    expect(r.stdout).not.toContain('test-token-abcdefghijklmnop')
    // 连的是服务器端点，不是本机 shim
    expect(r.stdout).toContain('/relay/mcp')
    expect(r.stdout).toContain('--pair')
    expect(r.stdout).not.toContain('/relay/pair/new')
    // 不再出现仓库路径（上一版就是因为这个被判定为「让它连本地」）
    expect(r.stdout).not.toContain(REPO_ROOT)
    // 只打印，不落盘
    expect(existsSync(path.join(home, '.workhub', 'relay.json'))).toBe(false)
    expect(existsSync(path.join(home, '.codebuddy', 'mcp.json'))).toBe(false)
  })

  it('目标表里每个目标的 MCP 落点格式都被实现覆盖（防止加了 target 忘了写 writer）', () => {
    const formats = new Set(['codex-toml', 'hermes-yaml', 'opencode-json'])
    for (const t of TARGETS) {
      expect(Boolean(t.mcp.format) || typeof t.mcp.write === 'function').toBe(true)
      if (t.mcp.format) expect(formats.has(t.mcp.format)).toBe(true)
      // 相对路径必须落在项目根下，绝对路径必须是家目录下（防止误写 cwd）
      if (path.isAbsolute(t.mcp.path)) expect(t.mcp.path.startsWith('~/')).toBe(true)
    }
  })
})
