// T02 matching on the sample card + synthetic key features, T03 budget, T10 recursion.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { normalizeBook } from '../src/card/normalize.ts'
import { compileCard, parseCardBytes } from '../src/engine.ts'
import { compileEntry, compileKey, entryMatches, MAX_REGEX_SOURCE, toScanText } from '../src/lorebook/match.ts'
import { activateEntries, applyBudget } from '../src/lorebook/select.ts'
import { DEFAULT_TOKEN_COEFFICIENTS, estimateTokens } from '../src/lorebook/tokens.ts'
import { silentLogger } from '../src/util/log.ts'
import { SAMPLE_CARD, entry, makeConfig } from './helpers.ts'

const compiled = (entries: unknown[]) => normalizeBook({ entries }).entries.map(compileEntry)
const ids = (list: Array<{ id: number }>) => list.map((e) => e.id)
const NO_RECURSION = { recursive: false, maxRecursionDepth: 0 }

describe('T02 sample card matching', () => {
  const card = compileCard(parseCardBytes(SAMPLE_CARD, readFileSync(SAMPLE_CARD)), makeConfig(), silentLogger)
  const hit = (text: string) => ids(activateEntries(card.dynamic, text, NO_RECURSION)).sort((a, b) => a - b)

  it('has 1 constant (in core) + 5 dynamic entries', () => {
    assert.deepEqual(ids(card.dynamic.map((c) => c.entry)), [2, 3, 4, 5, 6])
  })

  const cases: Array<[string, number[]]> = [
    ['下雨了，在干嘛呢', [2, 3]],
    ['今天整理了新手账', [5]],
    ['晚饭吃什么好呢', [4]],
    ['周末一起去海边吧', [2, 3, 6]],
    ['今天好累', []],
  ]
  for (const [text, expected] of cases) {
    it(`"${text}" -> [${expected}]`, () => assert.deepEqual(hit(text), expected))
  }
})

describe('T02 synthetic key features', () => {
  const t = toScanText

  it('case_sensitive controls plain-key matching', () => {
    assert.equal(compileKey('Komachi', true)!(t('komachi')), false)
    assert.equal(compileKey('Komachi', true)!(t('hi Komachi')), true)
    assert.equal(compileKey('komachi', false)!(t('KOMACHI!')), true)
  })

  it('supports /regex/flags keys and skips invalid or oversized ones', () => {
    assert.equal(compileKey('/手账|台灯/', false)!(t('打开台灯')), true)
    assert.equal(compileKey('/hello/i', true)!(t('HELLO')), true)
    assert.equal(compileKey('/hello/', true)!(t('HELLO')), false)
    assert.equal(compileKey('/([/', false), undefined)
    assert.equal(compileKey(`/${'a'.repeat(MAX_REGEX_SOURCE + 1)}/`, false), undefined)
    const c = compileEntry(normalizeBook({ entries: [entry(1, ['/([/', '书店'], 'x')] }).entries[0]!)
    assert.deepEqual(c.invalidKeys, ['/([/'])
    assert.equal(entryMatches(c, t('去书店')), true)
  })

  it('global-flag regex stays stateless across calls', () => {
    const m = compileKey('/雨/g', false)!
    assert.equal(m(t('下雨')), true)
    assert.equal(m(t('下雨')), true)
  })

  const logicCases: Array<[string | number, string, boolean]> = [
    ['AND_ANY', '海边 夕阳', true],
    ['AND_ANY', '海边', false],
    ['AND_ALL', '海边 夕阳 电车', true],
    ['AND_ALL', '海边 夕阳', false],
    ['NOT_ANY', '海边', true],
    ['NOT_ANY', '海边 电车', false],
    ['NOT_ALL', '海边 夕阳', true],
    ['NOT_ALL', '海边 夕阳 电车', false],
    [3, '海边 夕阳 电车', true], // numeric ST export = AND_ALL
  ]
  for (const [logic, text, expected] of logicCases) {
    it(`selective ${logic}: "${text}" -> ${expected}`, () => {
      const [c] = compiled([
        entry(1, ['海边'], 'x', { selective: true, secondary_keys: ['夕阳', '电车'], extensions: { selectiveLogic: logic } }),
      ])
      assert.equal(entryMatches(c!, t(text)), expected)
    })
  }

  it('selective without secondary keys behaves like a plain entry', () => {
    const [c] = compiled([entry(1, ['海边'], 'x', { selective: true })])
    assert.equal(entryMatches(c!, t('海边')), true)
  })
})

describe('T03 token budget', () => {
  const k = { cjk: 1, other: 0.35 }
  const entries = normalizeBook({
    entries: [
      entry(1, ['k'], 'a'.repeat(100), { priority: 10, insertion_order: 30 }), // 35
      entry(2, ['k'], 'b'.repeat(100), { priority: 20, insertion_order: 20 }), // 35
      entry(3, ['k'], 'c'.repeat(300), { priority: 20, insertion_order: 10 }), // 105
    ],
  }).entries

  it('selects by priority desc -> insertion_order asc, outputs in insertion order', () => {
    const r = applyBudget(entries, 150, k)
    assert.deepEqual(ids(r.selected), [3, 2])
    assert.deepEqual(ids(r.dropped), [1])
    assert.equal(r.usedTokens, 140)
  })

  it('skips an oversized entry and keeps trying later ones (no truncation)', () => {
    const r = applyBudget(entries, 100, k)
    assert.deepEqual(ids(r.selected), [2, 1])
    assert.deepEqual(ids(r.dropped), [3])
  })

  it('sample card with tokenBudgetOverride=200 never exceeds the budget', () => {
    const card = compileCard(parseCardBytes(SAMPLE_CARD, readFileSync(SAMPLE_CARD)), makeConfig(), silentLogger)
    const active = activateEntries(card.dynamic, '周末一起去海边吧', NO_RECURSION)
    const r = applyBudget(active, 200, DEFAULT_TOKEN_COEFFICIENTS)
    assert.ok(r.usedTokens <= 200)
    assert.ok(r.selected.length >= 1 && r.dropped.length >= 1)
  })

  it('estimator uses CJK vs other coefficients', () => {
    assert.equal(estimateTokens('你好ab', { cjk: 1, other: 0.5 }), 3)
    assert.equal(estimateTokens('', DEFAULT_TOKEN_COEFFICIENTS), 0)
  })
})

describe('T10 recursive scanning', () => {
  const chain = compiled([
    entry(1, ['书店'], '她喜欢海边'),
    entry(2, ['海边'], '常常搭电车'),
    entry(3, ['电车'], '终点'),
    entry(4, ['书店', '循环'], '循环 书店'),
  ])

  it('without recursion only direct hits activate', () => {
    assert.deepEqual(ids(activateEntries(chain, '书店', NO_RECURSION)), [1, 4])
  })

  it('respects maxRecursionDepth and activates each entry once', () => {
    assert.deepEqual(ids(activateEntries(chain, '书店', { recursive: true, maxRecursionDepth: 1 })), [1, 4, 2])
    assert.deepEqual(ids(activateEntries(chain, '书店', { recursive: true, maxRecursionDepth: 2 })), [1, 4, 2, 3])
    assert.deepEqual(ids(activateEntries(chain, '书店', { recursive: true, maxRecursionDepth: 9 })), [1, 4, 2, 3])
  })
})
