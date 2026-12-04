import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import type { Todo } from '@/db/types'
import { Button, Card, PageHeader } from '@/design-system/ui'
import { useCollection } from '@/queries/hooks'
import { useUserName } from '@/modules/identity'
import { useCreateNote } from '@/modules/notes/hooks'
import { FAVORITE_NOTE_TAG } from '@/modules/notes/metadata'
import ActivityHeatmap from './ActivityHeatmap'
import RecentLists from './RecentLists'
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
const favoriteNotesPath = '/notes?tag=' + encodeURIComponent(FAVORITE_NOTE_TAG)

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
      // 只在文案或日界变化时刷新四区，避免闲置的列表和热力图每次轮询都重绘。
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
        {/* 窄屏将两个笔记区并排，列表在卡片内滚动，热力图和入口始终可见。 */}
        <div className="grid h-full min-h-0 min-w-0 shrink-0 grid-cols-2 grid-rows-[minmax(7.5rem,1.3fr)_minmax(6.25rem,1fr)_auto] gap-2 md:gap-3 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:flex-1 lg:grid-rows-[auto_minmax(7rem,1fr)_auto]">
          <div className="col-span-2 min-h-0 min-w-0 lg:col-span-1 lg:row-span-3">
            <TodayTodosCard todos={todos} todayStr={today} />
          </div>
          <div className="min-w-0 lg:col-start-2 lg:row-start-1">
            <Card className="flex h-full flex-col justify-center gap-1 p-2.5 md:p-4 lg:flex-row lg:items-center lg:justify-between lg:gap-4">
              <div className="min-w-0">
                <h2 className="text-[1.0714rem] font-semibold">笔记字数统计</h2>
                <p className="text-xs text-on-surface-variant">
                  {notes ? `${notes.noteCount.toLocaleString('zh-CN')} 篇笔记` : '正在统计…'}
                </p>
              </div>
              <p className="break-all text-[1.5rem] leading-tight font-bold text-primary tabular-nums lg:text-[1.8571rem]">
                {notes ? (
                  <>
                    {notes.totalWords.toLocaleString('zh-CN')}{' '}
                    <span className="text-xs font-medium text-on-surface-variant">字</span>
                  </>
                ) : (
                  '—'
                )}
              </p>
            </Card>
          </div>
          <div className="min-h-0 min-w-0 lg:col-start-2 lg:row-start-2">
            <Card className="flex h-full min-w-0 flex-col p-2.5 md:p-4">
              <div className="mb-1.5 flex shrink-0 flex-wrap items-baseline justify-between gap-x-2">
                <h2 id="home-favorite-notes" className="text-[1.0714rem] font-semibold">
                  收藏笔记
                </h2>
                {notes?.favorites.length ? (
                  <Link
                    to={favoriteNotesPath}
                    className="text-xs text-primary hover:underline"
                    aria-label="查看全部收藏笔记"
                  >
                    全部 →
                  </Link>
                ) : (
                  <Link to="/notes" className="text-xs text-primary hover:underline">
                    去收藏 →
                  </Link>
                )}
              </div>
              {notes?.favorites.length ? (
                <div
                  role="region"
                  aria-labelledby="home-favorite-notes"
                  tabIndex={0}
                  className="min-h-0 flex-1 overflow-y-auto focus-visible:outline-2 focus-visible:outline-primary"
                >
                  <ul className="divide-y divide-outline-variant/30">
                    {notes.favorites.map(({ id, title }) => (
                      <li key={id}>
                        <Link
                          to={`/notes/${encodeURIComponent(id)}`}
                          className="block truncate rounded px-1 py-1.5 text-sm font-medium hover:bg-surface-hover hover:text-primary"
                          title={title}
                        >
                          {title}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="py-2 text-sm text-on-surface-variant">
                  {notes ? '暂无收藏' : '正在读取…'}
                </p>
              )}
            </Card>
          </div>
          <div className="col-span-2 min-w-0 lg:col-span-1 lg:col-start-2 lg:row-start-3">
            <ActivityHeatmap key={today} />
          </div>
        </div>
        <RecentLists notes={notes?.recent} />
      </div>
    </div>
  )
}
