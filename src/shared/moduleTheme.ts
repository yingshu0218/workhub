import type { CSSProperties } from 'react'

/** 事件类别配色只标记事实类型，页面主题色由全局外观设置提供。 */
export const MODULE_THEMES = {
  todo: { label: '待办事项', icon: 'check_circle', light: '#854d0e', dark: '#fcd34d' },
  finance: { label: '收支管理', icon: 'account_balance_wallet', light: '#047857', dark: '#6ee7b7' },
  crm: { label: '联系人', icon: 'group', light: '#be185d', dark: '#f9a8d4' },
  notes: { label: '笔记', icon: 'description', light: '#7e22ce', dark: '#d8b4fe' },
  projects: { label: '事项', icon: 'folder', light: '#4338ca', dark: '#a5b4fc' },
  timeline: { label: '时间线', icon: 'timeline', light: '#0e7490', dark: '#67e8f9' },
  inspiration: { label: '灵感闪现', icon: 'bolt', light: '#9a3412', dark: '#fdba74' },
} as const

export type ModuleThemeId = keyof typeof MODULE_THEMES

const TABLE_MODULES: Record<string, ModuleThemeId> = {
  todos: 'todo', todoLists: 'todo', transactions: 'finance', ledgers: 'finance',
  customers: 'crm', customerGroups: 'crm', notes: 'notes', noteFolders: 'notes',
  projects: 'projects', projectMilestones: 'projects', activities: 'timeline', interactions: 'timeline',
}

export function eventCategoryStyle(module: ModuleThemeId): CSSProperties {
  const theme = MODULE_THEMES[module]
  return { '--event-light': theme.light, '--event-dark': theme.dark } as CSSProperties
}

const ACTIVITY_CATEGORIES: Record<string, { module: ModuleThemeId; label: string }> = {
  communication: { module: 'crm', label: '联系沟通' },
  沟通: { module: 'crm', label: '沟通' }, 联系: { module: 'crm', label: '联系' },
  拜访: { module: 'crm', label: '拜访' }, meeting: { module: 'crm', label: '会面' },
  finance: { module: 'finance', label: '收支' }, 收支: { module: 'finance', label: '收支' },
  income: { module: 'finance', label: '收入' }, expense: { module: 'finance', label: '支出' },
  收款: { module: 'finance', label: '收款' }, 付款: { module: 'finance', label: '付款' },
  task: { module: 'todo', label: '待办' }, 待办: { module: 'todo', label: '待办' },
  commitment: { module: 'todo', label: '承诺' }, 承诺: { module: 'todo', label: '承诺' },
  note: { module: 'notes', label: '笔记' }, 笔记: { module: 'notes', label: '笔记' },
  project: { module: 'projects', label: '事项' }, 项目: { module: 'projects', label: '项目' },
  事项: { module: 'projects', label: '事项' }, milestone: { module: 'projects', label: '里程碑' },
  inspiration: { module: 'inspiration', label: '灵感' }, 灵感: { module: 'inspiration', label: '灵感' },
}

export function feedAppearance(item: Record<string, unknown>) {
  const record = (item.record || item) as Record<string, unknown>
  if (item.sourceType === 'task_change') return { module: 'todo' as const, label: '承诺变化', icon: 'check_circle' }
  if (item.sourceType === 'legacy_finance' || record.table === 'transactions') {
    return { module: 'finance' as const, label: record.type === 'income' ? '独立收支 · 收入' : record.type === 'expense' ? '独立收支 · 支出' : '独立收支', icon: 'account_balance_wallet' }
  }
  const category = typeof record.category === 'string' ? record.category.trim() : ''
  const key = category.toLowerCase()
  const known = Object.hasOwn(ACTIVITY_CATEGORIES, key) ? ACTIVITY_CATEGORIES[key] : undefined
  const label = (value: string) => item.sourceType === 'activity' || record.table === 'activities' ? `经历 · ${value}` : value
  if (known) return { ...known, label: label(known.label), icon: MODULE_THEMES[known.module].icon }
  const table = String(record.table)
  const module = Object.hasOwn(TABLE_MODULES, table) ? TABLE_MODULES[table] : 'timeline'
  return { module, label: category ? label(category) : (module === 'timeline' ? '经历' : MODULE_THEMES[module].label), icon: MODULE_THEMES[module].icon }
}
