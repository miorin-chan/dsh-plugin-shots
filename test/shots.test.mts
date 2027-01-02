import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { requestedCall } from '@miorin/dsh-web-drive'
import { inferId, inferPluginDir } from '../dist/discover.js'
import {
  discoverScripts,
  fixtureText,
  formatYamlModelName,
  loadTarget,
  muteDisposableWebSounds,
  parseCliArgs,
  pilotLocales,
  redact,
  resolveMockTurn,
  runShots,
  selectScenes,
  sessionProjectKey,
  shotFileName,
  STAGE_RADIUS,
  validateModelName,
  validateScriptedTurns,
  WINDOW_VIEWPORT,
  windowTarget,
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

test('discovers convention files via cwd, directory, explicit path, and glob, and resolves both package hooks', async () => {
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
      "import { dismissWelcomeNotice } from '@miorin/dsh-web-drive'",
      "import { STAGE_RADIUS } from '@miorin/vitrine-shots'",
      'const pilot: Pilot = {',
      "  locales: ['zh', 'en'],",
      "  scenes: [{ id: 'main', async capture() { void dismissWelcomeNotice; return { finder: q('body'), padding: STAGE_RADIUS, witness: true } } }],",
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

    // Self-resolution hook loads scripts importing either package without node_modules
    const targetA = await loadTarget(viaGlob[0])
    assert.equal(targetA.kind, 'pilot')
    assert.equal(targetA.id, 'alpha')
    assert.deepEqual(pilotLocales(targetA.pilot), ['zh', 'en'])
    assert.equal((await targetA.pilot.scenes[0].capture({} as never, { locale: 'zh', pick: z => z })).padding, STAGE_RADIUS)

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

test('locale helpers and token redaction invariants hold', () => {
  assert.equal(fixtureText('zh').title, '发布前检查')
  assert.equal(fixtureText('en').title, 'Release check')
  assert.equal(workspaceName('zh'), '演示工作区')
  assert.equal(workspaceName('en'), 'Release Workspace')
  assert.equal(shotFileName('main', 'light', 'zh'), 'main-light.png')
  assert.equal(shotFileName('main', 'light', 'en'), 'main-en-light.png')
  assert.deepEqual(pilotLocales({}), ['zh'])
  assert.deepEqual(pilotLocales({ locales: ['zh', 'en'] }), ['zh', 'en'])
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

test('muteDisposableWebSounds mutes only installed bundles, preserves explicit overrides, and refuses real profiles', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-shots-mute-'))
  try {
    const profileDir = join(root, 'profiles', 'web')
    const manifestPath = join(profileDir, 'package.json')
    const patchPath = join(profileDir, 'cordis.patch.yml')
    await mkdir(profileDir, { recursive: true })

    // Absent package.json: no-op without creating cordis.patch.yml
    assert.equal(muteDisposableWebSounds(root), false)
    assert.equal(existsSync(patchPath), false)

    // Bundle not installed: no-op and existing patch stays untouched
    await writeFile(manifestPath, JSON.stringify({ dsh: { profile: { bundles: ['@miorin/dsh-other'] } } }))
    await writeFile(patchPath, '[]\n')
    assert.equal(muteDisposableWebSounds(root), false)
    assert.equal(await readFile(patchPath, 'utf8'), '[]\n')

    // Bundle installed with empty patch: replaces [] with five-scene mute block
    await writeFile(manifestPath, JSON.stringify({ dsh: { profile: { bundles: ['@miorin/dsh-session-sounds'] } } }))
    assert.equal(muteDisposableWebSounds(root), true)
    const muted = await readFile(patchPath, 'utf8')
    assert.equal(
      muted,
      '- id: dsh-session-sounds\n  config:\n    completed: mute\n    subagent: mute\n    question: mute\n    review: mute\n    approval: mute\n',
    )

    // Idempotent when entry already exists
    assert.equal(muteDisposableWebSounds(root), false)
    assert.equal(await readFile(patchPath, 'utf8'), muted)

    // Preserves an explicit override from caller seed()
    const explicit = '- id: dsh-session-sounds\n  config:\n    completed: Blow\n'
    await writeFile(patchPath, explicit)
    assert.equal(muteDisposableWebSounds(root), false)
    assert.equal(await readFile(patchPath, 'utf8'), explicit)

    // Appends cleanly when other entries exist without a trailing newline
    await writeFile(patchPath, '- id: locale\n  config:\n    preference: zh')
    assert.equal(muteDisposableWebSounds(root), true)
    assert.equal(
      await readFile(patchPath, 'utf8'),
      '- id: locale\n  config:\n    preference: zh\n' + muted,
    )

    // Rejects overlapping real profile path
    assert.throws(() => muteDisposableWebSounds(join(homedir(), '.dsh')), /Refusing overlapping DSH_HOME:/u)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('explicit scenes are omitted by default, selected with --scene, and rejected when a single target has none runnable', async () => {
  const pilot = {
    scenes: [
      { id: 'main', async capture() { return windowTarget('main') } },
      { id: 'window', explicit: true, async capture() { return windowTarget('window') } },
    ],
  }
  assert.deepEqual(selectScenes(pilot).map(s => s.id), ['main'])
  assert.deepEqual(selectScenes(pilot, 'window').map(s => s.id), ['window'])
  assert.deepEqual(selectScenes(pilot, 'missing').map(s => s.id), [])

  const root = await mkdtemp(join(tmpdir(), 'dsh-shots-explicit-'))
  try {
    const onlyExplicit = join(root, 'plugins/dsh-only-explicit')
    const mixed = join(root, 'plugins/dsh-mixed')
    await mkdir(join(onlyExplicit, 'scripts'), { recursive: true })
    await mkdir(join(mixed, 'scripts'), { recursive: true })
    await writeFile(join(onlyExplicit, 'scripts/shots.mts'), [
      "import { windowTarget, type Pilot } from '@miorin/dsh-plugin-shots'",
      'export default {',
      "  scenes: [{ id: 'window', explicit: true, async capture() { return windowTarget(true) } }],",
      '} satisfies Pilot',
    ].join('\n'))
    await assert.rejects(
      () => runShots({ targets: ['plugins/dsh-only-explicit'], cwd: root }),
      /only explicit scenes \(window\); pass --scene <id>/u,
    )

    // In multi-target default runs, explicit-only pilots are skipped without aborting other targets.
    const out = join(root, 'out')
    await writeFile(join(mixed, 'scripts/shots.mts'), [
      "import { writeFile } from 'node:fs/promises'",
      "import { join } from 'node:path'",
      "import type { CustomShotContext } from '@miorin/dsh-plugin-shots'",
      `const png = Buffer.from(${JSON.stringify(PNG_A.toString('base64'))}, 'base64')`,
      'export default async function run(ctx: CustomShotContext) {',
      "  await writeFile(join(ctx.outputDir, 'ok-light.png'), png)",
      "  await writeFile(join(ctx.outputDir, 'ok-dark.png'), png)",
      '  assertLocale(ctx.locale)',
      '}',
      "function assertLocale(locale: unknown) { if (locale !== undefined) throw new Error('expected undefined locale') }",
    ].join('\n'))
    const summary = await runShots({ targets: ['plugins/*/scripts/shots.mts'], cwd: root, out })
    assert.deepEqual(summary.targets.map(t => t.id), ['mixed'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('scripted turns resolve multi-step calls, honor !tool precedence, validate inputs, and expose window helpers', () => {
  const turns = [
    {
      match: 'release docs',
      toolCalls: [
        { name: 'read', arguments: '{"file_path":"a.md"}' },
        { name: 'edit', arguments: '{"file_path":"a.md","old_string":"x","new_string":"y"}' },
      ],
      reply: 'Updated release docs.',
    },
    {
      reply: 'Fallback scripted reply.',
    },
  ]
  assert.doesNotThrow(() => validateScriptedTurns(turns))
  const firstPrompt = [{ role: 'user', content: 'Review the release docs please.' }]
  assert.deepEqual(resolveMockTurn(firstPrompt, turns, 'default'), {
    call: { name: 'read', arguments: '{"file_path":"a.md"}' },
    reply: 'Updated release docs.',
  })
  assert.deepEqual(resolveMockTurn([...firstPrompt, { role: 'tool', content: 'ok' }], turns, 'default'), {
    call: { name: 'edit', arguments: '{"file_path":"a.md","old_string":"x","new_string":"y"}' },
    reply: 'Updated release docs.',
  })
  assert.deepEqual(
    resolveMockTurn([...firstPrompt, { role: 'tool', content: 'ok' }, { role: 'tool', content: 'ok' }], turns, 'default'),
    { call: undefined, reply: 'Updated release docs.' },
  )
  assert.deepEqual(
    resolveMockTurn([{ role: 'user', content: 'Something else' }], turns, 'default'),
    { call: undefined, reply: 'Fallback scripted reply.' },
  )
  assert.deepEqual(
    resolveMockTurn([{ role: 'user', content: 'release docs\n!tool read {"file_path":"b.md"}' }], turns, 'default'),
    { call: { name: 'read', arguments: '{"file_path":"b.md"}' }, reply: 'default' },
  )

  assert.throws(() => validateScriptedTurns([{ toolCalls: [{ name: 'bad-name', arguments: '{}' }] }]), /Invalid scripted tool directive name/u)
  assert.throws(() => validateScriptedTurns([{ toolCalls: [{ name: 'read', arguments: '{oops' }] }]), /Invalid scripted tool directive JSON/u)
  assert.throws(() => validateScriptedTurns([{ toolCalls: [{ name: 'read', arguments: '[]' }] }]), /expected a JSON object/u)

  assert.equal(validateModelName(undefined), 'Fixture model')
  assert.equal(validateModelName(' DeepSeek '), 'DeepSeek')
  assert.equal(formatYamlModelName('Fixture model'), 'Fixture model')
  assert.equal(formatYamlModelName('DeepSeek'), '"DeepSeek"')
  assert.throws(() => validateModelName('   '), /non-empty single-line string/u)
  assert.throws(() => validateModelName('Deep\nSeek'), /non-empty single-line string/u)

  assert.deepEqual(WINDOW_VIEWPORT, { width: 1280, height: 720, deviceScaleFactor: 1 })
  assert.deepEqual(windowTarget({ ok: true }), { finder: 'document.documentElement', padding: 0, witness: { ok: true } })
})
