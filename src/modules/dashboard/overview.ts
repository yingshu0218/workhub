import { db } from '@/db/db'
import type { Transaction } from '@/db/types'
import {
  isCustomerBlacklisted,
  LEGACY_CONTACT_PREFERENCES_ID,
  readContactBlacklistSettings,
} from '@/modules/crm/blacklist'
import { isFavoriteNote, UNTITLED_NOTE, wordCount } from '@/modules/notes/metadata'
import { useQuery } from '@/queries/hooks'

const RECENT_LIMIT = 5

export interface RecentEntry {
  id: string
  title: string
  at: number
}

interface RecentTransaction extends RecentEntry {
  amountMinor: number
  currency: string | undefined
  type: Transaction['type']
}

const byRecent = (a: RecentEntry, b: RecentEntry) => b.at - a.at || a.id.localeCompare(b.id)

function addRecent(entries: RecentEntry[], entry: RecentEntry) {
  if (entries.length === RECENT_LIMIT && byRecent(entry, entries[RECENT_LIMIT - 1]) >= 0) return
  entries.push(entry)
  entries.sort(byRecent)
  if (entries.length > RECENT_LIMIT) entries.pop()
}

export function useNoteOverview() {
  return useQuery(async () => {
    let noteCount = 0
    let totalWords = 0
    const favorites: RecentEntry[] = []
    const recent: RecentEntry[] = []
    // 三个首页区块共用一次正文游标。结果只保留统计与列表所需字段。
    await db.notes.each((note) => {
      if (note.deleted) return
      noteCount++
      totalWords += wordCount(note.markdown ?? '')
      const entry = {
        id: note.id,
        title: note.title?.trim() || UNTITLED_NOTE,
        at: note.updatedAt || note.createdAt || 0,
      }
      addRecent(recent, entry)
      if (isFavoriteNote(note.tags)) favorites.push(entry)
    })
    favorites.sort(byRecent)
    return { noteCount, totalWords, favorites, recent }
  }, [])
}

export function useRecentTransactions() {
  return useQuery(async (): Promise<RecentTransaction[]> => {
    const rows = await db.transactions.orderBy('occurredAt').reverse()
      .filter((row) => !row.deleted).limit(RECENT_LIMIT).toArray()
    // 旧流水没有币种时沿用账本，查询范围仍只包含这几笔。
    const legacyLedgerIds = [...new Set(rows.filter((row) => !row.currency).map((row) => row.ledgerId))]
    const ledgers = legacyLedgerIds.length ? await db.ledgers.bulkGet(legacyLedgerIds) : []
    const currencies = new Map(ledgers.flatMap((ledger) => ledger && !ledger.deleted ? [[ledger.id, ledger.currency] as const] : []))
    return rows.map((row) => ({
      id: row.id,
      title: row.summary?.trim() || (row.type === 'income' ? '收入' : '支出'),
      at: row.occurredAt,
      amountMinor: row.amountMinor ?? row.amount * 100,
      currency: row.currency || currencies.get(row.ledgerId),
      type: row.type,
    }))
  }, [])
}

export function useRecentContacts() {
  return useQuery(async () => {
    const settings = readContactBlacklistSettings(await db.moduleConfigs.get(LEGACY_CONTACT_PREFERENCES_ID))
    const recent: RecentEntry[] = []
    await db.customers.each((contact) => {
      if (contact.deleted || (settings.hideInTimeline && isCustomerBlacklisted(contact))) return
      addRecent(recent, {
        id: contact.id,
        title: contact.preferredName?.trim() || contact.name,
        at: contact.lastContactAt || contact.createdAt || contact.updatedAt || 0,
      })
    })
    return recent
  }, [])
}
