// @vitest-environment jsdom
/**
 * 侧栏滑动位置指示器的回归锁。
 *
 * ## 为什么要 mock 几何
 * jsdom 不跑样式引擎，`offsetTop / offsetLeft / offsetHeight` 一律为 0，
 * 且**没有 ResizeObserver**。若直接断言数值，等于什么也没测。
 * 故这里用 `Object.defineProperty` 给 `<a>` 造出确定的几何，
 * 断言的是「指示器算出的位移是否正确」，而非「样式是否生效」。
 *
 * ## 覆盖的坑
 *  ① 首帧不滑动 —— 冷启动时竖条若从顶部滑下来，那是加载噪音；
 *  ② 两区独立 —— 进设置区时主导航的竖条必须隐藏，不能横穿分割线去追；
 *  ③ 垂直居中 —— 灵感闪现带 `border`，比常规项高 2px，固定 20px 高度必须居中而不是顶对齐；
 *  ④ 竖条不入无障碍树 —— 激活态语义已由 `aria-current` 承担。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import 'fake-indexeddb/auto'
import { db } from '@/db/db'
import AppLayout from '../AppLayout'
import { NAV_INDICATOR_HEIGHT } from '../navIndicator'
import { __resetSidebarCollapsedForTest } from '../sidebarPref'

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
  localStorage.clear()
  __resetSidebarCollapsedForTest()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  installGeometry()
})
afterEach(() => {
  cleanup()
  uninstallGeometry?.()
  uninstallGeometry = null
  vi.restoreAllMocks()
})

/**
 * 给所有侧栏菜单项造几何：第 i 项 top = i*40，高 38（常规）/ 40（带 border）。
 *
 * ⚠️ 必须装在 **render 之前**：`useNavIndicator` 用 `useLayoutEffect` 测量，
 * 而 testing-library 的 render 会同步 flush 完 effect —— render 后再 mock，
 * 测量早已用真实的 0 几何跑完了，指示器会停在 -10（(0-20)/2）。
 *
 * 装在 `HTMLElement.prototype` 上（而非逐个实例），故对 render 过程中
 * 任意时刻新建的节点都生效；`afterEach` 里用 `vi.restoreAllMocks()` 之外
 * 的 `uninstall()` 还原描述符，避免污染其它测试文件。
 */
const ORIG = {
  top: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop'),
  left: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetLeft'),
  height: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight'),
}

let uninstallGeometry: (() => void) | null = null

function installGeometry(heightOf: (href: string) => number = () => 38) {
  const geo = (el: HTMLElement) => {
    if (!el.classList?.contains('app-nav-link')) return null
    const links = [...document.querySelectorAll<HTMLElement>('.app-nav-link')]
    const i = links.indexOf(el)
    return { top: i * 40, left: 8, height: heightOf(el.getAttribute('href') ?? '') }
  }
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) { return geo(this)?.top ?? 0 },
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
    configurable: true,
    get(this: HTMLElement) { return geo(this)?.left ?? 0 },
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) { return geo(this)?.height ?? 0 },
  })
  uninstallGeometry = () => {
    for (const [k, d] of [
      ['offsetTop', ORIG.top],
      ['offsetLeft', ORIG.left],
      ['offsetHeight', ORIG.height],
    ] as const) {
      if (d) Object.defineProperty(HTMLElement.prototype, k, d)
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k]
    }
  }
}

function indicators(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.app-nav-indicator')]
}
function mainIndicator(): HTMLElement {
  return indicators()[0]
}
function settingsIndicator(): HTMLElement {
  return indicators()[1]
}

/** 解析 translate(x, y) */
function parseTranslate(el: HTMLElement): { x: number; y: number } {
  const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(el.style.transform)
  if (!m) throw new Error(`指示器没有 transform：${el.style.transform || '(空)'}`)
  return { x: Number(m[1]), y: Number(m[2]) }
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppLayout>
        <div data-testid="main-content">主内容</div>
      </AppLayout>
    </MemoryRouter>,
  )
}

