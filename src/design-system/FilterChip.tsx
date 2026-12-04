import type { CSSProperties, ReactNode } from 'react'

/**
 * 财务中心的账本筛选使用固定尺寸的 `filled`，以保留原账本行样式。
 * `outline` 提供普通及紧凑尺寸。可用 `style` 传入调用方的动态色值。
 */
const SIZES = {
  md: 'px-3 py-1.5 text-[0.9286rem]',
  sm: 'px-2.5 py-0.5 text-[0.7857rem]',
} as const

/** `filled` 的尺寸写死：它就是账本行的原始值，不接受 `size` 覆盖 */
const FILLED_SIZE = 'px-3 py-1 text-[0.8571rem] font-medium transition-colors'

export function FilterChip({
  active,
  onClick,
  children,
  size = 'md',
  variant = 'outline',
  className = '',
  style,
}: {
  active: boolean
  onClick: () => void
  children: ReactNode
  size?: keyof typeof SIZES
  /** `outline`（筛选项）| `filled`（账本行实心 chip，尺寸固定） */
  variant?: 'outline' | 'filled'
  /** 附加布局类（如横滑行的 `inline-flex items-center gap-1`） */
  className?: string
  /** 内联样式（动态档位色） */
  style?: CSSProperties
}) {
  const baseCls =
    variant === 'filled' ? FILLED_SIZE : `border ${SIZES[size]} transition-colors`
  const stateCls =
    variant === 'filled'
      ? active
        ? 'bg-primary text-on-primary'
        : 'bg-surface-container-high text-on-surface-variant'
      : active
        ? 'border-primary bg-primary-fixed font-medium text-primary'
        : 'border-outline-variant/60 text-on-surface-variant hover:text-on-surface'

  return (
    <button
      type="button"
      onClick={onClick}
      style={style}
      className={`shrink-0 whitespace-nowrap rounded-full ${baseCls} ${stateCls} ${className}`}
    >
      {children}
    </button>
  )
}
