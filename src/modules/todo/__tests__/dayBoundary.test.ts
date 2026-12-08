/**
 * 日界口径跨时区回归。
 *
 * ## 缺陷背景
 * 首页的日界固定上海（`dashboard/calendar.ts` 的 `shanghaiDayKey`，且有跨时区测试），
 * 而待办领域层此前一律用 `dayjs(ts).format('YYYY-MM-DD')` —— **设备本地时区**日界。
 * 设备时区不是上海时，同一条待办会在首页算「今天」、在待办中心算「已过期」。
 *
 * 典型触发：美西设备，上海今天 00:30 到期的待办，本地时间是**昨天** 08:30。
 * 旧实现按本地日界把它判成逾期，首页却把它算作今日到期 —— 两页自相矛盾。
 *
 * ## 锁死的不变式
 *  1. `todoDayKey` 与首页 `shanghaiDayKey` 逐时刻恒等（同一个日界）；
 *  2. 上海今天 00:30 的待办，在**任何**设备时区下都算「今日到期」，不算「已过期」；
 *  3. 上海昨天 23:59 的待办，在任何设备时区下都算「已过期」1 天。
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { todoDayKey, todayKey, isTodoDueToday, isTodoOverdue, overdueDays } from '../domain'
import { shanghaiDayKey } from '@/modules/dashboard/calendar'
import type { Todo } from '@/db/types'

const open = (dueAt: number): Pick<Todo, 'status' | 'dueAt'> => ({ status: 'todo', dueAt })

/** 上海时区下的绝对时刻（不受设备时区影响） */
const shanghai = (day: string, clock: string) => Date.parse(`${day}T${clock}+08:00`)

const ZONES = ['America/Los_Angeles', 'Europe/London', 'Asia/Tokyo', 'UTC', 'Asia/Shanghai']

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('日界固定上海（与首页同源）', () => {
  it.each(ZONES)('todoDayKey 恒等于首页 shanghaiDayKey（设备 %s）', (zone) => {
    vi.stubEnv('TZ', zone)
    const stamps = [
      shanghai('2026-12-04', '00:30'),
      shanghai('2026-12-04', '23:59'),
      shanghai('2026-12-03', '23:59'),
      shanghai('2026-12-05', '00:01'),
    ]
    for (const ts of stamps) expect(todoDayKey(ts)).toBe(shanghaiDayKey(ts))
  })

  it.each(ZONES)('上海今天 00:30 → 任何设备时区都算「今日到期」（设备 %s）', (zone) => {
    vi.stubEnv('TZ', zone)
    const today = todayKey()
    const ts = shanghai(today, '00:30')
    // 关键：美西设备上这一刻是「昨天」，旧实现会误判为逾期
    expect(isTodoDueToday(open(ts), today)).toBe(true)
    expect(isTodoOverdue(open(ts), today)).toBe(false)
    expect(overdueDays(open(ts), today)).toBe(0)
  })

  it.each(ZONES)('上海昨天 23:59 → 任何设备时区都算「已过期 1 天」（设备 %s）', (zone) => {
    vi.stubEnv('TZ', zone)
    const today = todayKey()
    const yesterday = todoDayKey(Date.now() - 86_400_000)
    const ts = shanghai(yesterday, '23:59')
    expect(isTodoOverdue(open(ts), today)).toBe(true)
    expect(isTodoDueToday(open(ts), today)).toBe(false)
    expect(overdueDays(open(ts), today)).toBe(1)
  })

  it.each(ZONES)('上海明天 09:00 → 既非今日到期也非已过期（设备 %s）', (zone) => {
    vi.stubEnv('TZ', zone)
    const today = todayKey()
    const tomorrow = todoDayKey(Date.now() + 86_400_000)
    const ts = shanghai(tomorrow, '09:00')
    expect(isTodoDueToday(open(ts), today)).toBe(false)
    expect(isTodoOverdue(open(ts), today)).toBe(false)
  })

  it('逾期天数按上海自然日差，跨设备时区不抖动', () => {
    const today = todayKey()
    const threeDaysAgo = todoDayKey(Date.now() - 3 * 86_400_000)
    const ts = shanghai(threeDaysAgo, '12:00')
    for (const zone of ZONES) {
      vi.stubEnv('TZ', zone)
      expect(overdueDays(open(ts), today)).toBe(3)
    }
  })
})