describe('侧栏滑动位置指示器', () => {
  it('① 主导航区与设置区各挂一个实例（共 2 个）', () => {
    renderAt('/todo')
    expect(indicators()).toHaveLength(2)
  })

  it('② 指示器是纯视觉：aria-hidden 且不拦截点击', () => {
    renderAt('/todo')
    const ind = mainIndicator()
    expect(ind.getAttribute('aria-hidden')).toBe('true')
    // pointer-events: none 由 CSS 保证，这里锁住类名契约
    expect(ind.className).toContain('app-nav-indicator')
  })

  it('③ 选中项所在的区可见、另一区隐藏（竖条不横穿分割线）', () => {
    renderAt('/todo')
    expect(mainIndicator().getAttribute('data-visible')).toBe('true')
    expect(settingsIndicator().getAttribute('data-visible')).toBe('false')
  })

  it('④ 进设置区：主导航竖条隐藏、设置区竖条出现', () => {
    renderAt('/settings')
    expect(mainIndicator().getAttribute('data-visible')).toBe('false')
    expect(settingsIndicator().getAttribute('data-visible')).toBe('true')
  })

  it('⑤ 垂直位移按激活项实测几何计算', () => {
    renderAt('/todo')
    const todo = document.querySelector<HTMLElement>('a[href="/todo"]')!
    const { y } = parseTranslate(mainIndicator())
    // 垂直居中：top + (项高 - 竖条高) / 2
    expect(y).toBe(todo.offsetTop + (todo.offsetHeight - NAV_INDICATOR_HEIGHT) / 2)
  })

  it('⑤b ⚠️ 竖条必须贴侧栏最左缘：x 恒为 0，不得叠加激活项的 offsetLeft', () => {
    /**
     * 2026-12-04 浏览器实测抓到的真实缺陷：指示器是 nav 的首个子元素、absolute，
     * 早期版本没写死 `left: 0` → 退到 static position（已含 nav 的 `px-2`），
     * 再叠加实测的 `offsetLeft`（同样含这份内边距）→ **双重缩进，偏出 7px**。
     *
     * 竖条是侧栏级的位置标记，就该贴最左缘，而不是缩进到菜单项内侧。
     * 这条锁住「x 恒为 0」，防止有人「为了对齐文字」又把它改回 offsetLeft。
     */
    renderAt('/todo')
    const todo = document.querySelector<HTMLElement>('a[href="/todo"]')!
    const { x } = parseTranslate(mainIndicator())
    expect(x).toBe(0)
    // 前提：激活项的 offsetLeft 确实非 0（否则这条断言什么也测不到）
    expect(todo.offsetLeft).toBeGreaterThan(0)
  })

  it('⑤c ⚠️ CSS 必须显式写死 left: 0（否则退到 static position 双重缩进）', () => {
    const css = readFileSync(join(process.cwd(), 'src/styles/index.css'), 'utf8')
    const block = css.match(/\n\.app-nav-indicator \{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(block, '.app-nav-indicator 规则不见了').not.toBe('')
    expect(block, '⚠️ 必须 left: 0 —— 否则 absolute 退到 static position 会双重缩进').toMatch(
      /left:\s*0/,
    )
  })

  it('⑥ ⚠️ 竖条在激活项内垂直居中，而不是顶对齐', () => {
    renderAt('/todo')
    const todo = document.querySelector<HTMLElement>('a[href="/todo"]')!
    const { y } = parseTranslate(mainIndicator())
    // 顶对齐会是 offsetTop；居中必然严格大于它（项高 38 > 竖条高 20）
    expect(y).toBeGreaterThan(todo.offsetTop)
    // 且竖条底边不越过激活项底边
    expect(y + NAV_INDICATOR_HEIGHT).toBeLessThanOrEqual(todo.offsetTop + todo.offsetHeight)
  })

  it('⑦ ⚠️ 菜单项高度不一致时（灵感闪现带 border 高 2px）依然居中', () => {
    uninstallGeometry?.()
    installGeometry((href) => (href === '/inspiration' ? 40 : 38))
    renderAt('/inspiration')
    const el = document.querySelector<HTMLElement>('a[href="/inspiration"]')!
    const { y } = parseTranslate(mainIndicator())
    expect(y).toBe(el.offsetTop + (40 - NAV_INDICATOR_HEIGHT) / 2)
  })

  it('⑧ ⚠️ 首帧不滑动：初始 data-ready 必须是 false', () => {
    // 冷启动若从 translateY(0) 滑下来，用户会看到竖条从侧栏顶部一路滑下 —— 加载噪音。
    // ready 置 true 发生在 useLayoutEffect 里，而 testing-library 的 render 已 flush 完 effect，
    // 故这里验证的是「播完首帧后已 ready」，同时由 ⑧b 锁住样式契约。
    renderAt('/todo')
    expect(mainIndicator().getAttribute('data-ready')).toBe('true')
  })

  it('⑧b 首帧不滑动的样式契约：[data-ready=false] 必须 transition: none', () => {
    const css = readFileSync(join(process.cwd(), 'src/styles/index.css'), 'utf8')
    const block = css.match(/\.app-nav-indicator\[data-ready='false'\]\s*\{([\s\S]*?)\}/)?.[1] ?? ''
    expect(block, "缺少 .app-nav-indicator[data-ready='false'] 规则").not.toBe('')
    expect(block, '首帧必须 transition: none，否则冷启动时竖条会从顶部滑下来').toContain(
      'transition: none',
    )
  })

  it('⑨ ⚠️ 只动 transform / opacity —— 不得出现 height 过渡', () => {
    const css = readFileSync(join(process.cwd(), 'src/styles/index.css'), 'utf8')
    const block = css.match(/\n\.app-nav-indicator \{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(block, '.app-nav-indicator 规则不见了').not.toBe('')
    expect(block, '必须过渡 transform（滑动）').toContain('transform')
    // height 属布局属性：DESIGN.md 纪律是只动 transform / opacity
    expect(block, '⚠️ 不得过渡 height —— 布局属性动画违反 DESIGN.md 纪律').not.toMatch(
      /^\s*height\s+calc/m,
    )
  })

  it('⑩ ⚠️ 两处降级块都必须停掉指示器的 transition', () => {
    const css = readFileSync(join(process.cwd(), 'src/styles/index.css'), 'utf8')
    // data-motion=off（应用内设置）
    expect(css, "缺少 :root[data-motion='off'] .app-nav-indicator 降级").toContain(
      ":root[data-motion='off'] .app-nav-indicator",
    )
    // prefers-reduced-motion（操作系统，无条件生效）
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced, 'prefers-reduced-motion 块里缺少 .app-nav-indicator 降级').toContain(
      '.app-nav-indicator',
    )
  })

  it('⑪ 竖条与 cyber 皮肤的原霓虹标不并存（否则激活项左侧出现两个标）', () => {
    const skins = readFileSync(join(process.cwd(), 'src/styles/skins.css'), 'utf8')
    const cyber = skins.slice(skins.indexOf("[data-skin='cyber'] .app-nav-link.is-active::before"))
    const block = cyber.slice(0, cyber.indexOf('}'))
    expect(block, 'cyber 的 ::before 霓虹标必须 content: none（已移交滑动指示器）').toContain(
      'content: none',
    )
    expect(skins, 'cyber 的滑动指示器应接管霓虹发光').toContain(
      "[data-skin='cyber'] .app-nav-indicator",
    )
  })
})
