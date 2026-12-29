/** Execute discovered shot targets, validate light/dark pairs, and stage or write outputs. */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import {
  assertPair,
  capture,
  commitStagedRun,
  createPendingRun,
  displayWidth,
  open,
  resolveChrome,
  resolvePresentation,
  scanPngDirectory,
  StageComposer,
  viewport,
  type Page,
} from '@miorin/vitrine-shots'
import { discoverScripts, loadTarget, type DiscoveredTarget } from './discover.js'
import { prepare, redact, version, withEnvironment } from './dsh.js'
import { clickControl, fixtureText } from './fixtures.js'
import { byText } from '@miorin/vitrine-shots'
import {
  pilotLocales,
  sceneContext,
  selectScenes,
  shotFileName,
  themes as allThemes,
  workspaceName,
  type CustomShotResult,
  type Pilot,
  type Presentation,
  type ShotLocale,
  type ShotRecord,
  type Theme,
} from './types.js'

export interface RunOptions {
  readonly targets: readonly string[]
  readonly cwd?: string
  readonly scene?: string
  readonly themes?: readonly Theme[]
  /** Omit to run all locales declared by each target. */
  readonly locale?: ShotLocale
  readonly presentation?: Presentation
  readonly out?: string
  readonly write?: boolean
  readonly prebuilt?: boolean
}

export interface TargetRunSummary {
  readonly id: string
  readonly kind: 'pilot' | 'custom'
  readonly pluginDir: string
  readonly outDir: string
  readonly locales: readonly ShotLocale[]
  readonly paired: boolean
  readonly records: readonly ShotRecord[]
}

export interface RunSummary {
  readonly dsh?: string
  readonly chrome?: string
  readonly destination?: string
  readonly written: readonly string[]
  readonly targets: readonly TargetRunSummary[]
}

function diagnostics(page: Page): string {
  return redact(JSON.stringify(page.errors(), null, 2)).slice(0, 10_000)
}

async function takePilotScenes(
  page: Page,
  id: string,
  pilot: Pilot,
  options: RunOptions,
  theme: Theme,
  locale: ShotLocale,
  outputDir: string,
  stage: StageComposer,
): Promise<ShotRecord[]> {
  const welcome = byText(fixtureText(locale).welcome, '[role="dialog"] button')
  await page.waitFor(`document.readyState === 'complete' && Boolean((${welcome}) || document.querySelector('[contenteditable="true"]'))`)
  if (await page.eval(`Boolean(${welcome})`)) {
    await clickControl(page, welcome, 'the preview notice')
    await page.waitFor(`!(${welcome})`)
  }
  await page.waitFor(`getComputedStyle(document.documentElement).colorScheme === ${JSON.stringify(theme)}`)
  const context = sceneContext(locale)
  const records: ShotRecord[] = []
  for (const scene of selectScenes(pilot, options.scene)) {
    const file = shotFileName(scene.id, theme, locale)
    try {
      const target = await scene.capture(page, context)
      const presentation = resolvePresentation(options.presentation, pilot, target)
      const record = await capture(page, target, theme, join(outputDir, file), pilot.viewport, { presentation, stage })
      assert.deepEqual(page.errors().exceptions, [], 'The page threw while preparing the scene')
      console.log(`  ${id}/${file} ${record.size.width}×${record.size.height} (width=${displayWidth(record.size.width)})`)
      records.push({ scene: scene.id, theme, locale, file, ...record })
    } catch (error) {
      const visible = await page.eval('document.body?.innerText?.slice(0, 1500)').catch(() => undefined)
      throw new Error(`${id}/${scene.id}/${locale}/${theme}: ${error instanceof Error ? error.message : String(error)}\n${visible ?? ''}\n${diagnostics(page)}`)
    }
  }
  return records
}

async function scanCustomPngs(outputDir: string, defaultLocale: ShotLocale): Promise<ShotRecord[]> {
  const entries = await scanPngDirectory(outputDir)
  return entries.map(({ file, size, sha256 }) => {
    const match = /^(?<scene>.+?)(?:-(?<locale>zh|en))?-(?<theme>light|dark)\.png$/u.exec(file)
    return {
      scene: match?.groups?.scene ?? file.replace(/\.png$/u, ''),
      locale: (match?.groups?.locale as ShotLocale | undefined) ?? defaultLocale,
      theme: (match?.groups?.theme as Theme | undefined) ?? 'light',
      file,
      size,
      sha256,
    }
  })
}

function normalizeCustomResult(result: CustomShotResult): { outDir?: string, records?: readonly ShotRecord[] } {
  if (result === undefined) return {}
  if (Array.isArray(result)) return { records: result }
  return result as { outDir?: string, records?: readonly ShotRecord[] }
}

