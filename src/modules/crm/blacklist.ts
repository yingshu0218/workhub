import type { Customer, ModuleConfig } from '@/db/types'
import { storage } from '@/storage'
import { LEGACY_CONTACT_PREFERENCES_ID } from '@/commands/retiredFeatures'

export { LEGACY_CONTACT_PREFERENCES_ID }

const DEFAULT_BLACKLIST = {
  hideInSearch: false,
  excludeFromPicker: false,
  hideInTimeline: false,
}
export type ContactBlacklistSettings = typeof DEFAULT_BLACKLIST
export type BlacklistScene = keyof ContactBlacklistSettings

/** 延续历史屏蔽设置，避免关闭评分后把原先隐藏的联系人重新带入这些场景。 */
export function readContactBlacklistSettings(record?: ModuleConfig): ContactBlacklistSettings {
  if (!record || record.deleted) return DEFAULT_BLACKLIST
  const saved = (record.payload as { blacklist?: Partial<ContactBlacklistSettings> } | null)?.blacklist
  if (!saved) return DEFAULT_BLACKLIST
  return {
    hideInSearch: saved.hideInSearch === true,
    excludeFromPicker: saved.excludeFromPicker === true,
    hideInTimeline: saved.hideInTimeline === true,
  }
}

export async function getContactBlacklistSettings(): Promise<ContactBlacklistSettings> {
  return readContactBlacklistSettings(await storage.get<ModuleConfig>('moduleConfigs', LEGACY_CONTACT_PREFERENCES_ID))
}

export function isCustomerBlacklisted(customer?: Pick<Customer, 'intimacy'>): boolean {
  return customer?.intimacy?.level === 'I7'
}

export function filterBlacklisted<T extends Pick<Customer, 'intimacy'>>(
  customers: T[],
  settings: ContactBlacklistSettings,
  scene: BlacklistScene,
): T[] {
  return settings[scene] ? customers.filter((customer) => !isCustomerBlacklisted(customer)) : customers
}

const NO_HIDDEN_IDS: ReadonlySet<string> = new Set()

export function hiddenCustomerIds(
  customers: readonly Pick<Customer, 'id' | 'intimacy'>[],
  settings: ContactBlacklistSettings,
  scene: BlacklistScene,
): ReadonlySet<string> {
  return settings[scene]
    ? new Set(customers.filter(isCustomerBlacklisted).map((customer) => customer.id))
    : NO_HIDDEN_IDS
}
