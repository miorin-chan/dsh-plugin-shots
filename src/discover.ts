/** Glob and convention-based discovery of plugin shot scripts. */

import { existsSync, statSync } from 'node:fs'
import { glob, realpath } from 'node:fs/promises'
import * as nodeModule from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { CustomShotRunner, Pilot } from './types.js'

export const CONVENTION_FILES = ['scripts/shots.mts', 'scripts/shots/index.mts'] as const
export const DEFAULT_OUT_DIR = 'docs/assets/screenshots'

const GLOB_META = /[*?[\]{}]/u
const PACKAGE_NAME = '@miorin/dsh-plugin-shots'
const DRIVE_PACKAGE_NAME = '@miorin/dsh-web-drive'
const VITRINE_PACKAGE_NAME = '@miorin/vitrine-shots'
const PILOT_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

let selfHookInstalled = false

/**
 * Register a module resolve hook so dynamically loaded plugin shot scripts can
 * `import ... from '@miorin/dsh-plugin-shots'` without installing the runner in
 * every plugin repository's `node_modules`.
 */
export function installSelfHook(): void {
  if (selfHookInstalled) return
  selfHookInstalled = true
  const register = (nodeModule as unknown as {
    registerHooks?: (hooks: {
      resolve: (
        specifier: string,
        context: unknown,
        nextResolve: (specifier: string, context?: unknown) => unknown,
      ) => unknown
    }) => void
  }).registerHooks
  if (typeof register !== 'function') return
  const selfEntry = new URL(import.meta.url.endsWith('.ts') ? './index.ts' : './index.js', import.meta.url).href
  const driveEntry = import.meta.resolve(DRIVE_PACKAGE_NAME)
  const vitrineEntry = import.meta.resolve(VITRINE_PACKAGE_NAME)
  register({
    resolve(specifier, context, nextResolve) {
      if (specifier === PACKAGE_NAME) return { url: selfEntry, shortCircuit: true }
      if (specifier === DRIVE_PACKAGE_NAME) return { url: driveEntry, shortCircuit: true }
      if (specifier === VITRINE_PACKAGE_NAME) return { url: vitrineEntry, shortCircuit: true }
      return nextResolve(specifier, context)
    },
  })
}

export function findConventionScript(directory: string): string | undefined {
  for (const rel of CONVENTION_FILES) {
    const candidate = join(directory, rel)
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return undefined
}

export function inferPluginDir(scriptPath: string): string {
  const dir = dirname(scriptPath)
  const file = basename(scriptPath)
  if (file === 'index.mts' && basename(dir) === 'shots' && basename(dirname(dir)) === 'scripts') {
    return dirname(dirname(dir))
  }
  if (file === 'shots.mts' && basename(dir) === 'scripts') {
    return dirname(dir)
  }
  return dir
}

export function inferId(pluginDir: string): string {
  return basename(pluginDir.replace(/\/+$/u, '')).replace(/^dsh-/u, '')
}

/** Resolve explicit files, plugin directories, or glob patterns into sorted canonical script paths. */
export async function discoverScripts(inputs: readonly string[], cwd = process.cwd()): Promise<string[]> {
  const found: string[] = []
  if (inputs.length === 0) {
    const local = findConventionScript(cwd)
    if (local === undefined) {
      throw new Error(`No ${CONVENTION_FILES.join(' or ')} found in ${cwd}`)
    }
    found.push(local)
  } else {
    for (const input of inputs) {
      if (GLOB_META.test(input)) {
        for await (const match of glob(input, { cwd })) {
          const full = resolve(cwd, match)
          const stats = statSync(full, { throwIfNoEntry: false })
          if (stats?.isFile()) found.push(full)
          else if (stats?.isDirectory()) {
            const script = findConventionScript(full)
            if (script !== undefined) found.push(script)
          }
        }
      } else {
        const full = resolve(cwd, input)
        const stats = statSync(full, { throwIfNoEntry: false })
        if (stats === undefined) throw new Error(`Shot target not found: ${input}`)
        if (stats.isFile()) {
          found.push(full)
        } else if (stats.isDirectory()) {
          const script = findConventionScript(full)
          if (script === undefined) throw new Error(`No ${CONVENTION_FILES.join(' or ')} found in ${input}`)
          found.push(script)
        }
      }
    }
  }
  const canonical = await Promise.all(found.map(path => realpath(path)))
  return [...new Set(canonical)].sort()
}

export type DiscoveredTarget =
  | {
    readonly kind: 'pilot'
    readonly id: string
    readonly pluginDir: string
    readonly outDir: string
    readonly scriptPath: string
    readonly pilot: Pilot
  }
  | {
    readonly kind: 'custom'
    readonly id: string
    readonly pluginDir: string
    readonly outDir: string
    readonly scriptPath: string
    readonly run: CustomShotRunner
  }

/** Dynamically import a shot script and normalize its `Pilot` or custom `run` default export. */
export async function loadTarget(scriptPath: string): Promise<DiscoveredTarget> {
  installSelfHook()
  const loaded = await import(pathToFileURL(scriptPath).href) as { default?: unknown }
  const exported = loaded.default
  const inferredDir = inferPluginDir(scriptPath)

  if (typeof exported === 'function') {
    const pluginDir = inferredDir
    return {
      kind: 'custom',
      id: inferId(pluginDir),
      pluginDir,
      outDir: resolve(pluginDir, DEFAULT_OUT_DIR),
      scriptPath,
      run: exported as CustomShotRunner,
    }
  }

  if (typeof exported === 'object' && exported !== null && 'scenes' in exported && Array.isArray((exported as Pilot).scenes)) {
    const pilot = exported as Pilot
    const pluginDir = pilot.pluginDir === undefined ? inferredDir : resolve(dirname(scriptPath), pilot.pluginDir)
    const id = pilot.id ?? inferId(pluginDir)
    if (!PILOT_ID_RE.test(id)) throw new Error(`Invalid shot id ${JSON.stringify(id)} in ${scriptPath}`)
    if (pilot.scenes.length === 0) throw new Error(`${id} needs at least one scene`)
    for (const scene of pilot.scenes) {
      if (!PILOT_ID_RE.test(scene.id)) throw new Error(`Invalid scene id ${JSON.stringify(scene.id)} in ${id}`)
    }
    if (new Set(pilot.scenes.map(scene => scene.id)).size !== pilot.scenes.length) {
      throw new Error(`Duplicate scene id in ${id}`)
    }
    return {
      kind: 'pilot',
      id,
      pluginDir,
      outDir: resolve(pluginDir, pilot.outDir ?? DEFAULT_OUT_DIR),
      scriptPath,
      pilot,
    }
  }

  throw new Error(`${scriptPath} must default-export a Pilot object or a custom runner function`)
}
