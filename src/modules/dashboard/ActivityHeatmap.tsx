import { useRef, useState, type KeyboardEvent } from 'react'
import { Button, Card } from '@/design-system/ui'
import { usePersonalQuery, type PersonalPage } from '@/queries/personal'

const DAY_MS = 86_400_000
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']
const COLORS = [
  'bg-surface-container-high',
  'bg-primary/25',
  'bg-primary/45',
  'bg-primary/70',
  'bg-primary',
]
const DAY_MOVES = new Map([
  ['ArrowLeft', -7],
  ['ArrowRight', 7],
  ['ArrowUp', -1],
  ['ArrowDown', 1],
])

interface ActivityDay {
  date: string
  count: number
}

function calendarDays(page: PersonalPage): ActivityDay[] {
  const first = Date.parse(`${page.from}T00:00:00Z`)
  const length = (Date.parse(`${page.through}T00:00:00Z`) - first) / DAY_MS + 1
  if (!Number.isInteger(length) || length < 1 || length > 84) return []
  const counts = new Map(page.items.map(({ date, count }) => [String(date), Number(count)]))
  // 服务端返回有操作的日期，空白日按已查询范围补零。
  return Array.from({ length }, (_, index) => {
    const date = new Date(first + index * DAY_MS).toISOString().slice(0, 10)
    return { date, count: counts.get(date) ?? 0 }
  })
}

function intensity(count: number) {
  if (count === 0) return COLORS[0]
  if (count <= 2) return COLORS[1]
  if (count <= 5) return COLORS[2]
  if (count <= 9) return COLORS[3]
  return COLORS[4]
}

function dayLabel(day: ActivityDay) {
  return `${day.date} · ${day.count.toLocaleString('zh-CN')} 次操作`
}

function Calendar({ days }: { days: ActivityDay[] }) {
  const [pickedDate, setPickedDate] = useState('')
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const picked = days.find((day) => day.date === pickedDate) ?? days[days.length - 1]!

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const delta = DAY_MOVES.get(event.key)
    const target =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? days.length - 1
          : delta === undefined
            ? undefined
            : index + delta
    if (target === undefined) return
    event.preventDefault()
    buttons.current[target]?.focus()
  }

  return (
    <>
      <div className="flex gap-2 [--activity-row:clamp(8px,1.5dvh,10px)] lg:[--activity-row:13px]">
        <div
          aria-hidden
          className="grid gap-[3px] text-[0.7143rem] leading-none text-on-surface-variant"
        >
          {WEEKDAYS.map((day) => (
            <span className="grid h-[var(--activity-row)] place-items-center" key={day}>
              {day}
            </span>
          ))}
        </div>
        <div
          role="group"
          aria-label="按日期查看操作次数，可使用方向键切换"
          className="grid min-w-0 flex-1 grid-flow-col grid-cols-12 grid-rows-7 gap-[3px]"
        >
          {days.map((day, index) => {
            const active = day.date === picked.date
            const label = dayLabel(day)
            return (
              <button
                key={day.date}
                ref={(el) => {
                  buttons.current[index] = el
                }}
                type="button"
                aria-label={label}
                aria-pressed={active}
                tabIndex={active ? 0 : -1}
                title={label}
                onFocus={() => setPickedDate(day.date)}
                onClick={() => setPickedDate(day.date)}
                onKeyDown={(event) => move(event, index)}
                className={`h-[var(--activity-row)] min-w-0 rounded-[2px] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary ${intensity(day.count)} ${active ? 'ring-1 ring-primary' : 'hover:ring-1 hover:ring-outline'}`}
              />
            )
          })}
        </div>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[0.7857rem] text-on-surface-variant">
        <p aria-live="polite" className="tabular-nums">
          {dayLabel(picked)}
        </p>
        <div aria-hidden className="flex items-center gap-[3px]">
          <span className="mr-1">少</span>
          {COLORS.map((color) => (
            <span key={color} className={`size-2.5 rounded-[2px] ${color}`} />
          ))}
          <span className="ml-1">多</span>
        </div>
      </div>
    </>
  )
}

export default function ActivityHeatmap() {
  const { data, error, reload } = usePersonalQuery('query_app_activity')
  const days = data ? calendarDays(data) : []

  return (
    <Card className="min-w-0 p-2.5 md:p-4">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h2 className="text-[1.0714rem] font-semibold">应用热力图</h2>
        <span className="text-xs text-on-surface-variant">
          {data?.cached && '离线缓存 · '}近 12 周
        </span>
      </div>
      {days.length ? (
        <Calendar days={days} />
      ) : (
        <div className="flex min-h-[7.5rem] flex-col items-center justify-center gap-1">
          {error || data ? (
            <>
              <p role="alert" className="text-sm text-on-surface-variant">
                暂时无法读取每日操作次数
              </p>
              <Button size="sm" variant="ghost" onClick={reload}>
                重试
              </Button>
            </>
          ) : (
            <p role="status" className="text-sm text-on-surface-variant">
              正在读取操作记录…
            </p>
          )}
        </div>
      )}
    </Card>
  )
}
