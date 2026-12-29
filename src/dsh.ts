/** Disposable DSH Web environment management (prepare, link plugin, mock LLM, serve). */

import { execFile, spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { freePort } from '@miorin/vitrine-shots'
import { fixtureText } from './fixtures.js'
import { startMockLlm } from './mock-llm.js'
import { sceneContext, type Pilot, type ShotLocale, type Theme } from './types.js'

const execute = promisify(execFile)
const NOISE = /failed to copy trust settings of system certificate|SecCodeCheckValidity|codesign_util/u

export function redact(text: string): string {
  return text.replace(/token=[A-Za-z0-9_-]+/gu, 'token=[redacted]')
}

export function version(command: string): Promise<string> {
  return execute(command, ['--version'], { timeout: 10_000 }).then(({ stdout }) => stdout.trim())
}

function canonicalPath(path: string): string {
  try {
    if (existsSync(path)) return realpathSync(path)
  } catch {
    return resolve(path)
  }
  const parent = dirname(path)
  return parent === path ? path : join(canonicalPath(parent), basename(path))
}

function contains(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
}

function assertDisposableHome(home: string): string {
  const resolved = canonicalPath(resolve(home))
  const protectedPaths = [join(homedir(), '.dsh'), process.env.DSH_HOME, process.env.DSH_PROFILE_DIR]
    .filter((value): value is string => typeof value === 'string' && value !== '')
  for (const path of protectedPaths) {
    const profile = canonicalPath(resolve(path))
    if (contains(profile, resolved) || contains(resolved, profile)) {
      throw new Error(`refusing ${resolved}: it overlaps the real DSH profile ${profile}`)
    }
  }
  const webProfile = canonicalPath(join(resolved, 'profiles', 'web'))
  if (!contains(resolved, webProfile)) {
    throw new Error(`refusing ${resolved}: its web profile resolves outside the disposable home`)
  }
  return resolved
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function runCommand(cwd: string, command: string, args: string[], env = process.env): void {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    shell: process.platform === 'win32' && command === 'npm',
  })
  if (result.error !== undefined) throw new Error(`could not run ${command} in ${cwd}: ${result.error.message}`)
  if (result.status !== 0) {
    const detail = `${result.stdout ?? ''}${result.stderr ?? ''}`.split('\n').filter(line => line !== '' && !NOISE.test(line)).join('\n')
    throw new Error(`${command} ${args.join(' ')} failed in ${cwd}:\n${detail}`)
  }
}

/** Build a plugin checkout (and any local `link:` runtime dependencies first). */
export function preparePlugin(directory: string, visited = new Set<string>()): void {
  const root = realpathSync(directory)
  if (visited.has(root)) return
  visited.add(root)
  const manifestPath = join(root, 'package.json')
  if (!existsSync(manifestPath)) return
  const doc: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (!isRecord(doc)) throw new Error(`Invalid package.json in ${root}`)
  const scripts = isRecord(doc.scripts) ? doc.scripts : {}
  const script = ['prepare', 'build'].find(key => typeof scripts[key] === 'string' && scripts[key].trim() !== '')
  if (script === undefined) return

  const deps = {
    ...(isRecord(doc.dependencies) ? doc.dependencies : {}),
    ...(isRecord(doc.optionalDependencies) ? doc.optionalDependencies : {}),
  }
  for (const [name, spec] of Object.entries(deps)) {
    if (typeof spec !== 'string') continue
    const installed = join(root, 'node_modules', name)
    if (!existsSync(join(installed, 'package.json'))) continue
    const target = spec.startsWith('link:')
      ? realpathSync(resolve(root, spec.slice('link:'.length).replace(/^~(?=\/)/, () => homedir())))
      : dirname(realpathSync(installed)) === dirname(root) ? realpathSync(installed) : undefined
    if (target !== undefined) preparePlugin(target, visited)
  }
  runCommand(root, 'npm', ['run', script])
}

