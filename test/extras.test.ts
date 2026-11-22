// Feature tests: PNG cards, extraLorebooks, weatherFilePath, GreetingHelper,
// diagnostics formatting, and optional slash commands.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { deflateSync } from 'node:zlib'
import { mergeLoreEntries, normalizeExternalLorebook } from '../src/card/normalize.ts'
import { extractPngCardJson, isPngBytes } from '../src/card/png.ts'
import { CharaEngine, compileCard, formatDiagnostics, parseCardBytes, pickGreeting } from '../src/engine.ts'
import { apply, type CommandRegistration, type HostContext, inject } from '../src/index.ts'
import { parseWeatherBytes } from '../src/prompt/weather.ts'
import { silentLogger } from '../src/util/log.ts'
import { MemFs, SAMPLE_CARD, captureLogger, cardJson, entry, makeConfig } from './helpers.ts'

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 4, 'ascii')
  return Buffer.concat([head, data, Buffer.alloc(4)])
}

function makePng(chunks: Array<{ type: string; data: Buffer }>): Buffer {
  return Buffer.concat([PNG_SIG, ...chunks.map((c) => pngChunk(c.type, c.data)), pngChunk('IEND', Buffer.alloc(0))])
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')

describe('PNG character cards', () => {
  it('loads PNG-embedded V2 & V3 cards and matches the JSON fixture coreHash', () => {
    const sampleJsonText = readFileSync(SAMPLE_CARD, 'utf8')
    const jsonCompiled = compileCard(parseCardBytes(SAMPLE_CARD, Buffer.from(sampleJsonText, 'utf8')), makeConfig(), silentLogger)
    const encoded = b64(sampleJsonText)

    const v2StrictPng = makePng([{ type: 'tEXt', data: Buffer.from(`chara\0${encoded}`, 'latin1') }])
    const v3Utf8Png = makePng([
      { type: 'tEXt', data: Buffer.from(`chara\0${encoded}`, 'latin1') },
      { type: 'tEXt', data: Buffer.from(`ccv3\0${encoded}`, 'latin1') },
    ])

    for (const [label, bytes] of [['v2-strict.png', v2StrictPng], ['v3-utf8.png', v3Utf8Png]] as const) {
      assert.equal(isPngBytes(bytes), true)
      const parsed = parseCardBytes(label, bytes)
      const compiled = compileCard(parsed, makeConfig(), silentLogger)
      assert.equal(compiled.name, '小满')
      assert.equal(compiled.coreHash, jsonCompiled.coreHash, `coreHash mismatch for ${label}`)
      assert.equal(compiled.dynamic.length, jsonCompiled.dynamic.length)
      assert.equal(compiled.greetings.length, 6)
    }
  })

  it('loads a PNG card end-to-end through CharaEngine', () => {
    const fs = new MemFs()
    const pngPath = resolve('/cards/sample.png')
    const sampleJsonText = readFileSync(SAMPLE_CARD, 'utf8')
    const pngBytes = makePng([{ type: 'tEXt', data: Buffer.from(`ccv3\0${b64(sampleJsonText)}`, 'latin1') }])
    fs.files.set(pngPath, { bytes: pngBytes, mtimeMs: 2_000 })

    const engine = new CharaEngine(makeConfig({ cardPath: pngPath }), { logger: captureLogger(), fs })
    assert.match(engine.core(), /小满/)
    assert.match(engine.dynamicLorebook([{ role: 'user', text: '下雨了，在干嘛呢' }]), /城市漫游去处/)
    assert.equal(engine.greetings().length, 6)
  })

  it('parses tEXt, zTXt, and iTXt (plain + compressed) and prefers ccv3 over chara', () => {
    const v2Payload = b64(cardJson({ name: 'FromV2', description: 'v2' }))
    const v3Payload = b64(cardJson({ name: 'FromV3', description: 'v3' }))

    // zTXt compressed chara
    const ztxtData = Buffer.concat([Buffer.from('chara\0', 'latin1'), Buffer.from([0]), deflateSync(Buffer.from(v2Payload, 'latin1'))])
    const zPng = makePng([{ type: 'zTXt', data: ztxtData }])
    assert.equal((extractPngCardJson(zPng) as { data: { name: string } }).data.name, 'FromV2')

    // iTXt uncompressed ccv3 alongside tEXt chara -> ccv3 wins
    const textChara = Buffer.from(`chara\0${v2Payload}`, 'latin1')
    const itxtPlain = Buffer.concat([Buffer.from('ccv3\0', 'latin1'), Buffer.from([0, 0, 0, 0]), Buffer.from(v3Payload, 'utf8')])
    const bothPng = makePng([
      { type: 'tEXt', data: textChara },
      { type: 'iTXt', data: itxtPlain },
    ])
    assert.equal((extractPngCardJson(bothPng) as { data: { name: string } }).data.name, 'FromV3')

    // iTXt zlib-compressed ccv3
    const itxtZlib = Buffer.concat([
      Buffer.from('ccv3\0', 'latin1'),
      Buffer.from([1, 0, 0, 0]),
      deflateSync(Buffer.from(v3Payload, 'utf8')),
    ])
    const compPng = makePng([{ type: 'iTXt', data: itxtZlib }])
    assert.equal((extractPngCardJson(compPng) as { data: { name: string } }).data.name, 'FromV3')

    // Magic bytes detected even without .png extension
    assert.equal((parseCardBytes('opaque-file.bin', compPng) as { data: { name: string } }).data.name, 'FromV3')
  })

  it('falls back to chara if ccv3 chunk is corrupt and errors cleanly on bad PNGs', () => {
    const v2Payload = b64(cardJson({ name: 'FallbackV2' }))
    const png = makePng([
      { type: 'tEXt', data: Buffer.from('ccv3\0not-valid-json', 'latin1') },
      { type: 'tEXt', data: Buffer.from(`chara\0${v2Payload}`, 'latin1') },
    ])
    assert.equal((extractPngCardJson(png) as { data: { name: string } }).data.name, 'FallbackV2')

    assert.throws(() => extractPngCardJson(Buffer.from('not a png')), /valid PNG/)
    assert.throws(() => extractPngCardJson(makePng([])), /ccv3.*chara/)
    assert.throws(() => extractPngCardJson(Buffer.concat([PNG_SIG, Buffer.from([0, 0, 0, 99, 0x74, 0x45, 0x58, 0x74])])), /truncated/)
  })
})

describe('extraLorebooks', () => {
  it('normalizes SillyTavern dict-form World Info and bare arrays', () => {
    const stDict = {
      entries: {
        '0': {
          uid: 10,
          comment: '茶馆设定',
          key: ['抹茶', '茶馆'],
          keysecondary: ['冬天'],
          content: '{{char}}喜欢在老茶馆点热抹茶。',
          order: 55,
          selective: true,
          selectiveLogic: 0,
          disable: false,
          caseSensitive: true,
          position: 0,
        },
        '1': {
          uid: 11,
          comment: '已禁用',
          key: ['跳过'],
          content: 'skip',
          disable: true,
        },
      },
    }
    const list = normalizeExternalLorebook(stDict)
    assert.equal(list.length, 2)
    assert.equal(list[0]!.id, 10)
    assert.equal(list[0]!.name, '茶馆设定')
    assert.deepEqual(list[0]!.keys, ['抹茶', '茶馆'])
    assert.deepEqual(list[0]!.secondaryKeys, ['冬天'])
    assert.equal(list[0]!.insertionOrder, 55)
    assert.equal(list[0]!.caseSensitive, true)
    assert.equal(list[0]!.position, 'before_char')
    assert.equal(list[1]!.enabled, false)

    assert.equal(normalizeExternalLorebook([entry(1, ['a'], 'x')]).length, 1)
    assert.throws(() => normalizeExternalLorebook({ nope: 1 }), /entries/)
  })

  it('merges extra lorebooks with primary-wins dedup and id reassignment', () => {
    const primary = normalizeExternalLorebook([
      entry(1, ['a'], 'primary-1', { name: 'same-name' }),
      entry(2, ['b'], 'primary-2', { name: 'unique-p' }),
    ])
    const extra = normalizeExternalLorebook([
      entry(9, ['a'], 'extra-dup-name', { name: 'same-name' }),
      entry(2, ['c'], 'extra-id-collision', { name: 'unique-e' }),
    ])
    const merged = mergeLoreEntries(primary, [extra])
    assert.equal(merged.length, 3)
    assert.equal(merged[0]!.content, 'primary-1')
    assert.equal(merged[2]!.name, 'unique-e')
    assert.equal(merged[2]!.id, 3)
  })

  it('merges constant & dynamic extra entries, caches when unchanged, hot-reloads, and tolerates broken extras', () => {
    const fs = new MemFs()
    const cardPath = resolve('/data/card.json')
    const extraPath = resolve('/data/extra-lore.json')
    const logger = captureLogger()

    fs.write(cardPath, cardJson({ name: '小满', description: '基础设定' }))
    const engine = new CharaEngine(makeConfig({ cardPath, extraLorebooks: [extraPath] }), { logger, fs })

    // Missing extra lorebook on cold start warns once without breaking the primary card
    assert.match(engine.core(), /基础设定/)
    assert.equal(logger.count('warn'), 1)
    assert.equal(logger.count('error'), 0)

    // Add extra lorebook -> hot reloads into both core (constant) and dynamic
    fs.write(extraPath, JSON.stringify({
      entries: {
        '0': { uid: 1, comment: '附加常驻', constant: true, position: 0, content: '{{char}}的附加常驻条目' },
        '1': { uid: 2, comment: '咖啡馆', key: ['手冲咖啡'], content: '{{char}}会帮{{user}}点浅烘手冲。', order: 20 },
      },
    }))
    assert.match(engine.core(), /小满的附加常驻条目/)
    assert.match(engine.dynamicLorebook([{ role: 'user', text: '想喝手冲咖啡' }]), /小满会帮你点浅烘手冲/)

    // Calling again without file changes does zero reads
    const readsBefore = fs.reads
    engine.core()
    engine.dynamicLorebook([{ role: 'user', text: '想喝手冲咖啡' }])
    assert.equal(fs.reads, readsBefore)

    // Break extra lorebook -> keeps last-known-good
    fs.write(extraPath, '{broken')
    assert.match(engine.dynamicLorebook([{ role: 'user', text: '想喝手冲咖啡' }]), /浅烘手冲/)
    assert.ok(engine.diagnostics().extraLorebooks[0]!.lastError)

    // Fix extra lorebook with updated content -> hot reloads
    fs.write(extraPath, JSON.stringify({
      entries: [entry(2, ['手冲咖啡'], '{{char}}新推荐了耶加雪菲。', { name: '咖啡馆' })],
    }))
    assert.match(engine.dynamicLorebook([{ role: 'user', text: '想喝手冲咖啡' }]), /耶加雪菲/)
    assert.equal(engine.diagnostics().extraLorebooks[0]!.lastError, undefined)
  })
})

describe('weatherFilePath', () => {
  it('parses JSON and plain-text weather files', () => {
    assert.equal(parseWeatherBytes(Buffer.from('{"weather":"小雨 14°C","updatedAt":"2026-11-22T08:00:00+08:00"}')), '小雨 14°C')
    assert.equal(parseWeatherBytes(Buffer.from('{"summary":"  多云\\n 18°C  "}')), '多云 18°C')
    assert.equal(parseWeatherBytes(Buffer.from('\n  晴 22°C \n第二行忽略\n')), '晴 22°C')
    assert.equal(parseWeatherBytes(Buffer.from('   \n  ')), '')
    assert.throws(() => parseWeatherBytes(Buffer.from('{"other":1}')), /weather/)
  })

  it('silently omits weather when missing/corrupt and hot-reloads lazily into envContext', () => {
    const fs = new MemFs()
    const cardPath = resolve('/data/card.json')
    const weatherPath = resolve('/data/weather.json')
    const logger = captureLogger()
    const now = () => new Date('2026-11-22T05:05:00Z')

    fs.write(cardPath, cardJson({ name: '小满' }))
    const engine = new CharaEngine(
      makeConfig({ cardPath, enableEnvContext: true, weatherFilePath: weatherPath }),
      { logger, fs, now },
    )

    // Missing weather file -> silent omission (no error log)
    const env0 = engine.envContext([])
    assert.match(env0, /时段：下午/)
    assert.doesNotMatch(env0, /天气：/)
    assert.equal(logger.count('error'), 0)

    // Write valid JSON -> appears in envContext
    fs.write(weatherPath, '{"weather":"小雨 14°C"}')
    assert.match(engine.envContext([]), /天气：小雨 14°C/)

    // Hot update -> updates without restart
    fs.write(weatherPath, '阴天 16°C\n湿度 70%')
    assert.match(engine.envContext([]), /天气：阴天 16°C/)
    assert.equal(engine.diagnostics().weather?.value, '阴天 16°C')

    // Explicit argument overrides file
    assert.match(engine.envContext([], '暴雪 -2°C'), /天气：暴雪 -2°C/)
  })
})

describe('GreetingHelper', () => {
  it('selects greetings deterministically by index or rng', () => {
    const engine = new CharaEngine(makeConfig(), { logger: captureLogger() })
    const all = engine.greetings()
    assert.equal(all.length, 6)
    assert.equal(engine.pickGreeting(0), all[0])
    assert.equal(engine.pickGreeting(5), all[5])
    assert.equal(engine.pickGreeting(-1), undefined)
    assert.equal(engine.pickGreeting(6), undefined)
    assert.equal(engine.pickGreeting(1.5), undefined)
    assert.equal(engine.pickGreeting('random', () => 0), all[0])
    assert.equal(engine.pickGreeting('random', () => 0.9999), all[5])
    assert.equal(pickGreeting([]), undefined)
  })
})

describe('diagnostics formatting and optional slash commands', () => {
  it('formats diagnostics cleanly for loaded, missing, and unconfigured cards', () => {
    const engine = new CharaEngine(makeConfig(), { logger: captureLogger() })
    engine.dynamicLorebook([{ role: 'user', text: '下雨了，在干嘛呢' }])
    const text = formatDiagnostics(engine.diagnostics())
    assert.match(text, /\[chara-v2\] 小满/)
    assert.match(text, /core#[0-9a-f]{12}/)
    assert.match(text, /2:.*3:/)

    const missing = new CharaEngine(makeConfig({ cardPath: resolve('/nope/card.json') }), { logger: captureLogger() })
    assert.match(formatDiagnostics(missing.diagnostics()), /card unavailable/)

    const unconfigured = new CharaEngine(makeConfig({ cardPath: '' }), { logger: captureLogger() })
    assert.match(formatDiagnostics(unconfigured.diagnostics()), /not configured/)
  })

  it('registers /chara-status and /chara-greeting opportunistically via ctx.inject without hard-depending on commands', async () => {
    assert.deepEqual(inject, ['systemPrompt'])

    const registered = new Map<string, CommandRegistration>()
    let injectedDeps: string[] | undefined
    const ctx: HostContext = {
      systemPrompt: { section: () => {} },
      inject: (deps, cb) => {
        injectedDeps = deps
        cb({
          commands: {
            register: (def: CommandRegistration) => { registered.set(def.name, def) },
          },
        })
      },
    }

    const engine = apply(ctx, { cardPath: SAMPLE_CARD }, { logger: captureLogger() })
    assert.deepEqual(injectedDeps, ['commands'])
    assert.deepEqual([...registered.keys()].sort(), ['chara-greeting', 'chara-status'])

    const status = await registered.get('chara-status')!.handler({})
    assert.equal(status.kind, 'success')
    assert.match(status.text ?? '', /\[chara-v2\] 小满/)

    const g0 = await registered.get('chara-greeting')!.handler({ rawInput: ' 0 ' })
    assert.equal(g0.kind, 'success')
    assert.equal(g0.text, engine.greetings()[0])

    const gRand = await registered.get('chara-greeting')!.handler({ rawInput: '' })
    assert.equal(gRand.kind, 'success')
    assert.ok(engine.greetings().includes(gRand.text ?? ''))

    const gList = await registered.get('chara-greeting')!.handler({ rawInput: 'list' })
    assert.equal(gList.kind, 'success')
    assert.match(gList.text ?? '', /^0: /m)
    assert.match(gList.text ?? '', /^5: /m)

    const gOob = await registered.get('chara-greeting')!.handler({ rawInput: '99' })
    assert.equal(gOob.kind, 'error')
    assert.match(gOob.text ?? '', /out of range/)

    const gBad = await registered.get('chara-greeting')!.handler({ rawInput: 'foo' })
    assert.equal(gBad.kind, 'error')
    assert.match(gBad.text ?? '', /Usage/)
  })

  it('skips commands silently when commands service is unavailable', () => {
    const logger = captureLogger()
    const ctx: HostContext = {
      systemPrompt: { section: () => {} },
      inject: () => { /* commands never loads */ },
    }
    apply(ctx, { cardPath: SAMPLE_CARD }, { logger })
    assert.equal(logger.count('warn'), 0)
    assert.equal(logger.count('error'), 0)
  })
})
