/** 退役功能的旧入口仍须给出确定结论，不能被历史白名单重新开启。 */
export const RETIRED_HABIT_TOOLS = [
  'habit_checkin', 'habit_createHabit', 'habit_updateHabit', 'habit_deleteHabit',
] as const

export const RETIRED_FEATURE_MESSAGE = 'FEATURE_RETIRED: 习惯打卡与成就奖杯功能已下线；历史记录仅供读取、导出或回收站恢复/清理。'
export const LEGACY_CONTACT_PREFERENCES_ID = 'crm.intimacy'
export const RETIRED_CONTACT_HEALTH_MESSAGE = 'FEATURE_RETIRED: 联系人健康分已下线。旧档位和屏蔽设置作为历史保留。'

export function isRetiredHabitTool(name: string): boolean {
  return (RETIRED_HABIT_TOOLS as readonly string[]).includes(name)
}

export function retiredFeatureWriteMessage(table: string, id: string): string | undefined {
  if (table === 'quickNotes') return 'FEATURE_RETIRED: 速记功能已下线；历史记录仅供读取、导出或回收站恢复/清理。'
  if (['habits', 'habitLogs', 'trophies'].includes(table)) return RETIRED_FEATURE_MESSAGE
  if (table === 'moduleConfigs' && id === LEGACY_CONTACT_PREFERENCES_ID) return RETIRED_CONTACT_HEALTH_MESSAGE
}