/** Execute all targets discovered from `options.targets`. */
export async function runShots(options: RunOptions): Promise<RunSummary> {
  const cwd = options.cwd ?? process.cwd()
  const selectedThemes = options.themes ?? allThemes
  const scripts = await discoverScripts(options.targets, cwd)
  if (scripts.length === 0) throw new Error(`No shot scripts matched: ${options.targets.join(', ')}`)

  const loaded = await Promise.all(scripts.map(loadTarget))
  const active: { target: DiscoveredTarget, locales: readonly ShotLocale[] }[] = []

  for (const target of loaded) {
    if (target.kind === 'pilot') {
      const supported = pilotLocales(target.pilot)
      if (options.locale !== undefined && !supported.includes(options.locale)) {
        if (loaded.length === 1) {
          throw new Error(`${target.id} does not support locale ${options.locale} (supported: ${supported.join(', ')})`)
        }
        console.log(`Skipping ${target.id} (no ${options.locale} locale)`)
        continue
      }
      if (options.scene !== undefined && !target.pilot.scenes.some(scene => scene.id === options.scene)) {
        if (loaded.length === 1) throw new Error(`Unknown scene ${options.scene} in ${target.id}`)
        continue
      }
      if (options.scene === undefined && selectScenes(target.pilot, undefined).length === 0) {
        if (loaded.length === 1) {
          throw new Error(`${target.id} has only explicit scenes (${target.pilot.scenes.map(s => s.id).join(', ')}); pass --scene <id>`)
        }
        console.log(`Skipping ${target.id} (explicit scenes only)`)
        continue
      }
      active.push({ target, locales: options.locale === undefined ? supported : [options.locale] })
    } else {
      active.push({ target, locales: options.locale === undefined ? ['zh'] : [options.locale] })
    }
  }

  if (active.length === 0) throw new Error('No targets matched the requested filters')

  const hasPilot = active.some(item => item.target.kind === 'pilot')
  const [dsh, chrome] = hasPilot
    ? await Promise.all([version('dsh'), version(resolveChrome())])
    : [undefined, undefined]

  const keepCandidates = !options.write || options.out !== undefined
  const candidatesRoot = resolve(cwd, options.out ?? join(tmpdir(), 'dsh-shot-candidates'))
  const tmp = await mkdtemp(join(await realpath(tmpdir()), 'dsh-plugin-shots-'))
  const stage = new StageComposer()
  let fixtures: string | undefined
  let pendingRun: string | undefined

  try {
    fixtures = process.platform === 'darwin' ? await mkdtemp('/tmp/dsh-demo-') : tmp
    const pending = await createPendingRun(candidatesRoot)
    pendingRun = pending.pendingRun
    const destination = pending.destination
    const summaries: TargetRunSummary[] = []

    for (const { target, locales } of active) {
      const outputDir = join(pendingRun, target.id)
      await mkdir(outputDir, { recursive: true })

      if (target.kind === 'pilot') {
        const records: ShotRecord[] = []
        let built = options.prebuilt === true
        for (const locale of locales) {
          const workspace = join(fixtures, target.id, locale, workspaceName(locale))
          const localeRecords: ShotRecord[] = []
          for (const theme of selectedThemes) {
            console.log(`Capturing ${target.id} (${locale}/${theme})`)
            const home = join(tmp, target.id, locale, theme)
            await prepare(home, workspace, target.pluginDir, !built)
            built = true
            localeRecords.push(...await withEnvironment(
              { home, workspace, pluginDir: target.pluginDir },
              target.pilot,
              theme,
              locale,
              async url => {
                const page = await open(url, { scheme: theme, viewport: target.pilot.viewport ?? viewport })
                try {
                  return await takePilotScenes(page, target.id, target.pilot, options, theme, locale, outputDir, stage)
                } finally {
                  await page.close()
                }
              },
            ))
          }
          if (selectedThemes.length === 2) {
            for (const light of localeRecords.filter(record => record.theme === 'light')) {
              const dark = localeRecords.find(record => record.theme === 'dark' && record.scene === light.scene)
              assert.ok(dark)
              assertPair(light, dark)
            }
          }
          records.push(...localeRecords)
        }
        summaries.push({
          id: target.id,
          kind: 'pilot',
          pluginDir: target.pluginDir,
          outDir: target.outDir,
          locales,
          paired: selectedThemes.length === 2,
          records,
        })
      } else {
        console.log(`Running custom shots for ${target.id}`)
        const rawResult = await target.run({
          id: target.id,
          pluginDir: target.pluginDir,
          outputDir,
          outDir: target.outDir,
          themes: selectedThemes,
          locales,
          locale: options.locale,
          scene: options.scene,
          presentation: options.presentation,
          prebuilt: options.prebuilt === true,
          write: options.write === true,
          stage,
          prepare,
          withEnvironment,
          open,
          capture,
          assertPair,
        })
        const normalized = normalizeCustomResult(rawResult)
        const resolvedOutDir = normalized.outDir === undefined ? target.outDir : resolve(target.pluginDir, normalized.outDir)
        const records = normalized.records ?? await scanCustomPngs(outputDir, locales[0] ?? 'zh')
        for (const record of records) {
          console.log(`  ${target.id}/${record.file} ${record.size.width}×${record.size.height} (width=${displayWidth(record.size.width)})`)
        }
        summaries.push({
          id: target.id,
          kind: 'custom',
          pluginDir: target.pluginDir,
          outDir: resolvedOutDir,
          locales,
          paired: selectedThemes.length === 2,
          records,
        })
      }
    }

    const committed = await commitStagedRun({
      pendingRun,
      destination,
      targets: summaries,
      write: options.write,
      keepCandidates,
      metadata: { dsh, chrome, viewport },
      onWriteFile(dest, record) {
        const rel = relative(cwd, dest)
        const label = rel !== '' && !rel.startsWith('..') ? rel : dest
        console.log(`wrote ${label} (${record.size.width}×${record.size.height}, width=${displayWidth(record.size.width)})`)
      },
    })
    if (committed.destination !== undefined) {
      pendingRun = undefined
      console.log(committed.destination)
    }

    return { dsh, chrome, destination: committed.destination, written: committed.written, targets: summaries }
  } finally {
    await Promise.all([
      pendingRun === undefined ? undefined : rm(pendingRun, { recursive: true, force: true }),
      stage.close(),
      fixtures === undefined || fixtures === tmp ? undefined : rm(fixtures, { recursive: true, force: true }),
      rm(tmp, { recursive: true, force: true }),
    ])
  }
}
