export const SHANGHAI_TIME_ZONE = 'Asia/Shanghai'

const dayKey = new Intl.DateTimeFormat('sv-SE', { timeZone: SHANGHAI_TIME_ZONE })

export function shanghaiDayKey(timestamp: number): string {
  return dayKey.format(timestamp)
}
