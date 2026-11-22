// T07 env context buckets, T09 guardrails & memory bridge.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CharaEngine } from '../src/engine.ts'
import type { DialogueMessage } from '../src/host/history.ts'
import { composeEnvContext, dayPeriod, gapBucket, interactionGap, localClock, season } from '../src/prompt/env.ts'
import { composeGuardrails, composeMemoryBridge, DEFAULT_MEMORY_BRIDGE } from '../src/prompt/tail.ts'
import { captureLogger, makeConfig } from './helpers.ts'

const TZ = 'Asia/Shanghai'
const MIN = 60_000
const HOUR = 60 * MIN

describe('T07 env context', () => {
  it('derives the local date, weekday and hour in the configured timezone', () => {
    // 2026-11-21T18:30Z == 2026-11-22 02:30 in Shanghai (Sunday)
    assert.deepEqual(localClock(new Date('2026-11-21T18:30:00Z'), TZ), { date: '2026-11-22', weekday: '星期日', hour: 2, month: 11 })
  })

  it('maps hours to day periods at the bucket boundaries', () => {
    const table: Array<[number, string]> = [
      [4, '深夜'], [5, '清晨'], [8, '上午'], [11, '中午'], [13, '下午'], [17, '傍晚'], [19, '晚上'], [22, '晚上'], [23, '深夜'], [0, '深夜'],
    ]
    for (const [h, p] of table) assert.equal(dayPeriod(h), p, `hour ${h}`)
  })

  it('maps months to seasons', () => {
    assert.deepEqual([1, 3, 5, 6, 8, 9, 11, 12].map(season), ['冬', '春', '春', '夏', '夏', '秋', '秋', '冬'])
  })

  it('maps gaps to buckets', () => {
    assert.equal(gapBucket(29 * MIN), '刚聊过')
    assert.equal(gapBucket(30 * MIN), '几小时前')
    assert.equal(gapBucket(12 * HOUR), '隔了一天')
    assert.equal(gapBucket(48 * HOUR), '好几天没聊')
  })

  const t0 = Date.parse('2026-11-20T00:00:00Z')
  const msgs: DialogueMessage[] = [
    { role: 'user', text: 'a', timestamp: t0 },
    { role: 'assistant', text: 'b', timestamp: t0 + MIN },
    { role: 'user', text: 'c', timestamp: t0 + 3 * HOUR },
  ]

  it('measures the gap between the latest user message and the one before it', () => {
    assert.equal(interactionGap(msgs), 3 * HOUR - MIN)
    // A later assistant/tool step in the same turn must not change the result.
    assert.equal(interactionGap([...msgs, { role: 'assistant', text: 'd', timestamp: t0 + 3 * HOUR + 5_000 }]), 3 * HOUR - MIN)
  })

  it('omits the gap without a previous message or timestamps', () => {
    assert.equal(interactionGap([{ role: 'user', text: 'x', timestamp: t0 }]), undefined)
    assert.equal(interactionGap([{ role: 'assistant', text: 'x' }, { role: 'user', text: 'y', timestamp: t0 }]), undefined)
    const text = composeEnvContext({ now: new Date(t0), timeZone: TZ, messages: [] })
    assert.doesNotMatch(text, /距上次聊天/)
  })

  it('is byte-identical within one period (no minute/second leakage)', () => {
    const at = (iso: string) => composeEnvContext({ now: new Date(iso), timeZone: TZ, messages: msgs })
    // 13:05 and 16:55 Shanghai are both 下午
    assert.equal(at('2026-11-22T05:05:00Z'), at('2026-11-22T08:55:59Z'))
    assert.notEqual(at('2026-11-22T05:05:00Z'), at('2026-11-22T09:00:00Z'))
    assert.equal(
      at('2026-11-22T05:05:00Z'),
      '【现实时间参考】\n日期：2026-11-22 星期日\n时段：下午\n季节：秋\n距上次聊天：几小时前',
    )
  })

  it('engine emits env context only when enabled', () => {
    const now = () => new Date('2026-11-22T05:05:00Z')
    assert.equal(new CharaEngine(makeConfig(), { logger: captureLogger(), now }).envContext(msgs), '')
    assert.match(new CharaEngine(makeConfig({ enableEnvContext: true }), { logger: captureLogger(), now }).envContext(msgs), /时段：下午/)
  })
})

describe('T09 guardrails & memory bridge', () => {
  it('joins post_history_instructions and styleAnchor', () => {
    assert.equal(composeGuardrails(' A ', ' B '), 'A\nB')
    assert.equal(composeGuardrails('', 'B'), 'B')
    assert.equal(composeGuardrails('A', ''), 'A')
    assert.equal(composeGuardrails('', '  '), '')
  })

  it('engine guardrails use the sample card plus styleAnchor', () => {
    const g = new CharaEngine(makeConfig({ styleAnchor: '[写作提醒]' }), { logger: captureLogger() }).guardrails()
    assert.ok(g.startsWith('保持 小满 温和自然'))
    assert.ok(g.endsWith('\n[写作提醒]'))
  })

  it('memory bridge honours the switch and custom prompt', () => {
    assert.equal(composeMemoryBridge(false, DEFAULT_MEMORY_BRIDGE), '')
    assert.equal(composeMemoryBridge(true, ' 自定义 '), '自定义')
    assert.equal(new CharaEngine(makeConfig(), { logger: captureLogger() }).memoryBridge(), DEFAULT_MEMORY_BRIDGE)
  })
})
