import { db } from '@/db/db'
import type { Customer, Link } from '@/db/types'
import { useQuery } from '@/queries/hooks'
import { canonicalTags } from '@/shared/tags'
import { LEGACY_CONTACT_PREFERENCES_ID, filterBlacklisted, readContactBlacklistSettings, type BlacklistScene } from './blacklist'

export interface ContactHeat {
  id: string
  name: string
  eventCount: number
  tagCount: number
}

type Contact = Pick<Customer, 'id' | 'name' | 'preferredName' | 'tags' | 'deleted'>
type ContactEventLink = Pick<Link, 'fromType' | 'fromId' | 'toType' | 'toId' | 'kind' | 'deleted'>

function relatesContactToEvent(link: ContactEventLink): boolean {
  return !link.deleted && link.kind === 'related' && (
    (link.fromType === 'activities' && link.toType === 'customers') ||
    (link.fromType === 'customers' && link.toType === 'activities')
  )
}

export function deriveContactHeat(
  contacts: readonly Contact[],
  liveActivityIds: ReadonlySet<string>,
  links: readonly ContactEventLink[],
): ContactHeat[] {
  const eventsByContact = new Map<string, Set<string>>()
  for (const link of links) {
    if (!relatesContactToEvent(link)) continue
    const [activityId, contactId] = link.fromType === 'activities'
      ? [link.fromId, link.toId]
      : [link.toId, link.fromId]
    // 同一事件可能因历史方向或数据重复出现多条边，只计一次实际事件。
    if (!liveActivityIds.has(activityId)) continue
    let events = eventsByContact.get(contactId)
    if (!events) eventsByContact.set(contactId, (events = new Set()))
    events.add(activityId)
  }
  return contacts.filter((contact) => !contact.deleted).map((contact) => ({
    id: contact.id,
    name: contact.preferredName?.trim() || contact.name,
    eventCount: eventsByContact.get(contact.id)?.size ?? 0,
    tagCount: Array.isArray(contact.tags)
      ? canonicalTags(contact.tags.filter((tag) => typeof tag === 'string')).length
      : 0,
  })).sort((a, b) => b.eventCount - a.eventCount || b.tagCount - a.tagCount ||
    a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id))
}

const NO_CONTACTS: readonly ContactHeat[] = []

export function useContactHeat(scene?: BlacklistScene): readonly ContactHeat[] {
  return useQuery(async () => {
    const [contacts, activityIds, links, legacyPreferences] = await Promise.all([
      db.customers.toArray(),
      db.activities.filter((row) => !row.deleted).primaryKeys(),
      db.links.where('kind').equals('related').filter(relatesContactToEvent).toArray(),
      scene ? db.moduleConfigs.get(LEGACY_CONTACT_PREFERENCES_ID) : undefined,
    ])
    const visible = scene ? filterBlacklisted(contacts, readContactBlacklistSettings(legacyPreferences), scene) : contacts
    return deriveContactHeat(visible, new Set(activityIds), links)
  }, [scene]) ?? NO_CONTACTS
}

export function useContactHeatFor(contactId: string | undefined): ContactHeat | undefined {
  const heat = useQuery(async () => {
    if (!contactId) return undefined
    const [contact, outgoing, incoming] = await Promise.all([
      db.customers.get(contactId),
      db.links.where('[fromType+fromId]').equals(['customers', contactId]).filter(relatesContactToEvent).toArray(),
      db.links.where('[toType+toId]').equals(['customers', contactId]).filter(relatesContactToEvent).toArray(),
    ])
    if (!contact || contact.deleted) return undefined
    const linkedIds = new Set([...outgoing.map((link) => link.toId), ...incoming.map((link) => link.fromId)])
    const activities = await db.activities.bulkGet([...linkedIds])
    const liveActivityIds = new Set(activities.flatMap((row) => row && !row.deleted ? [row.id] : []))
    return deriveContactHeat([contact], liveActivityIds, [...outgoing, ...incoming])[0]
  }, [contactId])
  return heat?.id === contactId ? heat : undefined
}
