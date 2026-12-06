import { useEffect, useState } from 'react'
import type { Todo } from '@/db/types'
import { Button, Card, PageHeader } from '@/design-system/ui'
import { useCollection } from '@/queries/hooks'
import { AnimatedNumber } from '@/shared/useCountUp'
import { useUserName } from '@/modules/identity'
import { useCreateNote } from '@/modules/notes/hooks'
import ActivityHeatmap from './ActivityHeatmap'
import DashboardLists from './DashboardLists'
import { TodayTodosCard } from './cards'
import { SHANGHAI_TIME_ZONE, shanghaiDayKey } from './calendar'
import { useNoteOverview } from './overview'

const dateLabel = new Intl.DateTimeFormat('zh-CN', {
  timeZone: SHANGHAI_TIME_ZONE,
  month: 'long',
  day: 'numeric',
  weekday: 'long',
})
const hourLabel = new Intl.DateTimeFormat('zh-CN', {
  timeZone: SHANGHAI_TIME_ZONE,
  hour: 'numeric',
  hourCycle: 'h23',
})

function dashboardClock() {
  const now = Date.now()
  const hour = Number(hourLabel.formatToParts(now).find((part) => part.type === 'hour')?.value)
  const greeting = hour < 6 ? '凌晨好' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好'
  return { now, today: shanghaiDayKey(now), greeting }
}

export default function DashboardPage() {
  const { createNote, creating } = useCreateNote()
  const userName = useUserName()
  const todos = useCollection<Todo>('todos')
  const notes = useNoteOverview()
  const [{ now, today, greeting }, setClock] = useState(dashboardClock)
  useEffect(() => {
    const update = () => {
      const current = dashboardClock()
      // 只在文案或日界变化时刷新首页，避免闲置的列表和热力图每次轮询都重绘。
      if (current.today !== today || current.greeting !== greeting) setClock(current)
    }
    const timer = setInterval(update, 30_000)
    window.addEventListener('pageshow', update)
    return () => {
      clearInterval(timer)
      window.removeEventListener('pageshow', update)
    }
  }, [today, greeting])

  return (
    <div className="mx-auto flex h-full max-w-[1440px] flex-col">
      <PageHeader
        title={`${greeting}，${userName}`}
        subtitle={dateLabel.format(now)}
        actions={
          <Button icon="post_add" disabled={creating} onClick={() => void createNote()}>
            新建笔记
          </Button>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col gap-2 md:gap-3 lg:flex-row">
        <div className="grid h-full min-h-0 min-w-0 shrink-0 grid-cols-1 grid-rows-[minmax(7.5rem,1fr)_auto_auto] gap-2 md:gap-3 lg:flex-1">
          <div className="min-h-0 min-w-0">
            <TodayTodosCard todos={todos} todayStr={today} />
          </div>
          <div className="min-w-0">
            <Card className="flex h-full flex-col justify-center gap-1 p-2.5 md:p-4 lg:flex-row lg:items-center lg:justify-between lg:gap-4">
              <div className="min-w-0">
                <h2 className="text-[1.0714rem] font-semibold">笔记字数统计</h2>
                <p className="text-xs text-on-surface-variant">
                  {notes ? `${notes.noteCount.toLocaleString('zh-CN')} 篇笔记` : '正在统计…'}
                </p>
              </div>
              {/* 字数从「—」跳到最终值是冷启动时最显眼的一次跳变；滚动把它变成可读的过渡。
                  只在首次取值时播一次，后续新增笔记直接显示最新值（不与真实反馈抢注意力）。 */}
              <p className="break-all text-[1.5rem] leading-tight font-bold text-primary lg:text-[1.8571rem]">
                {notes ? (
                  <>
                    <AnimatedNumber value={notes.totalWords} />{' '}
                    <span className="text-xs font-medium text-on-surface-variant">字</span>
                  </>
                ) : (
                  '—'
                )}
              </p>
            </Card>
          </div>
          <div className="min-w-0">
            <ActivityHeatmap key={today} />
          </div>
        </div>
        <DashboardLists favorites={notes?.favorites} recentNotes={notes?.recent} />
      </div>
    </div>
  )
}
