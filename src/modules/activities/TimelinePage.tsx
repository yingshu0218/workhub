import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Button, Card, EmptyState, PageHeader, inputCls } from '@/design-system/ui'
import { Icon } from '@/design-system/Icon'
import { usePersonalQuery, type Value } from '@/queries/personal'
import EntityPicker from './EntityPicker'
import { FeedList } from './FeedList'
import { recordPath } from '@/shared/records'
export default function TimelinePage() {
  const { id } = useParams(),
    [params, setParams] = useSearchParams()
  const input: Value = { limit: 30, timeZone: 'Asia/Shanghai' }
  for (const key of ['contactId', 'topicId', 'from', 'to', 'q', 'category'])
    if (params.get(key)) input[key] = params.get(key)
  if (id) {
    input.contactId = id
    input.directContact = true
  }
  const query = usePersonalQuery('query_contact_timeline', input)
  const focus = params.get('focus') || '',
    focused = usePersonalQuery('get_record', { table: 'activities', id: focus }, !!focus)
  const focusedEvent = focused.data?.items[0]
  function filter(key: string, value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next)
  }
  return (
    <div className="mx-auto max-w-[1200px] space-y-5">
      <PageHeader
        title="联系人时间线"
        actions={
          <Button variant="ghost" icon="refresh" onClick={query.reload}>
            刷新
          </Button>
        }
      />
      <div className="grid items-start gap-5 lg:grid-cols-[240px_minmax(0,1fr)]">
        <Card className="grid gap-4 p-5 sm:grid-cols-2 lg:sticky lg:top-0 lg:grid-cols-1">
          <h2 className="flex items-center gap-2 font-semibold sm:col-span-2 lg:col-span-1">
            <Icon name="tune" size={18} className="text-primary" />
            筛选记录
          </h2>
          {[
            ['q', '关键词', 'text'],
            ['from', '开始日期', 'date'],
            ['to', '结束日期', 'date'],
            ['category', '类别', 'text'],
          ].map(([key, label, type]) => (
            <label key={key} className="block space-y-1.5 text-sm text-on-surface-variant">
              {label}
              <input
                type={type}
                className={inputCls}
                value={String(input[key] || '')}
                onChange={(e) => filter(key, e.target.value)}
              />
            </label>
          ))}
          {id ? (
            <div className="space-y-2 text-sm text-primary">
              <Link className="block" to={recordPath('customers', id)}>返回联系人档案</Link>
              <Link className="block" to="/timeline">全部联系人时间线</Link>
            </div>
          ) : (
            <EntityPicker
              table="customers"
              label="联系人"
              timeline
              value={String(input.contactId || '')}
              onChange={(v) => filter('contactId', v)}
            />
          )}
          <EntityPicker
            table="projects"
            label="事项"
            value={String(input.topicId || '')}
            onChange={(v) => filter('topicId', v)}
          />
        </Card>
        <section className="min-w-0 space-y-4" aria-label="时间线记录">
          {focus ? (
            <section aria-label="定位的事件">
              <Card className="border-primary p-4">
                <h2 className="mb-2 font-semibold">定位的事件</h2>
                {focused.error ? <p role="alert">{focused.error}</p> : null}
                {focused.loading ? <p role="status">正在定位…</p> : null}
                {focusedEvent ? (
                  <Link className="break-words text-primary" to={String(focusedEvent.path || recordPath('activities', focusedEvent.id))}>
                    {String(focusedEvent.title || '打开事件详情')}
                  </Link>
                ) : null}
              </Card>
            </section>
          ) : null}
          {query.error ? <p role="alert">{query.error}</p> : null}
          {query.loading && !query.data ? <p role="status">正在读取…</p> : null}
          {query.data?.cached ? <p>离线缓存 · 显示上次查询结果</p> : null}
          {query.data ? (
            <>
              {query.data.items.length ? <FeedList items={query.data.items} /> : (
                <Card>
                  <EmptyState
                    icon="timeline"
                    title="这个范围暂无联系人事件"
                    description="可以调整联系人、日期或关键词。"
                  />
                </Card>
              )}
              {query.data.nextCursor ? (
                <Button disabled={query.loading} onClick={() => void query.more()}>
                  继续读取
                </Button>
              ) : null}
            </>
          ) : null}
        </section>
      </div>
    </div>
  )
}
