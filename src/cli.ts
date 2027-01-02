#!/usr/bin/env node
/** CLI entry point for `@miorin/dsh-plugin-shots`. */

import { realpathSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { redact } from '@miorin/dsh-web-drive'
import { discoverScripts, loadTarget } from './discover.js'
import { runShots } from './runner.js'
import {
  pilotLocales,
  presentations,
  shotLocales,
  themes,
  type Presentation,
  type ShotLocale,
  type Theme,
} from './types.js'

export interface CliSelection {
  readonly targets: readonly string[]
  readonly scene?: string
  readonly themes: readonly Theme[]
  readonly locale?: ShotLocale
  readonly presentation?: Presentation
  readonly out?: string
  readonly write: boolean
  readonly prebuilt: boolean
  readonly list: boolean
  readonly help: boolean
}

const USAGE = [
  'Usage: dsh-plugin-shots [target-or-glob ...] [options]',
  '',
  'Targets default to scripts/shots.mts (or scripts/shots/index.mts) in the current directory.',
  'Pass files, plugin directories, or glob patterns to run multiple plugins at once.',
  '',
  'Options:',
  '  --write                    Write verified PNGs in place to each plugin outDir',
  '  --list                     List discovered shot scripts without launching Chrome',
  '  --scene <id>               Run only the named scene',
  '  --theme <light|dark>       Capture only one theme (skips light/dark pair check)',
  '  --locale <zh|en>           Capture only one locale (default: all locales declared by target)',
  '  --presentation <stage|plain>  Override global stage presentation',
  '  --out <directory>          Candidate output directory',
  '  --prebuilt                 Skip plugin build before linking',
  '  -h, --help                 Show this help',
].join('\n')

export function parseCliArgs(args: readonly string[]): CliSelection {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      scene: { type: 'string' },
      theme: { type: 'string' },
      locale: { type: 'string' },
      presentation: { type: 'string' },
      out: { type: 'string' },
      write: { type: 'boolean', default: false },
      prebuilt: { type: 'boolean', default: false },
      list: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  const selectedThemes = themes.filter(theme => values.theme === undefined || theme === values.theme)
  if (selectedThemes.length === 0) throw new Error(`Unknown theme ${values.theme}`)
  if (values.locale !== undefined && !shotLocales.includes(values.locale as ShotLocale)) {
    throw new Error(`Unknown locale ${values.locale}`)
  }
  if (values.presentation !== undefined && !presentations.includes(values.presentation as Presentation)) {
    throw new Error(`Unknown presentation ${values.presentation}`)
  }
  return {
    targets: positionals,
    scene: values.scene,
    themes: selectedThemes,
    locale: values.locale as ShotLocale | undefined,
    presentation: values.presentation as Presentation | undefined,
    out: values.out,
    write: values.write,
    prebuilt: values.prebuilt,
    list: values.list,
    help: values.help,
  }
}

export async function runCli(args: readonly string[], cwd = process.cwd()): Promise<void> {
  const selected = parseCliArgs(args)
  if (selected.help) {
    console.log(USAGE)
    return
  }
  if (selected.list) {
    const scripts = await discoverScripts(selected.targets, cwd)
    for (const script of scripts) {
      const target = await loadTarget(script)
      const rel = relative(cwd, script) || script
      if (target.kind === 'pilot') {
        console.log(`${target.id}\t${rel}\t${target.pilot.scenes.map(s => s.explicit ? `${s.id}*` : s.id).join(',')}\t${pilotLocales(target.pilot).join(',')}`)
      } else {
        console.log(`${target.id}\t${rel}\tcustom`)
      }
    }
    return
  }
  await runShots({
    targets: selected.targets,
    cwd,
    scene: selected.scene,
    themes: selected.themes,
    locale: selected.locale,
    presentation: selected.presentation,
    out: selected.out,
    write: selected.write,
    prebuilt: selected.prebuilt,
  })
}

function isDirectEntry(): boolean {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  }
}

if (isDirectEntry()) {
  runCli(process.argv.slice(2)).catch(error => {
    console.error(`dsh-plugin-shots: ${redact(error instanceof Error ? error.message : String(error))}`)
    process.exitCode = 1
  })
}
