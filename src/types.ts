import type { assertPair, capture, open, Presentation, ShotClip, ShotSize, ShotViewport, StageComposer, Target, Theme, VitrineShotRecord } from '@miorin/vitrine-shots'
import type { prepare, withEnvironment } from './dsh.js'
import type { ScriptedTurn, ToolDirective } from './mock-llm.js'

export { presentations, themes } from '@miorin/vitrine-shots'
export type { Presentation, ScriptedTurn, ShotClip, ShotSize, ShotViewport, Target, Theme, ToolDirective, VitrineShotRecord }

export const shotLocales = ['zh', 'en'] as const
export type ShotLocale = (typeof shotLocales)[number]

export interface SceneContext {
  readonly locale: ShotLocale
  /** Pick the text for the current screenshot language. */
  pick(zh: string, en: string): string
}

export interface Scene {
  id: string
  /** Skip during default runs unless requested explicitly via `--scene <id>`. */
  explicit?: boolean
  capture(page: import('@miorin/vitrine-shots').Page, context: SceneContext): Promise<Target>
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
  modelName?: string
  turns?: readonly ScriptedTurn[]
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
  /** Allow installed sound alert plugins (such as `@miorin/dsh-session-sounds`) to play host audio instead of muting them by default. */
  allowSounds?: boolean
  seed?(
    fixture: SeedFixture,
    context: SceneContext,
  ): Promise<void | (() => void | Promise<void>)>
}

export interface ShotRecord extends VitrineShotRecord {
  readonly locale: ShotLocale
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
  /** Explicit CLI `--locale` filter, or `undefined` when omitted. */
  readonly locale?: ShotLocale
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

/** Select scenes for a run: omit `explicit` scenes unless a specific id is requested. */
export function selectScenes(pilot: Pick<Pilot, 'scenes'>, requestedScene?: string): readonly Scene[] {
  return requestedScene === undefined
    ? pilot.scenes.filter(scene => !scene.explicit)
    : pilot.scenes.filter(scene => scene.id === requestedScene)
}

/** Keep the disposable workspace name in the same language as the interface. */
export function workspaceName(locale: ShotLocale): string {
  return locale === 'en' ? 'Release Workspace' : '演示工作区'
}

/** Chinese captures keep their established names; other languages add a locale segment. */
export function shotFileName(scene: string, theme: string, locale: ShotLocale): string {
  return locale === defaultLocale ? `${scene}-${theme}.png` : `${scene}-${locale}-${theme}.png`
}
