import { Icon } from '@/design-system/Icon'
import { Avatar, Chip } from '@/design-system/ui'
import type { Customer } from '@/db/types'
import { staggerStyle } from '@/shared/stagger'
import { fmtRelative } from './shared'
import type { ContactHeat } from './contactHeat'

export function CustomerRow({
  customer: c,
  heat,
  onOpen,
  index,
}: {
  customer: Customer
  heat?: ContactHeat
  onOpen: () => void
  /** 列表序号：仅用于错峰入场延迟（可选，不传则不参与错峰） */
  index?: number
}) {
  return (
    <div
      onClick={onOpen}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-nexus-customer', c.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      title="拖动到左侧分组可加入该分组（按分组规则补齐标签）"
      /* 错峰入场挂在行根：桌面 Card 用 `divide-y` 做分隔线、依赖直接子元素，
         故**不能**在外面包一层 div。 */
      style={staggerStyle(index)}
      className="anim-list-item group flex cursor-pointer items-center gap-4 px-2 py-3.5 transition-colors hover:bg-surface-hover-low"
    >
      <Avatar name={c.preferredName || c.name} size={40} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-[1rem] font-semibold">{c.preferredName || c.name}</span>
        </div>
        <div className="mt-0.5 truncate text-[0.8571rem] text-on-surface-variant">
          {c.company || '—'}
          {c.title ? ` · ${c.title}` : ''}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {(c.tags ?? []).map((t) => (
            <Chip key={t} tone="gray">
              #{t}
            </Chip>
          ))}
        </div>
      </div>
      {heat ? (
        <div className="hidden w-32 shrink-0 text-right text-[0.8571rem] md:block">
          <div className="text-on-surface-variant">热度</div>
          <div className="font-medium">{heat.eventCount} 条事件 · {heat.tagCount} 枚标签</div>
        </div>
      ) : null}
      <div className="hidden w-28 shrink-0 text-right lg:block">
        <div className="text-[0.8571rem] text-on-surface-variant">最近联系</div>
        <div className="text-[0.8571rem] font-medium">{fmtRelative(c.lastContactAt)}</div>
      </div>
      <Icon
        name="chevron_right"
        className="text-[1.2857rem] text-outline opacity-0 transition-opacity group-hover:opacity-100"
      />
    </div>
  )
}

/** 窄屏把热度放进主列，留出最近联系时间的位置。 */
export function CustomerCard({
  customer: c,
  heat,
  onOpen,
  index,
}: {
  customer: Customer
  heat?: ContactHeat
  onOpen: () => void
  /** 列表序号：仅用于错峰入场延迟（可选，不传则不参与错峰） */
  index?: number
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      style={staggerStyle(index)}
      /* 仍挂 .card 而不是自己拼 border/bg：皮肤层（skins.css）按 `.card` 改圆角/描边/阴影，
         自己拼一份就会在换皮肤时变成唯一不长皮肤的那张卡。 */
      className="anim-list-item card flex w-full cursor-pointer items-center gap-3 p-3 text-left"
    >
      <Avatar name={c.preferredName || c.name} size={40} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 truncate text-[1rem] font-semibold">
            {c.preferredName || c.name}
          </span>
        </div>
        <div className="mt-0.5 truncate text-[0.8571rem] text-on-surface-variant">
          {c.company || '—'}
          {c.title ? ` · ${c.title}` : ''}
        </div>
        {heat ? (
          <div className="mt-1 text-[0.7857rem] text-on-surface-variant">
            {heat.eventCount} 条事件 · {heat.tagCount} 枚标签
          </div>
        ) : null}
      </div>
      <div className="shrink-0 text-right">
        <div className="text-[0.7857rem] text-on-surface-variant">最近联系</div>
        <div className="text-[0.8571rem] font-medium">{fmtRelative(c.lastContactAt)}</div>
      </div>
    </button>
  )
}
