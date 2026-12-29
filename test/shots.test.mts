import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Session, resolveChrome } from '../dist/cdp.js'
import { inferId, inferPluginDir } from '../dist/discover.js'
import { requestedCall } from '../dist/mock-llm.js'
import {
  assertPair,
  clipFor,
  discoverScripts,
  displayWidth,
  fixtureText,
  loadTarget,
  open,
  parseCliArgs,
  pilotLocales,
  pngSize,
  redact,
  resolvePresentation,
  runShots,
  sessionProjectKey,
  shotFileName,
  STAGE_PADDING,
  STAGE_RADIUS,
  stageHtml,
  stageRadius,
  stageSize,
  workspaceName,
} from '../dist/index.js'

// Valid 1x1 PNGs with distinct pixel payloads (red vs blue) for testing custom runners and --write.
const PNG_A = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082',
  'hex',
)
const PNG_B = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c636060f80f00010401005a87d22a0000000049454e44ae426082',
  'hex',
)

test('parses positional targets, globs, flags, and rejects unknown option values', () => {
  assert.deepEqual(parseCliArgs([]), {
    targets: [],
    scene: undefined,
    themes: ['light', 'dark'],
    locale: undefined,
    presentation: undefined,
    out: undefined,
    write: false,
    prebuilt: false,
    list: false,
    help: false,
  })
  assert.deepEqual(
    parseCliArgs(['plugins/*/scripts/shots.mts', '--write', '--scene', 'entry', '--theme', 'dark', '--locale', 'en', '--presentation', 'plain', '--prebuilt', '--out', 'out']),
    {
      targets: ['plugins/*/scripts/shots.mts'],
      scene: 'entry',
      themes: ['dark'],
      locale: 'en',
      presentation: 'plain',
      out: 'out',
      write: true,
      prebuilt: true,
      list: false,
      help: false,
    },
  )
  assert.equal(parseCliArgs(['--list']).list, true)
  assert.throws(() => parseCliArgs(['--theme', 'system']), /Unknown theme system/u)
  assert.throws(() => parseCliArgs(['--locale', 'fr']), /Unknown locale fr/u)
  assert.throws(() => parseCliArgs(['--presentation', 'window']), /Unknown presentation window/u)
})

test('infers plugin directories and ids from convention script paths', () => {
  assert.equal(inferPluginDir('/repo/plugins/dsh-sideby-note/scripts/shots.mts'), '/repo/plugins/dsh-sideby-note')
  assert.equal(inferPluginDir('/repo/plugins/dsh-sideby-note/scripts/shots/index.mts'), '/repo/plugins/dsh-sideby-note')
  assert.equal(inferId('/repo/plugins/dsh-sideby-note'), 'sideby-note')
  assert.equal(inferId('/repo/packages/repo-atelier'), 'repo-atelier')
})