const SESSION_SOUNDS_BUNDLE = '@miorin/dsh-session-sounds'
const SESSION_SOUNDS_MUTE_PATCH = `- id: dsh-session-sounds
  config:
    completed: mute
    subagent: mute
    question: mute
    review: mute
    approval: mute
`

/**
 * Mute `@miorin/dsh-session-sounds` across all scenes in a disposable Web profile
 * when it is installed and not already configured in `cordis.patch.yml`.
 */
export function muteDisposableWebSounds(home: string): boolean {
  const safeHome = assertDisposableHome(home)
  const manifestPath = join(safeHome, 'profiles', 'web', 'package.json')
  if (!existsSync(manifestPath)) return false
  let manifest: unknown
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch {
    return false
  }
  const bundles = isRecord(manifest) && isRecord(manifest.dsh) && isRecord(manifest.dsh.profile)
    ? manifest.dsh.profile.bundles
    : undefined
  if (!Array.isArray(bundles) || !bundles.includes(SESSION_SOUNDS_BUNDLE)) return false

  const patchPath = join(safeHome, 'profiles', 'web', 'cordis.patch.yml')
  const existing = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
  if (/^\s*-\s+id:\s*['"]?dsh-session-sounds['"]?\s*(?:#.*)?$/mu.test(existing)) return false

  const lines = existing.split('\n')
  const isEmptySeq = lines.map(line => line.trim()).filter(line => line !== '' && !line.startsWith('#')).every(line => line === '[]')
  if (isEmptySeq) {
    const comments = lines.filter(line => line.trim().startsWith('#'))
    const prefix = comments.length > 0 ? `${comments.join('\n')}\n` : ''
    writeFileSync(patchPath, `${prefix}${SESSION_SOUNDS_MUTE_PATCH}`)
  } else {
    const separator = existing.endsWith('\n') ? '' : '\n'
    writeFileSync(patchPath, `${existing}${separator}${SESSION_SOUNDS_MUTE_PATCH}`)
  }
  return true
}

/** Prepare a disposable `DSH_HOME` with a single workspace and one linked plugin. */
export async function prepare(home: string, workspace: string, pluginDir: string, build: boolean): Promise<void> {
  const safeHome = assertDisposableHome(home)
  await mkdir(workspace, { recursive: true })
  const resolvedWorkspace = await realpath(workspace)
  const resolvedPlugin = await realpath(pluginDir)
  if (build) preparePlugin(resolvedPlugin)

  await mkdir(safeHome, { recursive: true })
  runCommand(resolvedWorkspace, 'dsh', ['plugin', '--profile', 'web', 'add', `link:${resolvedPlugin}`], {
    ...process.env,
    DSH_HOME: safeHome,
  })
  const storages = join(safeHome, 'storages')
  await rm(storages, { recursive: true, force: true })
  await mkdir(storages, { recursive: true })
  const id = randomUUID()
  const now = new Date().toISOString()
  await writeFile(join(storages, 'workspace.json'), `${JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: [id], archivedSessionIds: [], pinnedSessionIds: [], defaultWorkspaceId: id },
    tables: { workspaces: { [id]: { path: resolvedWorkspace, title: basename(resolvedWorkspace), sessionIds: [], createdAt: now, updatedAt: now } } },
  }, null, 2)}\n`)
}

function exited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

function spawnDshWeb(home: string, port: number, cwd: string) {
  const grouped = process.platform !== 'win32'
  const child = spawn('dsh', ['web', '--no-open', '--host', '127.0.0.1', '--port', String(port)], {
    cwd,
    detached: grouped,
    env: { ...process.env, DSH_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', (chunk: string) => {
      const filtered = chunk.split('\n').filter(line => !NOISE.test(line)).join('\n')
      log = (log + filtered).slice(-16_384)
    })
  }
  let failure: Error | undefined
  child.on('error', error => { failure = error })
  const signal = (value: NodeJS.Signals) => {
    if (child.pid === undefined) return
    try {
      if (grouped) process.kill(-child.pid, value)
      else child.kill(value)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  }
  return {
    async waitForToken(): Promise<string> {
      const stop = Date.now() + 30_000
      while (Date.now() < stop) {
        if (failure !== undefined) throw failure
        if (exited(child)) break
        const token = /[?&]token=([A-Za-z0-9_-]+)/u.exec(log)?.[1]
        if (token !== undefined) return `http://127.0.0.1:${port}/?token=${token}`
        await delay(100)
      }
      throw new Error(`disposable DSH Web did not become ready\n${redact(log)}`)
    },
    async close(): Promise<void> {
      signal('SIGTERM')
      for (let i = 0; !exited(child) && failure === undefined && i < 20; i++) await delay(100)
      if (!exited(child) && failure === undefined) {
        signal('SIGKILL')
        for (let i = 0; !exited(child) && failure === undefined && i < 20; i++) await delay(100)
        if (!exited(child)) throw new Error('Could not stop disposable DSH Web')
      }
    },
  }
}

export function formatYamlModelName(modelName: string): string {
  return modelName === 'Fixture model' ? 'Fixture model' : JSON.stringify(modelName)
}

export function validateModelName(modelName: string | undefined): string {
  if (modelName === undefined) return 'Fixture model'
  if (modelName.trim() === '' || /[\r\n]/u.test(modelName)) {
    throw new Error('modelName must be a non-empty single-line string')
  }
  return modelName.trim()
}

export async function withEnvironment<T>(
  fixture: { home: string, workspace: string, pluginDir?: string },
  pilot: Partial<Pilot>,
  theme: Theme,
  locale: ShotLocale,
  run: (url: string) => Promise<T>,
): Promise<T> {
  const { home, workspace } = fixture
  const safeHome = assertDisposableHome(home)
  const context = sceneContext(locale)
  const text = fixtureText(locale)
  const output = typeof pilot.model === 'function' ? pilot.model(context) : pilot.model
  const modelName = validateModelName(output?.modelName)
  const model = await startMockLlm({
    title: output?.title ?? text.title,
    reply: output?.reply ?? text.reply,
    replyDelayMs: output?.replyDelayMs ?? 0,
    turns: output?.turns,
  })
  try {
    const patch = join(safeHome, 'profiles/web/cordis.patch.yml')
    if (!(await readFile(patch, 'utf8')).split('\n').filter(line => line.trim() && !line.startsWith('#')).every(line => line.trim() === '[]')) {
      throw new Error('Expected an empty disposable Web profile patch')
    }
    await writeFile(patch, `- id: ui-settings-general
  name: '@deepseek-ai/dsh-client-ui-settings-general'
  config:
    welcomeNoticeVersion: 2026-09-28.01
- id: locale
  name: '@deepseek-ai/dsh-client-locale'
  config:
    preference: ${locale}
- id: ui-theme
  name: '@deepseek-ai/dsh-client-ui-theme'
  config:
    preference: ${theme}
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      mock:
        displayName: Fixture
        apiKeyEnv: MOCK_API_KEY
        api: openai-completions
        baseURL: ${model.url}
        models:
          - id: mock/fixture
            name: ${formatYamlModelName(modelName)}
            contextWindow: 128000
            maxTokens: 4096
            input: [text]
- id: agent-default-model
  config:
    provider: mock
    model: mock/fixture
`)
    await writeFile(join(safeHome, '.env'), 'MOCK_API_KEY=fixture\n', { flag: 'wx' })
    const cleanFixture = await pilot.seed?.({ home: safeHome, workspace, pluginDir: fixture.pluginDir ?? '' }, context)
    try {
      if (!pilot.allowSounds) muteDisposableWebSounds(safeHome)
      const port = await freePort()
      const server = spawnDshWeb(safeHome, port, workspace)
      try {
        const signedUrl = await server.waitForToken()
        return await run(signedUrl)
      } finally {
        await server.close()
      }
    } finally {
      await cleanFixture?.()
    }
  } finally {
    await model.close()
  }
}
