import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Card } from '@/design-system/ui'
import { FAVORITE_NOTE_TAG } from '@/modules/notes/metadata'
import { moneyLabel, recordPath } from '@/shared/records'
import { SHANGHAI_TIME_ZONE, shanghaiDayKey } from './calendar'
import { useRecentTransactions, type RecentEntry } from './overview'

const dateLabel = new Intl.DateTimeFormat('zh-CN', {
  timeZone: SHANGHAI_TIME_ZONE,
  month: 'numeric',
  day: 'numeric',
})
const favoriteNotesPath = '/notes?tag=' + encodeURIComponent(FAVORITE_NOTE_TAG)

function FavoriteNotesList({ items }: { items: readonly RecentEntry[] | undefined }) {
  return (
    <section aria-labelledby="home-favorite-notes" className="min-h-0 min-w-0">
      <Card className="flex h-full max-h-56 flex-col p-2.5 md:px-3 md:py-2.5 lg:max-h-none">
        <div className="mb-1 flex shrink-0 items-baseline justify-between gap-2">
          <h2 id="home-favorite-notes" className="text-[1.0714rem] font-semibold">收藏的笔记</h2>
          {items?.length ? (
            <Link to={favoriteNotesPath} aria-label="查看全部收藏笔记" className="shrink-0 text-xs text-primary hover:underline">
              全部 →
            </Link>
          ) : (
            <Link to="/notes" className="shrink-0 text-xs text-primary hover:underline">去收藏 →</Link>
          )}
        </div>
        {items?.length ? (
          <ul tabIndex={0} className="min-h-0 flex-1 divide-y divide-outline-variant/30 overflow-y-auto focus-visible:outline-2 focus-visible:outline-primary">
            {items.map(({ id, title }) => (
              <li key={id}>
                <Link
                  to={recordPath('notes', id)}
                  className="block truncate rounded px-1 py-1.5 text-sm font-medium hover:bg-surface-hover hover:text-primary"
                  title={title}
                >
                  {title}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-2 text-sm text-on-surface-variant">{items ? '暂无收藏' : '正在读取…'}</p>
        )}
      </Card>
    </section>
  )
}

function RecentList<T extends RecentEntry>({
  title, table, indexPath, items, renderValue,
}: {
  title: string
  table: 'notes' | 'transactions'
  indexPath: string
  items: readonly T[] | undefined
  renderValue?: (item: T) => ReactNode
}) {
  const headingId = `home-recent-${table}`
  return (
    <section aria-labelledby={headingId} className="min-h-0 min-w-0">
      <Card className="flex h-full flex-col p-2.5 md:px-3 md:py-2.5">
        <div className="mb-1 flex shrink-0 items-baseline justify-between gap-2">
          <h2 id={headingId} className="text-[1.0714rem] font-semibold">{title}</h2>
          <Link to={indexPath} aria-label={`查看${title}所在模块`} className="shrink-0 text-xs text-primary hover:underline">
            全部 →
          </Link>
        </div>
        {items?.length ? (
          <ul className="min-h-0 flex-1 divide-y divide-outline-variant/30 overflow-y-auto">
            {items.map((item) => (
              <li key={item.id}>
                <Link
                  to={recordPath(table, item.id)}
                  className="flex items-center gap-1.5 rounded px-1 py-1 text-sm hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                >
                  <span className="min-w-0 flex-1 truncate font-medium" title={item.title}>{item.title}</span>
                  {renderValue?.(item)}
                  {item.at > 0 && Number.isFinite(new Date(item.at).getTime()) && (
                    <time
                      dateTime={shanghaiDayKey(item.at)}
                      className="shrink-0 text-xs text-on-surface-variant tabular-nums"
                    >
                      {dateLabel.format(item.at)}
                    </time>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-2 text-sm text-on-surface-variant">{items ? '暂无记录' : '正在读取…'}</p>
        )}
      </Card>
    </section>
  )
}

export default function DashboardLists({ favorites, recentNotes }: {
  favorites: readonly RecentEntry[] | undefined
  recentNotes: readonly RecentEntry[] | undefined
}) {
  const transactions = useRecentTransactions()
  return (
    <aside aria-label="收藏与近期记录" className="grid min-w-0 shrink-0 grid-cols-1 gap-2 md:gap-3 lg:w-[clamp(14.5rem,27%,22rem)] lg:grid-rows-3">
      <FavoriteNotesList items={favorites} />
      <RecentList title="近期笔记" table="notes" indexPath="/notes" items={recentNotes} />
      <RecentList
        title="近期账单"
        table="transactions"
        indexPath="/finance"
        items={transactions}
        renderValue={({ amountMinor, currency, type }) => (
          <span className="shrink-0 text-xs tabular-nums">
            {type === 'income' ? '+' : '−'}{moneyLabel(Math.abs(amountMinor), currency)}
          </span>
        )}
      />
    </aside>
  )
}
