import { Link } from 'react-router-dom'
import { Icon } from '@/design-system/Icon'
import { Button, Card, PageHeader } from '@/design-system/ui'
import { usePersonalQuery } from '@/queries/personal'
import { formatFactTime, recordPath } from '@/shared/records'
import { operationKindLabel, operationSummaryLabel } from './operationLabels'

export default function OperationsPage() {
  const { data, error, loading, more, reload } = usePersonalQuery('list_operations', {
    status: 'committed',
    limit: 30,
    includeSummary: true,
  })

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title="操作日志"
        actions={
          <Button variant="ghost" onClick={reload} disabled={loading}>
            刷新
          </Button>
        }
      />
      <Card className="p-4 sm:p-5">
        {error ? (
          <p role="alert" className="break-words text-danger">
            {error}
          </p>
        ) : null}
        {data?.cached ? (
          <p className="text-sm text-outline">离线缓存 · 显示上次读取的日志</p>
        ) : null}
        {loading && !data ? <p role="status">正在读取操作日志…</p> : null}
        {data && !data.items.length ? <p className="text-outline">暂无已提交的操作</p> : null}
        <ul className="divide-y divide-outline-variant/30">
          {data?.items.map((row) => {
            const kind = operationKindLabel(row.kind)
            const summary = operationSummaryLabel(row.summary)
            const showKind = !!row.kind && row.kind !== 'legacy'
            return (
              <li key={String(row.id)}>
                <Link
                  className="flex items-center gap-3 rounded-lg px-2 py-3 hover:bg-surface-hover"
                  to={recordPath('operations', row.id)}
                >
                  <Icon name="receipt_long" size={18} className="shrink-0 text-primary" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-on-surface">
                      {showKind ? kind : summary || kind}
                    </span>
                    {showKind && summary && (
                      <span className="block text-sm text-on-surface-variant">{summary}</span>
                    )}
                    <span className="block text-sm text-outline">
                      {String(row.initiator || '原发起端')} · {formatFactTime(row.committedAt)}
                    </span>
                  </span>
                  <Icon name="chevron_right" size={16} className="shrink-0 text-outline" />
                </Link>
              </li>
            )
          })}
        </ul>
        {data?.nextCursor ? (
          <Button className="mt-3" variant="ghost" onClick={() => void more()} disabled={loading}>
            {loading ? '正在读取…' : '继续读取'}
          </Button>
        ) : null}
      </Card>
    </div>
  )
}
