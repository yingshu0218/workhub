// @vitest-environment jsdom
/**
 * 数字滚动的行为锁。
 *
 * 关键要锁的是**降级与测试环境必须同步到位**：若滚动依赖 rAF 或定时器，
 * 既有的「读到多少字」类断言会因为帧时序随机红；而无障碍用户会看到数字乱滚。
 * 这里每条用例都对应一个真实约束，不是「测一下 happy path」。
 */
import { cleanup, render, screen, act } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AnimatedNumber, useCountUp } from '../useCountUp'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('useCountUp', () => {
  it('jsdom 下同步显示最终值（不依赖帧时序，断言可确定）', () => {
    // jsdom 的 rAF 存在但不可靠；本实现必须对「无可靠 rAF」保守处理。
    // 无论走哪条分支，首次渲染后立即读到最终值。
    function Probe({ value }: { value: number }) {
      return <span data-testid="v">{useCountUp(value)}</span>
    }
    render(<Probe value={12345} />)
    expect(screen.getByTestId('v').textContent).toBe('12,345')
  })

  it('目标为 0 时直接落定，不播无意义的滚动', () => {
    function Probe() {
      return <span data-testid="v">{useCountUp(0)}</span>
    }
    render(<Probe />)
    expect(screen.getByTestId('v').textContent).toBe('0')
  })

  it('后续取值变化直接显示最新值，不重播滚动', () => {
    function Probe({ value }: { value: number }) {
      return <span data-testid="v">{useCountUp(value)}</span>
    }
    const { rerender } = render(<Probe value={100} />)
    expect(screen.getByTestId('v').textContent).toBe('100')
    rerender(<Probe value={250} />)
    // 直接是最终值，而不是某个中间值
    expect(screen.getByTestId('v').textContent).toBe('250')
  })

  it('duration <= 0 视为降级：同步显示最终值', () => {
    function Probe() {
      return <span data-testid="v">{useCountUp(999, 0)}</span>
    }
    render(<Probe />)
    expect(screen.getByTestId('v').textContent).toBe('999')
  })

  it('data-motion=off 下同步显示最终值（应用内降级）', () => {
    document.documentElement.dataset.motion = 'off'
    function Probe() {
      return <span data-testid="v">{useCountUp(4321)}</span>
    }
    render(<Probe />)
    expect(screen.getByTestId('v').textContent).toBe('4,321')
    delete document.documentElement.dataset.motion
  })

  it('系统 prefers-reduced-motion 下同步显示最终值（无障碍硬降级）', () => {
    const original = window.matchMedia
    // jsdom 默认没有 matchMedia；这里装一个「命中 reduce」的版本
    window.matchMedia = ((q: string) => ({
      matches: q.includes('reduce'),
      media: q,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia

    function Probe() {
      return <span data-testid="v">{useCountUp(777)}</span>
    }
    render(<Probe />)
    expect(screen.getByTestId('v').textContent).toBe('777')

    window.matchMedia = original
  })

  it('自定义 format 生效（金额等非千分位口径）', () => {
    const yuan = (n: number) => `¥${Math.round(n).toLocaleString('zh-CN')}`
    function Probe() {
      return <span data-testid="v">{useCountUp(120000, 500, yuan)}</span>
    }
    render(<Probe />)
    expect(screen.getByTestId('v').textContent).toBe('¥120,000')
  })

  it('rAF 可用时仍会滚动到精确的最终值（不因浮点累积停在中间）', async () => {
    // 手动驱动 rAF，验证终点精确
    const frames: FrameRequestCallback[] = []
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        frames.push(cb)
        return frames.length
      })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    vi.spyOn(performance, 'now').mockReturnValue(0)

    function Probe() {
      return <span data-testid="v">{useCountUp(500, 100)}</span>
    }
    render(<Probe />)
    expect(frames.length).toBeGreaterThan(0)

    // 推进到远超 duration 的时刻
    for (const cb of [...frames]) cb(1000)
    await act(async () => {})
    expect(screen.getByTestId('v').textContent).toBe('500')

    rafSpy.mockRestore()
  })
})

describe('AnimatedNumber', () => {
  it('默认带 tabular-nums（滚动中数字等宽，避免整行左右抖动）', () => {
    render(<AnimatedNumber value={1000} />)
    const el = screen.getByText('1,000')
    expect(el.className).toContain('tabular-nums')
  })

  it('透传 className 并保留 tabular-nums', () => {
    render(<AnimatedNumber value={42} className="text-primary font-bold" />)
    const el = screen.getByText('42')
    expect(el.className).toContain('tabular-nums')
    expect(el.className).toContain('text-primary')
    expect(el.className).toContain('font-bold')
  })
})
