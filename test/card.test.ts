// T01 card loading & macros, T08 portable paths, T11 core template.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { normalizeCard } from '../src/card/normalize.ts'
import { compileCard, parseCardBytes } from '../src/engine.ts'
import { resolveMacros } from '../src/macro.ts'
import { CORE_HEADERS } from '../src/prompt/core.ts'
import { silentLogger } from '../src/util/log.ts'
import { resolvePortablePath } from '../src/util/path.ts'
import { collapseCjkSpacing, normalizeText } from '../src/util/text.ts'
import { SAMPLE_CARD, cardJson, entry, makeConfig } from './helpers.ts'

const LEFTOVER = /\{\{\s*(char|user|original)\s*\}\}/i
const sampleRaw = () => parseCardBytes(SAMPLE_CARD, readFileSync(SAMPLE_CARD))

describe('T08 portable paths', () => {
  const home = resolve('/home/u')
  const dsh = resolve('/data/dsh')
  const cwd = resolve('/work')

  it('expands ~ and ~/', () => {
    assert.equal(resolvePortablePath('~', { home, env: {}, cwd }), home)
    assert.equal(resolvePortablePath('~/a/b.json', { home, env: {}, cwd }), resolve(home, 'a/b.json'))
  })

  it('expands ${DSH_HOME} and $DSH_HOME', () => {
    const env = { DSH_HOME: dsh }
    assert.equal(resolvePortablePath('${DSH_HOME}/card.json', { home, env, cwd }), resolve(dsh, 'card.json'))
    assert.equal(resolvePortablePath('$DSH_HOME/card.json', { home, env, cwd }), resolve(dsh, 'card.json'))
  })

  it('resolves relative paths against DSH_HOME, else cwd', () => {
    assert.equal(resolvePortablePath('card/x.json', { home, env: { DSH_HOME: dsh }, cwd }), resolve(dsh, 'card/x.json'))
    assert.equal(resolvePortablePath('card/x.json', { home, env: {}, cwd }), resolve(cwd, 'card/x.json'))
  })

  it('throws when DSH_HOME is referenced but unset', () => {
    assert.throws(() => resolvePortablePath('${DSH_HOME}/x', { home, env: {}, cwd }), /DSH_HOME/)
  })

  it('accepts Windows drive paths with backslashes', { skip: process.platform !== 'win32' }, () => {
    assert.equal(resolvePortablePath('C:\\data\\card.json', { home, env: {}, cwd }), 'C:\\data\\card.json')
  })
})

describe('T01 card loading & macros', () => {
  it('normalises BOM and CRLF', () => {
    assert.equal(normalizeText('\uFEFFa\r\nb\rc'), 'a\nb\nc')
  })

  it('parses a BOM + CRLF card file', () => {
    const bytes = Buffer.from('\uFEFF' + cardJson({ description: 'x\r\ny' }).replace(/,/g, ',\r\n'), 'utf8')
    const card = normalizeCard(parseCardBytes('c.json', bytes))
    assert.equal(card.name, '测试')
    assert.equal(card.description, 'x\ny')
  })

  it('replaces macros case-insensitively and keeps unknown ones', () => {
    const unknown: string[] = []
    const out = resolveMacros('{{Char}}|{{USER}}|{{ user }}|{{original}}x|{{random}}', { char: '小满', user: '你' }, {
      onUnknown: (m) => unknown.push(m),
    })
    assert.equal(out, '小满|你|你|x|{{random}}')
    assert.deepEqual(unknown, ['{{random}}'])
  })

  it('leaves no supported macro in any model-visible text of the sample card', () => {
    const c = compileCard(sampleRaw(), makeConfig(), silentLogger)
    assert.equal(c.name, '小满')
    for (const text of [c.core, c.guardrails, ...c.greetings, ...c.dynamic.map((d) => d.entry.content)]) {
      assert.doesNotMatch(text, LEFTOVER)
    }
    assert.match(c.core, /小满/)
  })

  it('honours charNameOverride and userName', () => {
    const c = compileCard(sampleRaw(), makeConfig({ charNameOverride: 'Komachi', userName: '阿明' }), silentLogger)
    assert.match(c.core, /Komachi 的名字叫/)
    assert.match(c.core, /阿明/)
  })

  it('accepts flat V1 cards and rejects non-cards', () => {
    assert.equal(normalizeCard({ name: 'V1', description: 'd' }).description, 'd')
    assert.throws(() => normalizeCard({ foo: 1 }), /name/)
    assert.throws(() => normalizeCard([]), /object/)
  })

  it('rejects malformed PNG cards cleanly', () => {
    assert.throws(() => parseCardBytes('card.PNG', Buffer.alloc(0)), /PNG/)
  })
})

describe('T11 core template', () => {
  const sample = () => compileCard(sampleRaw(), makeConfig(), silentLogger)

  it('renders blocks in the fixed core template order', () => {
    const { core } = sample()
    const idx = [
      core.indexOf('你是陪伴日常聊天的朋友'),
      core.indexOf(CORE_HEADERS.description),
      core.indexOf(CORE_HEADERS.personality),
      core.indexOf(CORE_HEADERS.scenario),
      core.indexOf('【日常节奏准则】'), // constant entry #1, after_char
      core.indexOf(CORE_HEADERS.impression),
      core.indexOf(CORE_HEADERS.examples),
    ]
    assert.ok(idx.every((i) => i >= 0), `missing block: ${idx}`)
    assert.deepEqual([...idx].sort((a, b) => a - b), idx)
    assert.ok(core.startsWith('你是陪伴日常聊天的朋友'))
  })

  it('splits mes_example on <START> and drops the marker', () => {
    const { core } = sample()
    assert.doesNotMatch(core, /<START>/i)
    assert.match(core, /你: 今晚估计又要加班改文档了/)
  })

  it('puts only constant entries in core', () => {
    const { core } = sample()
    assert.doesNotMatch(core, /【城市漫游去处】/)
  })

  it('places before_char constants first and omits empty blocks', () => {
    const c = compileCard(
      JSON.parse(cardJson({
        description: 'D',
        character_book: { entries: [entry(1, [], 'BEFORE', { constant: true, position: 'before_char' }), entry(2, [], 'AFTER', { constant: true })] },
      })),
      makeConfig(),
      silentLogger,
    )
    assert.equal(c.core, `BEFORE\n\n${CORE_HEADERS.description}\nD\n\nAFTER`)
  })

  it('includeImpression=false removes the impression block', () => {
    const c = compileCard(sampleRaw(), makeConfig({ includeImpression: false }), silentLogger)
    assert.ok(!c.core.includes(CORE_HEADERS.impression))
  })

  it('normalizeCjkSpacing is opt-in', () => {
    assert.equal(collapseCjkSpacing('小满 的名字 abc 你 好'), '小满的名字 abc 你好')
    assert.match(sample().core, /小满 的名字/)
    assert.match(compileCard(sampleRaw(), makeConfig({ normalizeCjkSpacing: true }), silentLogger).core, /小满的名字/)
  })

  it('is byte-stable across compilations', () => {
    assert.equal(sample().coreHash, sample().coreHash)
    assert.equal(sample().core, sample().core)
  })
})
