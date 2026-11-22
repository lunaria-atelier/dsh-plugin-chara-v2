// I01 core byte-stability, I02 zero session pollution, I03 degrade without sessions,
// plus host adapter contracts (inject array, sync section.text, claimed first-turn,
// waterfall stripping, conflict warnings, context channel, SessionHeader scope, standby mode).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import {
  apply,
  type AssembledSection,
  type ContextSpec,
  type HostBridge,
  type HostContext,
  inject,
  type PromptPresentation,
  SECTION,
  type SectionSpec,
} from '../src/index.ts'
import { DEFAULT_MEMORY_BRIDGE } from '../src/prompt/tail.ts'
import { SAMPLE_CARD, captureLogger, deepFreeze } from './helpers.ts'

/** Mock of ctx.systemPrompt + Cordis event bus (sync section.text + async assemble waterfall). */
function mockHost(extra: {
  services?: Record<string, unknown>
  withContextApi?: boolean
  initialSections?: SectionSpec[]
} = {}) {
  const specs: SectionSpec[] = [...(extra.initialSections ?? [])]
  const contexts: ContextSpec[] = []
  const listeners = new Map<string, Array<(...args: any[]) => any>>()
  const services = extra.services ?? {}

  const ctx: HostContext = {
    systemPrompt: {
      section: (s) => { specs.push(s) },
      ...(extra.withContextApi ? { context: (c) => { contexts.push(c) } } : {}),
    },
    get: (key) => services[key],
    on: (ev, fn) => {
      const list = listeners.get(ev) ?? []
      list.push(fn)
      listeners.set(ev, list)
    },
  }

  const emit = (ev: string, payload: unknown) => {
    for (const fn of listeners.get(ev) ?? []) fn(payload)
  }

  const sortSpecs = <T extends SectionSpec>(list: T[]) =>
    [...list].sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  const assemble = async (assembly?: unknown): Promise<{ sections: AssembledSection[]; contexts: AssembledSection[] }> => {
    const rawSections: AssembledSection[] = sortSpecs(specs).map((s) => {
      const text = s.text(assembly)
      assert.equal(typeof text, 'string', `section "${s.name}" text() must be synchronous string`)
      return { name: s.name, text, interpolate: s.interpolate }
    })
    const rawContexts: AssembledSection[] = sortSpecs(contexts).map((c) => {
      const text = c.text(assembly)
      assert.equal(typeof text, 'string', `context "${c.name}" text() must be synchronous string`)
      return { name: c.name, text, interpolate: c.interpolate }
    })

    const presentation: PromptPresentation = { sections: rawSections, contexts: rawContexts, variables: {} }
    const wf = listeners.get('system-prompt/assemble') ?? []
    const run = async (i: number): Promise<PromptPresentation> =>
      i < wf.length ? wf[i]!(presentation, assembly, () => run(i + 1)) : presentation
    const final = await run(0)

    return {
      sections: final.sections.filter((s) => s.text.length > 0),
      contexts: (final.contexts ?? []).filter((c) => c.text.length > 0),
    }
  }

  return { ctx, specs, contexts, emit, assemble }
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const textOf = (sections: AssembledSection[], name: string) => sections.find((s) => s.name === name)?.text
const arrayBridge = (events: unknown[], scope = {}): HostBridge => ({ scope: () => scope, events: () => events })

const DIALOGUE = ['下雨了，在干嘛呢', '刚从唱片店出来呢', '晚饭吃什么', '想试着做咖喱', '周末一起去海边吧']

describe('host integration', () => {
  it('declares inject as a Cordis string array', () => {
    assert.deepEqual(inject, ['systemPrompt'])
  })

  it('I01: core is byte-identical across 5 rounds and every section sets interpolate:false', async () => {
    const events: unknown[] = []
    const { ctx, specs, assemble } = mockHost()
    apply(ctx, { cardPath: SAMPLE_CARD }, { bridge: arrayBridge(events), logger: captureLogger() })

    const hashes = new Set<string>()
    const lore: string[] = []
    for (const [i, line] of DIALOGUE.entries()) {
      events.push({ role: i % 2 ? 'assistant' : 'user', content: line })
      const { sections } = await assemble()
      hashes.add(sha(textOf(sections, SECTION.core) ?? ''))
      lore.push(textOf(sections, SECTION.lorebook) ?? '')
    }
    assert.equal(hashes.size, 1)
    assert.ok(specs.length >= 3 && specs.every((s) => s.interpolate === false))
    assert.deepEqual(specs.map((s) => [s.name, s.order]), [
      [SECTION.core, 10],
      [SECTION.memoryBridge, 5100],
      [SECTION.lorebook, 10250],
      [SECTION.guardrails, 10300],
    ])
    assert.match(lore[0]!, /城市漫游去处/)
    assert.match(lore[0]!, /自然与短途出行/)
  })

  it('renders sections in waterfall order, env included when enabled', async () => {
    const { ctx, assemble } = mockHost()
    apply(ctx, { cardPath: SAMPLE_CARD, enableEnvContext: true, timezone: 'Asia/Shanghai' }, {
      bridge: arrayBridge([{ role: 'user', content: '下雨了，在干嘛呢' }]),
      logger: captureLogger(),
      now: () => new Date('2026-11-22T05:05:00Z'),
    })
    const { sections } = await assemble()
    assert.deepEqual(sections.map((s) => s.name), [SECTION.core, SECTION.memoryBridge, SECTION.lorebook, SECTION.env, SECTION.guardrails])
    assert.equal(textOf(sections, SECTION.memoryBridge), DEFAULT_MEMORY_BRIDGE)
  })

  it('I02: never mutates or appends to the session event log (surface.nodes + eventAt path)', async () => {
    const events = deepFreeze([
      {
        type: 'user/message',
        seq: 0,
        time: 1_700_000_000_000,
        data: { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '下雨了，在干嘛呢' }] },
      },
      {
        type: 'assistant/message',
        seq: 1,
        time: 1_700_000_001_000,
        data: { message: { id: 'a1', role: 'assistant', content: [{ type: 'text', text: '在老街听雨呢' }] } },
      },
    ])
    const before = JSON.stringify(events)
    const session = deepFreeze({
      id: 's1',
      header: { version: 4, id: 's1', createdAt: 1_700_000_000_000, isSeeded: false },
      surface: { nodes: [0, 1] },
      eventAt: (seq: number) => events[seq],
      append: () => { throw new Error('must not write to sessions') },
    })
    const { ctx, assemble } = mockHost()
    apply(ctx, { cardPath: SAMPLE_CARD }, { logger: captureLogger() })
    const { sections } = await assemble({ agent: { id: 's1', session } })
    assert.match(textOf(sections, SECTION.lorebook) ?? '', /城市漫游去处/)
    assert.equal(JSON.stringify(events), before)
    assert.equal(events.length, 2)
  })

  it('triggers lorebook on first turn via agent/inbox/claimed before user/message is committed', async () => {
    const log: unknown[] = []
    const session = {
      id: 'im-new-1',
      header: { version: 4, id: 'im-new-1', createdAt: 1_700_000_000_000, isSeeded: false },
      snapshotEvents: () => log,
    }
    const agent = { id: 'im-new-1', session }
    const { ctx, emit, assemble } = mockHost()
    apply(ctx, { cardPath: SAMPLE_CARD }, { logger: captureLogger() })

    const msg = { id: 'm1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '下雨了，在干嘛呢' }] }
    // Turn 1 Step 1: claimed before session has user/message
    emit('agent/inbox/claimed', { agent, message: msg, turn: 1 })
    const step1 = await assemble({ agent })
    const lore1 = textOf(step1.sections, SECTION.lorebook) ?? ''
    assert.match(lore1, /城市漫游去处/)
    assert.match(lore1, /自然与短途出行/)

    // Turn 1 Step 2: msg is now committed in session; deduped cleanly
    log.push({ type: 'user/message', seq: 0, time: 1_700_000_000_000, data: msg })
    const step2 = await assemble({ agent })
    assert.equal(textOf(step2.sections, SECTION.lorebook), lore1)
  })

  it('strips harness:identity and stripSections only within scope, and warns once on host persona', async () => {
    const hostSections: SectionSpec[] = [
      { name: 'harness:identity', order: -1000, interpolate: false, text: () => 'You are an AI agent powered by DeepSeek Harness.' },
      { name: 'deployment:persona-prefix', order: 0, interpolate: false, text: () => 'You are a coding agent.' },
      { name: 'app:web-surface', order: 10100, interpolate: false, text: () => 'Web GUI' },
    ]
    const logger = captureLogger()
    const { ctx, assemble } = mockHost({ initialSections: hostSections })
    apply(
      ctx,
      {
        cardPath: SAMPLE_CARD,
        scopeMode: 'scoped',
        workspacePrefixes: [resolve('/srv/companion')],
        stripHarnessIdentity: true,
        stripSections: ['app:web-surface'],
      },
      { logger },
    )

    // Matching scope: strips harness:identity + app:web-surface, warns once about unstripped deployment:persona-prefix
    const chatAgent = { id: 'a1', session: { id: 'a1', header: { cwd: resolve('/srv/companion') }, snapshotEvents: () => [] } }
    const hit1 = await assemble({ agent: chatAgent })
    assert.equal(textOf(hit1.sections, 'harness:identity'), undefined)
    assert.equal(textOf(hit1.sections, 'app:web-surface'), undefined)
    assert.ok(textOf(hit1.sections, SECTION.core))
    await assemble({ agent: chatAgent })
    assert.equal(logger.count('warn'), 1)

    // Non-matching scope: leaves host sections intact
    const codeAgent = { id: 'a2', session: { id: 'a2', header: { cwd: resolve('/srv/code') }, snapshotEvents: () => [] } }
    const miss = await assemble({ agent: codeAgent })
    assert.ok(textOf(miss.sections, 'harness:identity'))
    assert.ok(textOf(miss.sections, 'app:web-surface'))
    assert.equal(textOf(miss.sections, SECTION.core), undefined)
  })

  it('distinguishes origin=subagent from ordinary parentSession fork and prefers workingDirectory service', async () => {
    const wdMap = new Map<unknown, string>()
    const { ctx, assemble } = mockHost({
      services: { workingDirectory: { get: (s: unknown) => wdMap.get(s) } },
    })
    apply(ctx, { cardPath: SAMPLE_CARD, scopeMode: 'scoped', workspacePrefixes: [resolve('/srv/companion')] }, { logger: captureLogger() })

    const forkSession = {
      id: 'fork-1',
      header: { version: 4, id: 'fork-1', cwd: resolve('/srv/other'), parentSession: 'root-1', isSeeded: true },
      snapshotEvents: () => [],
    }
    wdMap.set(forkSession, resolve('/srv/companion/chat'))
    const forkOut = await assemble({ agent: { id: 'fork-1', session: forkSession } })
    assert.ok(textOf(forkOut.sections, SECTION.core), 'ordinary fork in companion workingDirectory should be allowed')

    const subSession = {
      id: 'sub-1',
      header: { version: 4, id: 'sub-1', cwd: resolve('/srv/companion'), parentSession: 'root-1', origin: 'subagent', delegationDepth: 1 },
      snapshotEvents: () => [],
    }
    const subOut = await assemble({ agent: { id: 'sub-1', session: subSession } })
    assert.deepEqual(subOut.sections, [], 'origin=subagent must be skipped')
  })

  it('supports dynamicChannel="context" with transient wrapper and required:true', async () => {
    const { ctx, contexts, assemble } = mockHost({ withContextApi: true })
    apply(ctx, { cardPath: SAMPLE_CARD, dynamicChannel: 'context', enableEnvContext: true, timezone: 'Asia/Shanghai' }, {
      bridge: arrayBridge([{ role: 'user', content: '下雨了，在干嘛呢' }]),
      logger: captureLogger(),
      now: () => new Date('2026-11-22T05:05:00Z'),
    })
    assert.deepEqual(contexts.map((c) => [c.name, c.required, c.interpolate]), [
      [SECTION.lorebook, true, false],
      [SECTION.env, true, false],
    ])
    const res = await assemble()
    assert.equal(textOf(res.sections, SECTION.lorebook), undefined)
    const dynCtx = textOf(res.contexts, SECTION.lorebook) ?? ''
    assert.match(dynCtx, /^<chara_transient_context>\n[\s\S]*城市漫游去处[\s\S]*\n<\/chara_transient_context>$/)
  })

  it('I03: degrades without a sessions service', async () => {
    const { ctx, assemble } = mockHost()
    apply(ctx, { cardPath: SAMPLE_CARD }, { logger: captureLogger() })
    const { sections } = await assemble({})
    assert.deepEqual(sections.map((s) => s.name), [SECTION.core, SECTION.memoryBridge, SECTION.guardrails])
  })

  it('swallows a throwing history source', async () => {
    const { ctx, assemble } = mockHost()
    const bridge: HostBridge = { scope: () => ({}), events: () => { throw new Error('boom') } }
    apply(ctx, { cardPath: SAMPLE_CARD }, { bridge, logger: captureLogger() })
    assert.equal((await assemble()).sections.length, 3)
  })

  it('injects nothing outside the configured scope', async () => {
    const { ctx, assemble } = mockHost()
    apply(ctx, { cardPath: SAMPLE_CARD, scopeMode: 'scoped', workspacePrefixes: [resolve('/srv/companion')] }, {
      bridge: arrayBridge([], { workspace: resolve('/srv/code') }),
      logger: captureLogger(),
    })
    assert.deepEqual((await assemble()).sections, [])
  })

  it('does not register disabled sections', () => {
    const { ctx, specs } = mockHost()
    apply(ctx, { cardPath: SAMPLE_CARD, enableMemoryBridge: false, enableDynamicLorebook: false }, { logger: captureLogger() })
    assert.deepEqual(specs.map((s) => s.name), [SECTION.core, SECTION.guardrails])
  })

  it('enters clean standby mode when cardPath is not yet configured', async () => {
    const { ctx, assemble } = mockHost()
    const logger = captureLogger()
    const engine = apply(ctx, {}, { bridge: arrayBridge([]), logger })
    assert.deepEqual((await assemble()).sections, [])
    assert.equal(logger.count('error'), 0)
    assert.equal(engine.diagnostics().cardPath, '')
  })

  it('cold start with a missing card does not throw and injects nothing', async () => {
    const { ctx, assemble } = mockHost()
    const logger = captureLogger()
    apply(ctx, { cardPath: resolve('/definitely/missing/card.json') }, { bridge: arrayBridge([]), logger })
    assert.deepEqual((await assemble()).sections, [])
    assert.equal(logger.count('error'), 1)
  })

  it('rejects invalid configuration with a readable error', () => {
    const { ctx } = mockHost()
    assert.throws(() => apply(ctx, { cardPath: 123 }, { logger: captureLogger() }))
    assert.throws(() => apply(ctx, { cardPath: SAMPLE_CARD, timezone: 'Mars/Base' }, { logger: captureLogger() }), /timezone/)
    assert.throws(() => apply(ctx, { cardPath: SAMPLE_CARD, workspaceRegex: '(' }, { logger: captureLogger() }), /workspaceRegex/)
  })
})