test('discovers convention files via cwd, directory, explicit path, and glob, and loads Pilot & custom modules via self hook', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-shots-discover-'))
  try {
    const pluginA = join(root, 'plugins/dsh-alpha')
    const pluginB = join(root, 'plugins/dsh-beta')
    const pluginEmpty = join(root, 'plugins/dsh-gamma')
    await mkdir(join(pluginA, 'scripts'), { recursive: true })
    await mkdir(join(pluginB, 'scripts/shots'), { recursive: true })
    await mkdir(pluginEmpty, { recursive: true })

    const scriptA = join(pluginA, 'scripts/shots.mts')
    const scriptB = join(pluginB, 'scripts/shots/index.mts')

    await writeFile(scriptA, [
      "import { q, type Pilot } from '@miorin/dsh-plugin-shots'",
      'const pilot: Pilot = {',
      "  locales: ['zh', 'en'],",
      "  scenes: [{ id: 'main', async capture() { return { finder: q('body'), witness: true } } }],",
      '}',
      'export default pilot',
    ].join('\n'))

    await writeFile(scriptB, [
      "import type { CustomShotContext } from '@miorin/dsh-plugin-shots'",
      'export default async function run(_ctx: CustomShotContext) {}',
    ].join('\n'))

    // Single-repo default discovery from cwd
    const singleA = await discoverScripts([], pluginA)
    assert.equal(singleA.length, 1)
    assert.ok(singleA[0].endsWith('/plugins/dsh-alpha/scripts/shots.mts'))

    const singleB = await discoverScripts([], pluginB)
    assert.equal(singleB.length, 1)
    assert.ok(singleB[0].endsWith('/plugins/dsh-beta/scripts/shots/index.mts'))

    // Missing convention file rejects cleanly
    await assert.rejects(() => discoverScripts([], pluginEmpty), /No scripts\/shots\.mts or scripts\/shots\/index\.mts/u)
    await assert.rejects(() => discoverScripts(['plugins/does-not-exist'], root), /Shot target not found/u)

    // Workspace glob discovery finds both conventions and skips pluginEmpty automatically
    const viaGlob = await discoverScripts(['plugins/*/scripts/shots.mts', 'plugins/*/scripts/shots/index.mts'], root)
    assert.equal(viaGlob.length, 2)

    // Directory glob also resolves convention scripts inside matching plugin directories
    const viaDirGlob = await discoverScripts(['plugins/*'], root)
    assert.deepEqual(viaDirGlob, viaGlob)

    // Self-resolution hook loads scripts that import '@miorin/dsh-plugin-shots' without node_modules
    const targetA = await loadTarget(viaGlob[0])
    assert.equal(targetA.kind, 'pilot')
    assert.equal(targetA.id, 'alpha')
    assert.deepEqual(pilotLocales(targetA.pilot), ['zh', 'en'])

    const targetB = await loadTarget(viaGlob[1])
    assert.equal(targetB.kind, 'custom')
    assert.equal(targetB.id, 'beta')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('custom runner escape hatch supports candidate output, --write in-place updates, custom outDir, and atomic rollback on failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-shots-custom-'))
  try {
    const plugin = join(root, 'plugins/dsh-demo')
    const out = join(root, 'candidates')
    await mkdir(join(plugin, 'scripts'), { recursive: true })
    const script = join(plugin, 'scripts/shots.mts')

    await writeFile(script, [
      "import { writeFile } from 'node:fs/promises'",
      "import { join } from 'node:path'",
      "import type { CustomShotContext } from '@miorin/dsh-plugin-shots'",
      `const light = Buffer.from(${JSON.stringify(PNG_A.toString('base64'))}, 'base64')`,
      `const dark = Buffer.from(${JSON.stringify(PNG_B.toString('base64'))}, 'base64')`,
      'export default async function run(ctx: CustomShotContext) {',
      "  await writeFile(join(ctx.outputDir, 'main-light.png'), light)",
      "  await writeFile(join(ctx.outputDir, 'main-dark.png'), dark)",
      "  return { outDir: 'docs/images' }",
      '}',
    ].join('\n'))

    // 1. Default candidate mode does not touch the plugin directory
    const candidateRun = await runShots({ targets: ['plugins/*/scripts/shots.mts'], cwd: root, out })
    assert.ok(candidateRun.destination)
    assert.equal(candidateRun.written.length, 0)
    assert.equal(existsSync(join(candidateRun.destination, 'run.json')), true)
    assert.equal(existsSync(join(candidateRun.destination, 'demo/main-light.png')), true)
    assert.equal(existsSync(join(plugin, 'docs/images/main-light.png')), false)

    // 2. --write copies staged PNGs into the plugin's custom outDir
    const writeRun = await runShots({ targets: ['plugins/*/scripts/shots.mts'], cwd: root, write: true })
    assert.equal(writeRun.destination, undefined)
    assert.equal(writeRun.written.length, 2)
    assert.deepEqual(await readFile(join(plugin, 'docs/images/main-light.png')), PNG_A)
    assert.deepEqual(await readFile(join(plugin, 'docs/images/main-dark.png')), PNG_B)

    // 3. Failure in a custom script does not overwrite existing files in place
    const failingPlugin = join(root, 'plugins/dsh-fail')
    await mkdir(join(failingPlugin, 'scripts'), { recursive: true })
    await writeFile(join(failingPlugin, 'scripts/shots.mts'), [
      'export default async function run() {',
      "  throw new Error('boom')",
      '}',
    ].join('\n'))
    await assert.rejects(
      () => runShots({ targets: ['plugins/dsh-fail/scripts/shots.mts'], cwd: root, write: true }),
      /boom/u,
    )
    assert.equal(existsSync(join(failingPlugin, 'docs/assets/screenshots')), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('stage presentation resolves globally and keeps light/dark pixels aligned', () => {
  assert.equal(resolvePresentation(undefined, {}, {}), 'stage')
  assert.equal(resolvePresentation('plain', { presentation: 'stage' }, {}), 'plain')
  assert.equal(resolvePresentation(undefined, { presentation: 'plain' }, { presentation: 'stage' }), 'stage')
  assert.equal(resolvePresentation(undefined, {}, { presentation: 'plain' }), 'plain')
  assert.equal(STAGE_PADDING, 0)
  assert.equal(stageRadius({ width: 100, height: 44 }), STAGE_RADIUS)
  assert.equal(stageRadius({ width: 100, height: 60 }, 16), 16)
  assert.equal(stageRadius({ width: 98, height: 37 }), 12)
  assert.deepEqual(stageSize({ width: 100, height: 40 }, 2), {
    width: (100 + STAGE_PADDING * 2) * 2,
    height: (40 + STAGE_PADDING * 2) * 2,
  })
  const darkHtml = stageHtml({ theme: 'dark', width: 100, height: 44, image: 'data:image/png;base64,AA' })
  assert.match(darkHtml, /#2c2c2f/u)
  assert.match(darkHtml, /border-radius: 14px/u)
  assert.match(darkHtml, /background: transparent/u)
  assert.doesNotMatch(darkHtml, /radial-gradient/u)
  assert.match(darkHtml, /data:image\/png;base64,AA/u)
  const customRadiusHtml = stageHtml({ theme: 'dark', width: 200, height: 200, image: 'data:image/png;base64,AA', radius: 18 })
  assert.match(customRadiusHtml, /border-radius: 18px/u)
  assert.match(customRadiusHtml, /inset\(0\.5px round 17\.5px\)/u)
  const lightHtml = stageHtml({ theme: 'light', width: 98, height: 37, image: 'data:image/png;base64,AA' })
  assert.match(lightHtml, /#e4e6ea/u)
  assert.match(lightHtml, /border-radius: 12px/u)
  assert.equal(displayWidth(1000), 400)
  assert.equal(displayWidth(2400), 800)
})

test('locale helpers, clipping, PNG dimensions, pair checks, and redaction invariants hold', () => {
  assert.equal(fixtureText('zh').title, '发布前检查')
  assert.equal(fixtureText('en').title, 'Release check')
  assert.equal(workspaceName('zh'), '演示工作区')
  assert.equal(workspaceName('en'), 'Release Workspace')
  assert.equal(shotFileName('main', 'light', 'zh'), 'main-light.png')
  assert.equal(shotFileName('main', 'light', 'en'), 'main-en-light.png')
  assert.deepEqual(pilotLocales({}), ['zh'])
  assert.deepEqual(pilotLocales({ locales: ['zh', 'en'] }), ['zh', 'en'])

  assert.deepEqual(clipFor({ x: 3.2, y: 20.1, width: 22.6, height: 18 }, 5), {
    x: 0, y: 15, width: 31, height: 29, scale: 2,
  })
  assert.throws(() => clipFor({ x: 1430, y: 10, width: 11, height: 20 }, 0), /fully inside/u)
  assert.throws(() => clipFor({ x: 10, y: 10, width: 0, height: 20 }, 0), /visible/u)

  // The output scale does not follow the emulated device scale.
  const mobile = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }
  assert.deepEqual(clipFor({ x: 0, y: 0, width: 390, height: 844 }, 0, mobile), {
    x: 0, y: 0, width: 390, height: 844, scale: 2,
  })

  assert.deepEqual(pngSize(PNG_A), { width: 1, height: 1 })
  assert.throws(() => pngSize(Buffer.from('not a PNG')), /did not write a PNG/u)

  const light = { witness: ['待续', '归档'], size: { width: 100, height: 100 }, sha256: 'light' }
  const dark = { ...light, sha256: 'dark' }
  assert.doesNotThrow(() => assertPair(light, dark))
  assert.throws(() => assertPair(light, light), /identical/u)
  assert.throws(() => assertPair(light, { ...dark, witness: ['归档', '待续'] }), /different feature states/u)
  assert.throws(() => assertPair(light, { ...dark, size: { width: 100, height: 80 } }), /differ in size/u)

  assert.equal(redact('http://127.0.0.1:5000/?token=fake-demo_13&lang=zh'), 'http://127.0.0.1:5000/?token=[redacted]&lang=zh')
})

test('sessionProjectKey matches the DSH session persistence encoding contract', () => {
  assert.throws(() => sessionProjectKey(''), /cannot encode an empty project path/u)
  assert.equal(sessionProjectKey('/'), '--root--')
  assert.equal(sessionProjectKey('///:::\\\\'), '--root--')
  assert.equal(sessionProjectKey('/work/my app'), '--work-my~0020app--')
  assert.equal(sessionProjectKey('/tmp/dsh.test-1'), '--tmp-dsh.test-1--')
  assert.equal(sessionProjectKey('~/repo'), '--~007E-repo--')
  assert.equal(sessionProjectKey('C:\\Users\\a'), '--C-Users-a--')
  assert.equal(sessionProjectKey('/工作/项目'), '--~5DE5~4F5C-~9879~76EE--')
  const longPath = `/${'a'.repeat(300)}`
  assert.equal(sessionProjectKey(longPath), `--${'a'.repeat(251)}--`)
  assert.equal(sessionProjectKey(longPath).length, 255)
})

/** Why this machine cannot drive Chrome, or `false`: sandboxes refuse the loopback port it debugs through. */
async function chromeUnavailable(): Promise<string | false> {
  try { resolveChrome() } catch { return 'Chrome is not installed' }
  const server = createServer()
  return new Promise(resolve => {
    server.once('error', error => resolve(error.message))
    server.listen(0, '127.0.0.1', () => server.close(() => resolve(false)))
  })
}

test('viewports take effect without `mobile`, and clips keep their pixel size at every device scale', { skip: await chromeUnavailable() }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-shots-viewport-'))
  const url = 'data:text/html,<meta name="viewport" content="width=device-width">'
  try {
    for (const mobile of [undefined, false, true]) {
      const page = await open(url, { viewport: { width: 640, height: 480, mobile } })
      try {
        await page.waitFor(`document.readyState === 'complete' && Boolean(document.querySelector('meta'))`)
        assert.deepEqual(await page.eval('[innerWidth, innerHeight, devicePixelRatio, navigator.maxTouchPoints > 0]'), [640, 480, 2, mobile === true])
        assert.equal(await page.eval('/Android.+Mobile/.test(navigator.userAgent)'), mobile === true, 'plugins made for phones tell them by the user agent')
        const clip = { x: 0, y: 0, width: 100, height: 40 }
        const size = async (scale?: number) => pngSize(await readFile(await page.shot(join(dir, 'clip.png'), { ...clip, scale })))
        assert.deepEqual(await size(), { width: 200, height: 80 })
        assert.deepEqual(await size(1), { width: 100, height: 40 })
        // Scenes resize the page halfway through.
        await page.session.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 480, deviceScaleFactor: 1, mobile: false })
        assert.deepEqual(await size(), { width: 200, height: 80 })
      } finally {
        await page.close()
      }
    }
    await assert.rejects(open(url, { viewport: { width: -1, height: 480 } }), /Chrome rejected the viewport/u)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('mock LLM parser steps through !tool directives and ignores malformed JSON', () => {
  const user = { role: 'user', content: '!tool bad {oops}\n!tool read_file {"path":"a.ts"}\n!tool read_file {"path":"b.ts"}' }
  assert.deepEqual(requestedCall([user]), { name: 'read_file', arguments: '{"path":"a.ts"}' })
  assert.deepEqual(
    requestedCall([user, { role: 'tool', content: 'ok' }]),
    { name: 'read_file', arguments: '{"path":"b.ts"}' },
  )
  assert.equal(requestedCall([user, { role: 'tool', content: 'ok' }, { role: 'tool', content: 'ok' }]), undefined)
})

test('mock tool calls skip DSH reminders but never cross a later user prompt', () => {
  const user = { role: 'user', content: '!tool suggest_next_actions {}' }
  const reminder = { role: 'user', content: [{ text: '<system-reminder>\n!tool ignored {}\n</system-reminder>' }] }
  assert.deepEqual(requestedCall([user, reminder, reminder]), { name: 'suggest_next_actions', arguments: '{}' })
  assert.equal(requestedCall([user, reminder, { role: 'tool', content: 'done' }, reminder]), undefined)
  assert.equal(requestedCall([user, { role: 'user', content: 'Next turn' }, reminder]), undefined)
})

test('Session rejects in-flight and new CDP commands once the socket closes', async () => {
  class MockSocket extends EventTarget {
    readyState: number = WebSocket.OPEN
    send(_payload: string) {}
    close() {
      this.readyState = WebSocket.CLOSED
      this.dispatchEvent(new Event('close'))
    }
  }
  const socket = new MockSocket()
  const session = new Session(socket as unknown as WebSocket)
  const pending = session.send('Runtime.evaluate', { expression: '1' })
  socket.close()
  await assert.rejects(() => pending, /connection to Chrome closed/u)
  await assert.rejects(() => session.send('Runtime.evaluate', { expression: '2' }), /connection to Chrome closed/u)
})

test('CLI executes when invoked through a bin symlink (e.g. npx / node_modules/.bin)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-shots-bin-'))
  try {
    const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
    const link = join(dir, 'dsh-plugin-shots')
    await symlink(cli, link)
    const stdout = execFileSync(process.execPath, [link, '--help'], { encoding: 'utf8' })
    assert.match(stdout, /^Usage: dsh-plugin-shots/u)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
