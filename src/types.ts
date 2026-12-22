import type { Page } from './page.js'
import type { StageComposer } from './stage.js'
import type { assertPair, capture } from './capture.js'
import type { prepare, withEnvironment } from './dsh.js'
import type { open } from './page.js'

export const shotLocales = ['zh', 'en'] as const
export type ShotLocale = (typeof shotLocales)[number]

export const presentations = ['plain', 'stage'] as const
export type Presentation = (typeof presentations)[number]

export const themes = ['light', 'dark'] as const
export type Theme = (typeof themes)[number]

export interface SceneContext {
  readonly locale: ShotLocale
  /** Pick the text for the current screenshot language. */
  pick(zh: string, en: string): string
}

export interface Target {
  /** Page expression returning the plugin's real rendered element. */
  finder: string
  /** Crop around these rendered elements instead of the full target. */
  frame?: readonly string[]
  padding?: number
  /** Hide the surrounding shell on a neutral canvas without restyling the plugin. */
  isolate?: boolean
  /** Override the pilot's presentation for this scene. */
  presentation?: Presentation
  /** JSON-serializable evidence read from the UI, equal across themes. */
  witness: unknown
}

export interface Scene {
  id: string
  capture(page: Page, context: SceneContext): Promise<Target>
}

export interface ShotViewport {
  width: number
  height: number
  deviceScaleFactor: number
  mobile?: boolean
}

export interface SeedFixture {
  readonly home: string
  readonly workspace: string
  readonly pluginDir: string
}

export interface PilotModel {
  replyDelayMs?: number
  reply?: string
  title?: string
}

export interface Pilot {
  /** Short identifier; defaults to the plugin directory name without a leading `dsh-`. */
  id?: string
  /** Plugin directory; defaults to the repository containing the shot script. */
  pluginDir?: string
  /** Output directory relative to `pluginDir` used by `--write`. Defaults to `docs/assets/screenshots`. */
  outDir?: string
  /** Interface languages this pilot can stage. Defaults to Chinese only. */
  locales?: readonly ShotLocale[]
  /** Presentation used unless the CLI or a scene overrides it; defaults to `"stage"`. */
  presentation?: Presentation
  scenes: readonly Scene[]
  viewport?: ShotViewport
  /** Mock model output; pass a function when the reply depends on the interface language. */
  model?: PilotModel | ((context: SceneContext) => PilotModel)
  seed?(
    fixture: SeedFixture,
    context: SceneContext,
  ): Promise<void | (() => void | Promise<void>)>
}

export interface ShotRecord {
  readonly scene: string
  readonly theme: Theme
  readonly locale: ShotLocale
  readonly file: string
  readonly size: { readonly width: number, readonly height: number }
  readonly clip?: { readonly x: number, readonly y: number, readonly width: number, readonly height: number, readonly scale: number }
  readonly witness?: unknown
  readonly sha256: string
}

export type CustomShotResult =
  | void
  | readonly ShotRecord[]
  | { readonly outDir?: string, readonly records?: readonly ShotRecord[] }

export interface CustomShotContext {
  readonly id: string
  readonly pluginDir: string
  /** Staged candidate directory where PNG files should be written. */
  readonly outputDir: string
  /** Default in-place destination used when `--write` is passed. */
  readonly outDir: string
  readonly themes: readonly Theme[]
  readonly locales: readonly ShotLocale[]
  readonly scene?: string
  readonly presentation?: Presentation
  readonly prebuilt: boolean
  readonly write: boolean
  readonly stage: StageComposer
  readonly prepare: typeof prepare
  readonly withEnvironment: typeof withEnvironment
  readonly open: typeof open
  readonly capture: typeof capture
  readonly assertPair: typeof assertPair
}

export type CustomShotRunner = (context: CustomShotContext) => Promise<CustomShotResult>

export type ShotModule = Pilot | CustomShotRunner

export const defaultLocale: ShotLocale = 'zh'

export function sceneContext(locale: ShotLocale): SceneContext {
  return { locale, pick: (zh, en) => locale === 'en' ? en : zh }
}

export function pilotLocales(pilot: Pick<Pilot, 'locales'>): readonly ShotLocale[] {
  return pilot.locales ?? [defaultLocale]
}

/** Keep the disposable workspace name in the same language as the interface. */
export function workspaceName(locale: ShotLocale): string {
  return locale === 'en' ? 'Release Workspace' : '演示工作区'
}

/** Chinese captures keep their established names; other languages add a locale segment. */
export function shotFileName(scene: string, theme: string, locale: ShotLocale): string {
  return locale === defaultLocale ? `${scene}-${theme}.png` : `${scene}-${locale}-${theme}.png`
}
