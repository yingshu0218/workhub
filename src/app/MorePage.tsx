import { Link } from 'react-router-dom'
import { PageHeader, Card } from '@/design-system/ui'
import { Icon } from '@/design-system/Icon'

const WORKSPACE_ENTRIES = [
  { to: '/todo', label: '待办', icon: 'check_circle' },
  { to: '/finance', label: '收支', icon: 'account_balance_wallet' },
  { to: '/notes', label: '笔记', icon: 'description' },
  { to: '/projects', label: '长期事项', icon: 'folder' },
  { to: '/inspiration', label: '灵感', icon: 'bolt' },
]

const SETTINGS_ENTRIES = [
  { to: '/profile', label: '账号偏好', icon: 'person' },
  { to: '/trash', label: '回收站', icon: 'settings_backup_restore' },
  { to: '/operations', label: '操作日志', icon: 'receipt_long' },
  { to: '/settings', label: '设置', icon: 'settings' },
]

function MoreLinks({ entries }: { entries: typeof WORKSPACE_ENTRIES }) {
  return (
    <Card className="grid gap-3 p-4 sm:grid-cols-2">
      {entries.map(({ to, label, icon }) => (
        <Link
          key={to}
          className="flex items-center gap-3 rounded-xl bg-primary-fixed p-4 text-primary"
          to={to}
        >
          <Icon name={icon} />
          {label}
        </Link>
      ))}
    </Card>
  )
}

export default function MorePage() {
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <PageHeader title="更多" />
      <MoreLinks entries={WORKSPACE_ENTRIES} />
      <section aria-labelledby="more-settings" className="space-y-2">
        <h2 id="more-settings" className="font-semibold">
          设置
        </h2>
        <MoreLinks entries={SETTINGS_ENTRIES} />
      </section>
    </div>
  )
}
