export { animationsSettled, assertPair, capture, clipFor, displayWidth, pngSize, viewport } from './capture.js'
export type { CaptureOptions } from './capture.js'
export { Session, sleep } from './cdp.js'
export { parseCliArgs, runCli } from './cli.js'
export type { CliSelection } from './cli.js'
export { discoverScripts, loadTarget } from './discover.js'
export type { DiscoveredTarget } from './discover.js'
export { prepare, redact, withEnvironment } from './dsh.js'
export {
  activityFixtureItems,
  addActivityFixture,
  addBundle,
  addLocalPlugin,
  addSiblingPlugin,
  baselinePresetFor,
  chatNode,
  click,
  clickControl,
  clickDisplayed,
  completeSession,
  composer,
  composerElement,
  demoPresetFor,
  fixtureReply,
  fixtureText,
  fixtureTitle,
  menuItem,
  moveAway,
  newSession,
  newSessionButton,
  openPackage,
  openPluginDetail,
  openPlugins,
  openSessionMenu,
  packageDetail,
  pluginsButtonFor,
  pluginsPanel,
  pluginTab,
  pointerAway,
  pressLetterShortcut,
  q,
  renameSession,
  returnToConversation,
  revealTarget,
  seedDemoPreset,
  sendDraft,
  sendMessage,
  sessionProjectKey,
  sessionRow,
  startDemoConversation,
  typeDraft,
  typeMessage,
  writeInertBundle,
} from './fixtures.js'
export { byLabel, bySel, byText, open, rowOf } from './page.js'
export type { OpenOptions, Page, ShotOptions } from './page.js'
export { runShots } from './runner.js'
export type { RunOptions, RunSummary, TargetRunSummary } from './runner.js'
export { resolvePresentation, STAGE_PADDING, STAGE_RADIUS, StageComposer, stageHtml, stageRadius, stageSize } from './stage.js'
export { pilotLocales, presentations, shotFileName, shotLocales, themes, workspaceName } from './types.js'
export type {
  CustomShotContext,
  CustomShotResult,
  CustomShotRunner,
  Pilot,
  PilotModel,
  Presentation,
  Scene,
  SceneContext,
  SeedFixture,
  ShotLocale,
  ShotModule,
  ShotRecord,
  ShotViewport,
  Target,
  Theme,
} from './types.js'
