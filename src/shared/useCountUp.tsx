import { useEffect, useRef, useState } from 'react'
import { isMotionOff } from './usePresence'

/**
 * 数字滚动（count-up）。
 *
 * ## 解决什么问题
 * 首页「笔记字数」这类统计值是**冷启动时才出现**的大数字：异步查询返回前显示「—」，
 * 返回瞬间直接跳成最终值。数字本身没变，但视觉上「跳了一下」，而且用户无法从
 * 这次跳变里读出「它是从哪涨到哪的」。滚动把这次跳变变成一段可读的过渡。
 *
 * ## 为什么只在**首次**滚动
 * 数值后续变化（新增一篇笔记）若也滚动，会让用户每次编辑都看到数字乱跳，
 * 且与「列表多一行」这类真实反馈抢注意力。故：mount 后的第一次取值播一次，
 * 之后一律直接显示最新值。
 *
 * ## 降级（两条都必须立即到位，不能等）
 * - `prefers-reduced-motion: reduce` / `<html data-motion="off">` → 直接显示最终值。
 *   与 `usePresence` / `useRowExit` 共用 `isMotionOff()` —— 降级判定全仓只此一处实现，
 *   否则迟早出现「弹层不动了、数字还在滚」这类不一致。
 * - 测试环境（jsdom 不跑样式引擎、`requestAnimationFrame` 不可靠）→ 同步显示最终值，
 *   保证既有的「读到多少字」类断言不会因为帧时序而红。
 *
 * ## 为什么用 rAF 而不是 CSS 动画
 * 数字滚动的中间值必须逐帧改文本内容，CSS 做不到（`counter()` 无法做带千分位的
 * 自定义格式）。rAF 只改 `textContent`，不触发布局属性动画，符合
 * DESIGN.md「只动 transform / opacity」的纪律 —— 文本变化本身不是布局动画。
 *
 * @param value    目标数值
 * @param duration 滚动时长 ms；缺省取 500ms（对齐 --motion-duration-slower 档）
 * @param format   格式化函数；缺省按 zh-CN 千分位
 */
export function useCountUp(
  value: number,
  duration = 500,
  format: (n: number) => string = (n) => Math.round(n).toLocaleString('zh-CN'),
): string {
  // 最终显示值。降级 / 测试环境 / 后续更新都直接落这里，不经过滚动。
  const [text, setText] = useState(() => format(value))
  /** 是否已经播过首次滚动 —— 播过之后就不再滚 */
  const played = useRef(false)
  /** 首次渲染时的目标值：滚动终点必须固定，否则动画中途目标变了会跳帧 */
  const target = useRef(value)

  useEffect(() => {
    // 后续取值变化：直接显示，不再滚动（见「为什么只在首次滚动」）
    if (played.current) {
      setText(format(value))
      return
    }
    played.current = true

    // 降级 / 无 rAF（jsdom）：同步显示最终值
    if (
      isMotionOff() ||
      duration <= 0 ||
      typeof window === 'undefined' ||
      typeof window.requestAnimationFrame !== 'function'
    ) {
      setText(format(value))
      return
    }

    const to = target.current
    // 从 0 滚到目标值；目标为 0 时直接落定，避免「滚了个寂寞」
    if (to === 0) {
      setText(format(0))
      return
    }

    let raf = 0
    let alive = true
    const start = performance.now()
    const tick = (now: number) => {
      if (!alive) return
      // ease-out：先快后慢，收尾处停得住 —— 线性滚动在终点会有突兀的急停
      const t = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - t, 3)
      setText(format(to * eased))
      if (t < 1) raf = window.requestAnimationFrame(tick)
      else setText(format(to))
    }
    raf = window.requestAnimationFrame(tick)

    return () => {
      alive = false
      window.cancelAnimationFrame(raf)
    }
    // ⚠️ 依赖刻意只有 value 与 duration：format 若每次渲染都是新函数会重启 effect、
    // 把已播完的滚动重播一遍。调用方应传模块级常量或 useCallback。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, duration])

  return text
}

/**
 * 数字滚动的展示组件。
 *
 * `tabular-nums` 是必需的：滚动过程中每一位宽度都在变，没有等宽数字的话
 * 整行会左右抖动（这也是所有数字展示位都该带它的原因）。
 */
export function AnimatedNumber({
  value,
  duration,
  format,
  className = '',
}: {
  value: number
  duration?: number
  format?: (n: number) => string
  className?: string
}) {
  const text = useCountUp(value, duration, format)
  return <span className={`tabular-nums ${className}`}>{text}</span>
}
