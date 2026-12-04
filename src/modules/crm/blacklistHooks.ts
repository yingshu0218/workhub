import { useMemo } from 'react'
import { db } from '@/db/db'
import { useQuery } from '@/queries/hooks'
import { LEGACY_CONTACT_PREFERENCES_ID, readContactBlacklistSettings } from './blacklist'

export function useContactBlacklistSettings() {
  const record = useQuery(() => db.moduleConfigs.get(LEGACY_CONTACT_PREFERENCES_ID), [])
  return useMemo(() => readContactBlacklistSettings(record), [record])
}
