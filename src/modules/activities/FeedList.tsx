import { Link } from 'react-router-dom'
import { Card } from '@/design-system/ui'
import { Icon } from '@/design-system/Icon'
import { formatFactTime, recordPath } from '@/shared/records'
import type { Value } from '@/queries/personal'
import { feedAppearance, eventCategoryStyle } from '@/shared/moduleTheme'
export function FeedList({ items }: { items: Value[] }) {
  return (
    <ul className="relative space-y-3 border-l border-outline-variant/50 pl-5">
      {items.map((item) => {
        const record = (item.record || item) as Value
        const contacts = (item.contacts || []) as { id: string; name: string }[]
        const appearance = feedAppearance(item)
        return (
          <li
            key={String(item.key || record.id)}
            className="event-category relative min-w-0"
            data-module={appearance.module}
            style={eventCategoryStyle(appearance.module)}
          >
            <span className="absolute -left-[27px] top-5 h-3 w-3 rounded-full border-[3px] border-surface bg-(--event-accent)" />
            <Card className="timeline-event-card space-y-2 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link
                  className="min-w-0 break-words font-semibold text-on-surface hover:text-primary"
                  to={String(record.path || recordPath('activities', record.id))}
                >
                  {String(record.title || record.summary || '记录')}
                </Link>
                <span className="timeline-event-badge inline-flex max-w-full items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium">
                  <Icon name={appearance.icon} size={13} className="shrink-0" />
                  <span className="break-words">{appearance.label}</span>
                </span>
              </div>
              <p className="text-xs text-on-surface-variant">
                发生：
                {formatFactTime(
                  item.at || record.occurredAt,
                  record.timePrecision,
                  record.timeZone,
                )}
                {record.timePrecision === 'date' ? ' · 仅日期' : ''}
              </p>
              {record.recordedAt ? (
                <p className="text-xs text-outline">录入：{formatFactTime(record.recordedAt)}</p>
              ) : null}
              {record.summary && record.title ? (
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
                  {String(record.summary)}
                </p>
              ) : null}
              {contacts.length ? (
                <ul className="flex flex-wrap gap-2 text-xs" aria-label="关联联系人">
                  {contacts.map(({ id, name }) => (
                    <li key={id} className="min-w-0 max-w-full">
                      <Link
                        className="inline-flex max-w-full items-center gap-1 rounded-full bg-surface-container-low px-2.5 py-1 text-primary hover:underline"
                        to={recordPath('customers', id)}
                      >
                        <Icon name="person" size={13} className="shrink-0" />
                        <span className="min-w-0 break-words">{name || '未命名联系人'}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="flex flex-wrap gap-4 pt-1 text-xs">
                <Link
                  className="text-primary"
                  to={'/graph?table=activities&id=' + encodeURIComponent(String(record.id))}
                >
                  {item.contactsTruncated ? '查看更多联系与事件图谱' : '查看事件图谱'}
                </Link>
                {item.operationId ? (
                  <Link
                    className="text-primary"
                    to={'/operations/' + encodeURIComponent(String(item.operationId))}
                  >
                    查看操作来源
                  </Link>
                ) : null}
              </div>
            </Card>
          </li>
        )
      })}
    </ul>
  )
}
