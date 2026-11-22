// T04 history isolation, T05 lazy reload, T06 scope routing.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { LazyFile } from '../src/card/lazy-file.ts'
import { CharaEngine } from '../src/engine.ts'
import { extractDialogueHistory, mergePendingUserMessages } from '../src/host/history.ts'
import { createScopeRouter, type ScopeRules } from '../src/host/scope.ts'
import { SAMPLE_CARD, MemFs, captureLogger, cardJson, makeConfig } from './helpers.ts'

const REAL_EVENTS = JSON.parse(
  readFileSync(new URL('./fixtures/real-dsh-session-events.json', import.meta.url), 'utf8'),
) as unknown[]

describe('T04 history isolation', () => {
  const events = [
    { role: 'system', content: '书店 手账 海边' },
    { role: 'user', content: '你好', timestamp: 1_700_000_000 },
    { type: 'user/message', time: 1_700_000_001_000, data: { id: 'rc1', role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '书店 手账 海边' }] } },
    { type: 'user/message', time: 1_700_000_002_000, data: { id: 'tc1', role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: '书店 手账 海边' }] } },
    { type: 'user/message', time: 1_700_000_002_500, data: { id: 'rm1', role: 'user', source: { kind: 'reme-memory', form: 'instructions' }, content: [{ type: 'text', text: '# 长期记忆 书店 手账 海边' }] } },
    { type: 'tool/result', time: 1_700_000_003_000, data: { message: { role: 'tool', content: [{ type: 'text', text: '书店' }] } } },
    { role: 'tool', content: '海边' },
    { role: 'assistant', content: [{ type: 'text', text: '<think>想想手账</think>嗨' }, { type: 'tool-call', id: 'c1', name: 't', arguments: '{"q":"书店"}' }] },
    { type: 'assistant/message', time: 1_700_000_004_000, data: { message: { id: 'a1', role: 'assistant', content: [{ type: 'reasoning', text: '手账 书店' }] } } },
    { type: 'user/message', time: Date.parse('2026-11-22T00:00:00Z'), data: { id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '在吗<think>海边' }] } },
  ]

  it('keeps only real user/assistant plain text without synthetic user messages or reasoning', () => {
    assert.deepEqual(extractDialogueHistory(events, 50), [
      { role: 'user', text: '你好', timestamp: 1_700_000_000_000 },
      { role: 'assistant', text: '嗨' },
      { id: 'u2', role: 'user', text: '在吗', timestamp: Date.parse('2026-11-22T00:00:00Z') },
    ])
  })

  it('returns only the last N messages', () => {
    assert.deepEqual(extractDialogueHistory(events, 1).map((m) => m.text), ['在吗'])
    assert.deepEqual(extractDialogueHistory(events, 0), [])
  })

  it('system / tool / synthetic / reasoning keywords never trigger the lorebook', () => {
    const engine = new CharaEngine(makeConfig(), { logger: captureLogger() })
    assert.equal(engine.dynamicLorebook(extractDialogueHistory(events, 50)), '')
  })

  it('parses the real @deepseek-ai/dsh@0.2.2-rc.5 session fixture accurately', () => {
    const msgs = extractDialogueHistory(REAL_EVENTS, 50)
    assert.deepEqual(
      msgs.map((m) => [m.role, m.text]),
      [
        ['user', '下雨了，在干嘛呢'],
        ['assistant', '刚从外面逛回来呢，今天下雨街上挺安静的~'],
        ['user', '晚饭吃什么呀'],
        ['assistant', '想吃盐面包配热红茶！'],
      ],
    )
    assert.ok(msgs.every((m) => typeof m.timestamp === 'number' && typeof m.id === 'string'))

    // Verify reasoning / tool-call / tool-result / runtime-context containing "手账/书店/海边" did NOT leak.
    const engine = new CharaEngine(makeConfig(), { logger: captureLogger() })
    const lore = engine.dynamicLorebook(msgs)
    assert.match(lore, /城市漫游去处/) // #2 from "在干嘛"
    assert.match(lore, /自然与短途出行/) // #3 from "下雨"
    assert.match(lore, /饮食与厨房日常/) // #4 from "晚饭/面包"
    assert.doesNotMatch(lore, /居家与手账习惯/) // #5 ("手账" only appeared in reasoning/tool/runtime-context!)
  })

  it('merges pending claimed user messages without duplicating committed ones', () => {
    const committed = extractDialogueHistory(REAL_EVENTS, 50)
    const alreadyCommitted = {
      message: { id: committed[0]!.id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '下雨了，在干嘛呢' }] },
      time: 9_999_999_999_999,
    }
    const synthetic = {
      message: { id: 'syn-1', role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: '手账' }] },
      time: 2_000_000_000_000,
    }
    const fresh = {
      message: { id: 'new-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '去海边吧' }] },
      time: 2_000_000_001_000,
    }
    const merged = mergePendingUserMessages(committed, [alreadyCommitted, synthetic, fresh], 50)
    assert.equal(merged.length, committed.length + 1)
    assert.equal(merged.at(-1)?.text, '去海边吧')
    assert.equal(merged.at(-1)?.timestamp, 2_000_000_001_000)
  })
})

