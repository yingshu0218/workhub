import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

/**
 * 侧栏导航的「滑动位置指示器」（左侧竖条）。
 *
 * ## 为什么是竖条，而不是原型的「背景滑块」
 * 原型里指示器是一块跟着选中项滑动的底色（`.nav-indicator` 铺满菜单项宽度）。
 * 直接搬进本仓库会**叠成两层底色** —— 侧栏的激活态底色是刻意分成三套的：
 *   · 工作台   `bg-primary text-on-primary ring-1 ring-primary shadow`
 *   · 灵感闪现 `border border-primary bg-gradient-to-r from-primary to-primary-hover`
 *   · 其余项   `bg-primary-fixed text-primary`
 * 且四套皮肤（pixel / cyber / cartoon / glass）各自接管 `.app-nav-link.is-active`
 * 的圆角 / 描边 / 硬投影。滑块底色与它们叠加会出现「底色上又盖一层底色」、
 * 渐变被盖掉、硬投影失去参照物。
 *
 * 竖条只回答「当前在哪个菜单」，**不参与底色与形态**，因此与三套激活态、
 * 四套皮肤全部正交 —— 底色仍由各菜单项自己负责，指示器只负责「从哪滑到哪」。
 *
 * ## 为什么高度固定 20px、只动 transform
 * `DESIGN.md` 的硬纪律是「只动 transform / opacity」。菜单项高度并非处处相同
 * （灵感闪现带 `border`，比常规项高 2px），若让竖条跟着菜单项高度走，就得过渡
 * `height` —— 那是一条布局属性动画。竖条本身只有 3px 宽，取固定高度并在
 * 激活项内垂直居中，观感与「跟着高度走」几乎无差别，却省掉整条布局动画。
 * 故本组件**只有 `transform` 与 `opacity` 两条过渡**。
 *
 * ## 为什么首帧不滑动
 * 冷启动时指示器若从 `translateY(0)` 滑到激活项位置，用户会看到一条竖条
 * 从侧栏顶部一路滑下来 —— 那是「加载过程的噪音」，不是状态变化的表达。
 * 故首帧 `data-ready="false"`（transition: none）直接落位，`ready` 之后
 * 的路径切换才滑动。
 *
 * ## 为什么需要 ResizeObserver
 * 菜单项几何会被三类事情改变，且都不经过 pathname：侧栏伸缩（232 ↔ 56）、
 * 悬停临时浮出、以及字体加载完成。仅靠 `[pathname]` 重测会漏掉后两者，
 * 表现为「收起侧栏后竖条停在旧位置」。
 */
export const NAV_INDICATOR_HEIGHT = 20

/** 定位用的激活项选择器：与 AppLayout 写入的类名一一对应 */
const ACTIVE_SELECTOR = '.app-nav-link.is-active'

export interface NavIndicatorState {
  /** 挂到 <nav> 上：既是定位参照（需配 `relative`），也是测量范围 */
  containerRef: React.RefObject<HTMLElement>
  /** 竖条当前的 translate 位移（px）；null = 该 nav 内没有激活项 */
  offset: { x: number; y: number } | null
  /** 是否已过首帧（首帧不滑动，见「为什么首帧不滑动」） */
  ready: boolean
}

/**
 * @param pathname 当前路径 —— 激活项变了就要重测
 */
export function useNavIndicator(pathname: string): NavIndicatorState {
  const containerRef = useRef<HTMLElement>(null)
  const [offset, setOffset] = useState<{ x: number; y: number } | null>(null)
  const [ready, setReady] = useState(false)

  const measure = useCallback(() => {
    const box = containerRef.current
    if (!box) return
    const active = box.querySelector<HTMLElement>(ACTIVE_SELECTOR)
    if (!active) {
      // 该 nav 内没有激活项（如进 /settings 时主导航区）：隐藏竖条
      setOffset(null)
      return
    }
    // offsetTop / offsetLeft 相对最近的 positioned ancestor —— nav 加了 `relative`，
    // 故正是所需坐标系。
    //
    // ⚠️ x 刻意**不取 offsetLeft**：它是「激活项左缘」，已含 nav 的 `px-2`；
    // 而指示器自身是 nav 的首个子元素、absolute 且 CSS 已写死 `left: 0`，
    // 两者叠加会双重缩进（实测偏出 7px）。竖条作为**侧栏级**位置标记，
    // 就该贴侧栏最左缘，故 x 恒为 0、只有 y 是实测值。
    setOffset({
      x: 0,
      y: active.offsetTop + (active.offsetHeight - NAV_INDICATOR_HEIGHT) / 2,
    })
  }, [])

  // useLayoutEffect 而非 useEffect：测量必须在浏览器绘制前完成，
  // 否则首帧会先用旧位置画一次再跳到新位置（肉眼可见的闪一下）。
  useLayoutEffect(() => {
    measure()
    setReady(true)
  }, [measure, pathname])

  useEffect(() => {
    const box = containerRef.current
    // jsdom 没有 ResizeObserver —— 跳过即可，测试里靠 mock 几何直接断言
    if (!box || typeof ResizeObserver !== 'function') return
    const ro = new ResizeObserver(() => measure())
    ro.observe(box)
    // 逐个观察菜单项：容器尺寸不变但某一项高度变了（字体加载完成）也要跟
    box.querySelectorAll(ACTIVE_SELECTOR.replace('.is-active', '')).forEach((el) => ro.observe(el))
    return () => ro.disconnect()
  }, [measure, pathname])

  return { containerRef, offset, ready }
}

/**
 * 指示器本体。渲染在 <nav> 内的首位 —— absolute 定位不占流，
 * 放在前面可保证它在菜单项之下（不遮挡文字与图标）。
 *
 * `aria-hidden`：它纯粹是视觉冗余，激活态语义已由菜单项的 `is-active` 与
 * NavLink 的 `aria-current` 承担，不该再进无障碍树。
 */
export function NavIndicator({
  offset,
  ready,
}: {
  offset: { x: number; y: number } | null
  ready: boolean
}) {
  return (
    <span
      aria-hidden="true"
      className="app-nav-indicator"
      data-ready={ready ? 'true' : 'false'}
      data-visible={offset === null ? 'false' : 'true'}
      style={
        offset === null
          ? undefined
          : { transform: `translate(${offset.x}px, ${offset.y}px)` }
      }
    />
  )
}
