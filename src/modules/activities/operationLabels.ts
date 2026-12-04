const operationLabels = new Map([
  ['capture', '录入记录'],
  ['amend', '更正记录'],
  ['undo', '撤销操作'],
  ['merge', '合并联系人'],
  ['delete', '删除记录'],
  ['purge', '永久清理'],
])

const actionLabels = new Map([
  ['create', '新建'],
  ['update', '更新'],
  ['delete', '删除'],
  ['restore', '还原'],
  ['purge', '永久清理'],
])

const tableLabels = new Map([
  ['activities', '事件'],
  ['attachments', '附件'],
  ['customers', '联系人'],
  ['ledgers', '账本'],
  ['links', '关联'],
  ['moduleConfigs', '设置'],
  ['noteFolders', '笔记文件夹'],
  ['notes', '笔记'],
  ['projects', '事项'],
  ['projectMilestones', '里程碑'],
  ['todoLists', '待办清单'],
  ['todos', '待办'],
  ['transactions', '收支'],
])

export function operationKindLabel(kind: unknown) {
  return operationLabels.get(String(kind)) || '提交变更'
}

export function operationEffectLabel(action: unknown, table: unknown) {
  return (actionLabels.get(String(action)) || '变更') + (tableLabels.get(String(table)) || '记录')
}

export function operationSummaryLabel(value: unknown) {
  const summary = value as
    | {
        changes: { action: string; table: string; count: number }[]
        groupCount: number
      }
    | undefined
  if (!summary?.changes.length) return ''
  const parts = summary.changes.map(({ action, table, count }) => {
    const label = action === 'redacted' ? '已清理内容' : operationEffectLabel(action, table)
    return `${label}（${count}）`
  })
  const remaining = summary.groupCount - parts.length
  if (remaining > 0) parts.push(`另有 ${remaining} 类变更`)
  return parts.join(' · ')
}
