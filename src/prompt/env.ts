import type { DialogueMessage } from '../host/history.ts'

const WEEKDAYS: Record<string, string> = {
  Sun: '星期日', Mon: '星期一', Tue: '星期二', Wed: '星期三', Thu: '星期四', Fri: '星期五', Sat: '星期六',
}

export interface LocalClock {
  date: string // YYYY-MM-DD
  weekday: string
  hour: number
  month: number
}

export function localClock(now: Date, timeZone: string): LocalClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(now)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    weekday: WEEKDAYS[get('weekday')] ?? get('weekday'),
    hour: Number(get('hour')) % 24,
    month: Number(get('month')),
  }
}

export function dayPeriod(hour: number): string {
  if (hour >= 5 && hour < 8) return '清晨'
  if (hour >= 8 && hour < 11) return '上午'
  if (hour >= 11 && hour < 13) return '中午'
  if (hour >= 13 && hour < 17) return '下午'
  if (hour >= 17 && hour < 19) return '傍晚'
  if (hour >= 19 && hour < 23) return '晚上'
  return '深夜'
}

/** Northern hemisphere, by month. */
export function season(month: number): string {
  if (month >= 3 && month <= 5) return '春'
  if (month >= 6 && month <= 8) return '夏'
  if (month >= 9 && month <= 11) return '秋'
  return '冬'
}

const MIN = 60_000
const HOUR = 60 * MIN

export function gapBucket(gapMs: number): string {
  if (gapMs < 30 * MIN) return '刚聊过'
  if (gapMs < 12 * HOUR) return '几小时前'
  if (gapMs < 48 * HOUR) return '隔了一天'
  return '好几天没聊'
}

/**
 * Gap between the latest user message and the message before it.
 * Using the user message's own timestamp — not "now" — keeps the value stable
 * across tool steps within one turn. undefined when not computable.
 */
export function interactionGap(messages: readonly DialogueMessage[]): number | undefined {
  let i = messages.length - 1
  while (i >= 0 && messages[i]?.role !== 'user') i--
  if (i < 1) return undefined
  const cur = messages[i]?.timestamp
  const prev = messages[i - 1]?.timestamp
  if (cur === undefined || prev === undefined) return undefined
  return Math.max(0, cur - prev)
}

export function composeEnvContext(opts: {
  now: Date
  timeZone: string
  messages: readonly DialogueMessage[]
  weather?: string | undefined
}): string {
  const c = localClock(opts.now, opts.timeZone)
  const lines = [
    '【现实时间参考】',
    `日期：${c.date} ${c.weekday}`,
    `时段：${dayPeriod(c.hour)}`,
    `季节：${season(c.month)}`,
  ]
  const gap = interactionGap(opts.messages)
  if (gap !== undefined) lines.push(`距上次聊天：${gapBucket(gap)}`)
  if (opts.weather) lines.push(`天气：${opts.weather}`)
  return lines.join('\n')
}