describe('T05 lazy stat reload', () => {
  const P = '/cards/c.json'

  const setup = (intervalMs = 0, now?: () => number) => {
    const fs = new MemFs()
    const logger = captureLogger()
    const file = new LazyFile({
      path: P, fs, logger, statIntervalMs: intervalMs, label: 'card',
      compile: (b) => JSON.parse(b.toString('utf8')) as { v: number },
      ...(now ? { now } : {}),
    })
    return { fs, logger, file }
  }

  it('reads once while unchanged and reloads after modification', () => {
    const { fs, file } = setup()
    fs.write(P, '{"v":1}')
    assert.equal(file.get()?.v, 1)
    assert.equal(file.get()?.v, 1)
    assert.equal(fs.reads, 1)
    assert.equal(fs.stats, 2)
    fs.write(P, '{"v":22}')
    assert.equal(file.get()?.v, 22)
    assert.equal(fs.reads, 2)
  })

  it('keeps last-known-good on broken JSON and warns once', () => {
    const { fs, file, logger } = setup()
    fs.write(P, '{"v":1}')
    file.get()
    fs.write(P, '{"v":')
    assert.equal(file.get()?.v, 1)
    assert.equal(file.get()?.v, 1)
    assert.equal(logger.count('warn'), 1)
    assert.equal(fs.reads, 2, 'same broken signature is not re-read')
    fs.write(P, '{"v":3}')
    assert.equal(file.get()?.v, 3)
  })

  it('keeps last-known-good when the file disappears', () => {
    const { fs, file, logger } = setup()
    fs.write(P, '{"v":1}')
    file.get()
    fs.remove(P)
    assert.equal(file.get()?.v, 1)
    assert.equal(logger.count('warn'), 1)
  })

  it('cold-start failure degrades to undefined and recovers once fixed', () => {
    const { fs, file, logger } = setup()
    assert.equal(file.get(), undefined)
    assert.equal(logger.count('error'), 1)
    fs.write(P, '{"v":5}')
    assert.equal(file.get()?.v, 5)
  })

  it('statCheckIntervalMs throttles stat calls', () => {
    let t = 0
    const { fs, file } = setup(1000, () => t)
    fs.write(P, '{"v":1}')
    file.get()
    t = 500
    file.get()
    assert.equal(fs.stats, 1)
    t = 1500
    file.get()
    assert.equal(fs.stats, 2)
  })

  it('engine injects nothing until the card loads, then hot-reloads', () => {
    const fs = new MemFs()
    const path = resolve('/cards/r.json')
    const engine = new CharaEngine(makeConfig({ cardPath: path }), { logger: captureLogger(), fs })
    assert.equal(engine.core(), '')
    assert.equal(engine.guardrails(), '')
    assert.equal(engine.memoryBridge(), '')
    fs.write(path, readFileSync(SAMPLE_CARD, 'utf8'))
    assert.match(engine.core(), /小满/)
    fs.write(path, cardJson({ name: '新名字', description: '新卡' }))
    assert.match(engine.core(), /新卡/)
  })
})

describe('T06 scope routing', () => {
  const base: ScopeRules = {
    scopeMode: 'scoped',
    workspacePrefixes: [resolve('/srv/companion')],
    sessionPrefixes: ['im:qq:', 'companion-'],
    excludeWorkspaces: [resolve('/srv/companion/code')],
    excludeSessions: ['companion-subtask'],
    skipSubagents: true,
  }
  const r = createScopeRouter(base)

  it('global mode allows everything except subagents', () => {
    const g = createScopeRouter({ ...base, scopeMode: 'global' })
    assert.equal(g.allows({}), true)
    assert.equal(g.allows({ isSubagent: true }), false)
    assert.equal(createScopeRouter({ ...base, scopeMode: 'global', skipSubagents: false }).allows({ isSubagent: true }), true)
  })

  it('scoped mode matches workspace prefixes on directory boundaries', () => {
    assert.equal(r.allows({ workspace: resolve('/srv/companion') }), true)
    assert.equal(r.allows({ workspace: resolve('/srv/companion/chat') }), true)
    assert.equal(r.allows({ workspace: resolve('/srv/companion2') }), false)
    assert.equal(r.allows({ workspace: resolve('/srv/project') }), false)
  })

  it('exclusions win over inclusions', () => {
    assert.equal(r.allows({ workspace: resolve('/srv/companion/code/app') }), false)
    assert.equal(r.allows({ sessionId: 'companion-subtask-1' }), false)
  })

  it('matches session prefixes and workspace regex', () => {
    assert.equal(r.allows({ sessionId: 'im:qq:12345' }), true)
    assert.equal(r.allows({ sessionId: 'im:tg:1' }), false)
    const rx = createScopeRouter({ ...base, workspacePrefixes: [], workspaceRegex: 'chat-\\d+$' })
    assert.equal(rx.allows({ workspace: resolve('/x/chat-42') }), true)
  })

  it('rejects when scope facts are missing or the caller is a subagent', () => {
    assert.equal(r.allows({}), false)
    assert.equal(r.allows({ sessionId: 'im:qq:1', isSubagent: true }), false)
  })

  it('compares case-insensitively on Windows', () => {
    const w = createScopeRouter({ ...base, workspacePrefixes: ['C:\\Users\\Me\\Companion'], excludeWorkspaces: [] }, 'win32')
    assert.equal(w.allows({ workspace: 'c:\\users\\me\\companion\\chat' }), process.platform === 'win32')
  })
})
