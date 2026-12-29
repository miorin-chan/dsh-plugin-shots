/** Shared DSH UI interaction helpers and demo fixtures for screenshot scripts. */

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { byLabel, bySel, byText, type Page, type ShotSize, type ShotViewport, type Target } from '@miorin/vitrine-shots'
import type { SeedFixture, ShotLocale } from './types.js'

const execute = promisify(execFile)
const SAFE_PROJECT_KEY_CHAR = /^[A-Za-z0-9._-]$/u

/**
 * Encode a working directory path into DSH's session persistence project key
 * (`@deepseek-ai/dsh-session-persistence-jsonl` `0.4.0-rc.1` contract).
 */
export function sessionProjectKey(cwd: string): string {
  if (cwd.length === 0) {
    throw new Error('cannot encode an empty project path')
  }
  let encoded = ''
  let lastWasSeparator = false
  for (let i = 0; i < cwd.length; i += 1) {
    const ch = cwd[i]
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!lastWasSeparator) {
        encoded += '-'
        lastWasSeparator = true
      }
      continue
    }
    lastWasSeparator = false
    if (SAFE_PROJECT_KEY_CHAR.test(ch)) {
      encoded += ch
    } else {
      encoded += `~${cwd.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')}`
    }
  }
  const body = (encoded.replace(/^-+/u, '') || 'root').slice(0, 251)
  return `--${body}--`
}

// --- DOM query & pointer helpers ---

export const q = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`
export const composer = '[data-composer-input][contenteditable="true"]'
export const composerElement = q('[data-composer-input="true"]')

export async function click(page: Page, finder: string, label = finder) {
  await page.waitFor(`Boolean(${finder})`, 15_000)
  assert.equal(typeof await page.click(finder), 'object', `Could not click ${label}`)
}

export async function pointerAway(page: Page, x = 5, y = 5) {
  await page.session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
}

export const moveAway = (page: Page) => pointerAway(page, 420, 100)

// --- Localized demo conversation fixtures ---

export interface FixtureText {
  readonly locale: ShotLocale
  readonly title: string
  readonly reply: string
  readonly prompt: string
  readonly send: string
  readonly welcome: string
  readonly newSession: string
  readonly newSessionAria: string
  readonly rename: string
  readonly renameTitle: string
  readonly sessionName: string
  readonly plugins: string
}

const texts: Record<ShotLocale, FixtureText> = {
  zh: {
    locale: 'zh',
    title: '发布前检查',
    reply: '先确认界面和截图，再整理发布说明。',
    prompt: '请整理发布前的检查清单。',
    send: '发送消息',
    welcome: '继续',
    newSession: '新会话',
    newSessionAria: '新建会话',
    rename: '重命名',
    renameTitle: '重命名会话',
    sessionName: '会话名称',
    plugins: '插件',
  },
  en: {
    locale: 'en',
    title: 'Release check',
    reply: 'Confirm the interface and screenshots first, then prepare the release notes.',
    prompt: 'Outline the pre-release checklist.',
    send: 'Send message',
    welcome: 'Continue',
    newSession: 'New Session',
    newSessionAria: 'New session',
    rename: 'Rename',
    renameTitle: 'Rename session',
    sessionName: 'Session name',
    plugins: 'Plugins',
  },
}

export function fixtureText(locale: ShotLocale = 'zh'): FixtureText {
  return texts[locale]
}

export const fixtureTitle = fixtureText().title
const fixturePrompt = fixtureText().prompt
export const fixtureReply = fixtureText().reply

export async function typeDraft(page: Page, text: string) {
  await click(page, bySel(composer), 'message composer')
  await page.session.send('Input.insertText', { text })
  await page.waitFor(`document.activeElement?.closest(${JSON.stringify(composer)})?.innerText.includes(${JSON.stringify(text)})`)
}

export async function sendDraft(page: Page, text: string) {
  await typeDraft(page, text)
  await page.key('Enter')
  await page.waitFor(`!document.querySelector(${JSON.stringify(composer)})?.innerText.includes(${JSON.stringify(text)})`)
}

export function chatNode(text: string) {
  return `[...document.querySelectorAll('[data-chat-node-key]')].find(row => row.innerText.includes(${JSON.stringify(text)})) ?? null`
}

// --- Sidebar & session helpers ---

export const sessionRow = (title = fixtureTitle, scope = '') =>
  `[...document.querySelectorAll(${JSON.stringify(`${scope} [data-row-key^="session:"]`.trim())})].find(row =>
    row.getClientRects().length && [...row.children].some(cell => cell.textContent === ${JSON.stringify(title)})) ?? null`

export async function typeMessage(page: Page, text: string) {
  await click(page, composerElement)
  await page.session.send('Input.insertText', { text })
  await page.waitFor(`(${composerElement})?.textContent === ${JSON.stringify(text)}`)
}

export async function sendMessage(page: Page, text = fixturePrompt, locale: ShotLocale = 'zh') {
  await typeMessage(page, text)
  await click(page, byLabel(fixtureText(locale).send, 'button:not(:disabled)'))
}

export async function completeSession(page: Page, prompt?: string, locale: ShotLocale = 'zh') {
  const text = fixtureText(locale)
  await sendMessage(page, prompt ?? text.prompt, locale)
  await page.waitFor(`document.body.innerText.includes(${JSON.stringify(text.reply)}) && Boolean(${sessionRow(text.title)})`, 30_000)
}

export async function openSessionMenu(page: Page, row = sessionRow()) {
  await page.waitFor(`Boolean(${row})`)
  assert.equal(typeof await page.rightClick(row), 'object', 'Cannot open session context menu')
  await page.waitFor(`Boolean(document.querySelector('[data-context-menu][role="menu"] [role="menuitem"]'))`)
}

export const menuItem = (label: string) => byText(label, '[data-context-menu] [role="menuitem"]')
export const newSessionButton = (locale: ShotLocale = 'zh') => {
  const text = fixtureText(locale)
  return byText(text.newSession, `button[aria-label=${JSON.stringify(text.newSessionAria)}]`)
}
export const newSession = newSessionButton()

export async function renameSession(page: Page, title: string, locale: ShotLocale = 'zh') {
  const text = fixtureText(locale)
  await openSessionMenu(page, sessionRow(text.title))
  await click(page, menuItem(text.rename))
  const dialog = `[role="dialog"][aria-label=${JSON.stringify(text.renameTitle)}]`
  const input = `${dialog} input[aria-label=${JSON.stringify(text.sessionName)}]`
  await click(page, q(input))
  const modifiers = process.platform === 'darwin' ? 4 : 2
  await page.session.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers, commands: ['selectAll'],
  })
  await page.session.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers,
  })
  await page.session.send('Input.insertText', { text: title })
  await page.waitFor(`(${q(input)})?.value === ${JSON.stringify(title)}`)
  await click(page, byText(text.rename, `${dialog} button`))
  await page.waitFor(`!(${q(input)}) && Boolean(${sessionRow(title)})`)
}

// --- Workspace & Agent preset fixtures ---

export async function startDemoConversation(page: Page, locale: ShotLocale = 'zh') {
  const text = fixtureText(locale)
  await page.waitFor(`Boolean(${bySel(composer)})`)
  assert.equal(await page.typeInto(composer, text.prompt), 'div', 'Could not enter the demo message')
  const send = byLabel(text.send)
  await page.waitFor(`(() => { const button = ${send}; return button && !button.disabled })()`)
  await click(page, send, 'send message')
  await page.waitFor(`Boolean(${chatNode(text.reply)})`, 30_000)
}

interface PresetText {
  readonly id: string
  readonly name: string
  readonly description: string
}

const demoPresets: Record<ShotLocale, PresetText & { readonly persona: string }> = {
  zh: {
    id: 'release-review',
    name: '发布审阅',
    description: '专注于核对发布说明，保留文件读取能力。',
    persona: '专注于核对发布说明。',
  },
  en: {
    id: 'release-review',
    name: 'Release Review',
    description: 'Checks release notes and can still read files.',
    persona: 'Focus on checking the release notes.',
  },
}

const baselinePresets: Record<ShotLocale, PresetText> = {
  zh: { id: 'release-prep', name: '发布准备', description: '整理发布资料，可以读取工作区文件并运行检查命令。' },
  en: { id: 'release-prep', name: 'Release Prep', description: 'Prepares release material, reads workspace files and runs checks.' },
}

export const demoPresetFor = (locale: ShotLocale) => demoPresets[locale]
export const baselinePresetFor = (locale: ShotLocale) => baselinePresets[locale]

export async function seedDemoPreset(home: string, includeBaseline = false, locale: ShotLocale = 'zh') {
  const demoPreset = demoPresetFor(locale)
  const baselinePreset = baselinePresetFor(locale)
  const baseline = includeBaseline ? `    - id: preset-${baselinePreset.id}
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: ${baselinePreset.id}
        name: ${JSON.stringify(baselinePreset.name)}
        description: ${JSON.stringify(baselinePreset.description)}
        order: 0
        plugins:
          - id: tool-fs
            name: '@deepseek-ai/dsh-tool-fs'
          - id: tool-bash
            name: '@deepseek-ai/dsh-tool-bash'
` : ''
  await appendFile(join(home, 'profiles', 'web', 'cordis.patch.yml'), `- insert:
    - id: preset-${demoPreset.id}
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: ${demoPreset.id}
        name: ${JSON.stringify(demoPreset.name)}
        description: ${JSON.stringify(demoPreset.description)}
        order: 0
        plugins:
          - id: tool-fs
            name: '@deepseek-ai/dsh-tool-fs'
            config:
              canWrite: false
          - id: release-persona
            name: '@deepseek-ai/dsh-persona'
            config:
              prefix: ${JSON.stringify(demoPreset.persona)}
${baseline}`)
}

// --- Plugin manager & bundle helpers ---

export async function addBundle(home: string, spec: string) {
  await execute('dsh', ['plugin', '--profile', 'web', 'add', spec], {
    env: { ...process.env, DSH_HOME: home }, timeout: 45_000,
  })
}

export const WINDOW_VIEWPORT: ShotViewport = Object.freeze({ width: 1280, height: 720, deviceScaleFactor: 1 })

/** Resize the emulated Chrome viewport to a uniform full-window frame (defaults to 1280×720). */
export async function setWindowViewport(page: Page, size: ShotSize = WINDOW_VIEWPORT): Promise<void> {
  await page.session.send('Emulation.setDeviceMetricsOverride', {
    width: size.width,
    height: size.height,
    deviceScaleFactor: 1,
    mobile: false,
  })
}

/** Capture target covering the full DSH document viewport without padding or isolation. */
export function windowTarget(witness: unknown): Target {
  return { finder: 'document.documentElement', padding: 0, witness }
}

export function addLocalPlugin(home: string, pluginPath: string) {
  return addBundle(home, `link:${resolve(pluginPath)}`)
}

export function addSiblingPlugin(fixture: Pick<SeedFixture, 'home' | 'pluginDir'>, name: string) {
  return addLocalPlugin(fixture.home, resolve(fixture.pluginDir, '..', name))
}

export async function writeInertBundle(directory: string, name: string, title: string, version = '1.0.0') {
  await mkdir(join(directory, 'locale'), { recursive: true })
  await Promise.all([
    writeFile(join(directory, 'package.json'), JSON.stringify({
      name, version, type: 'module', description: title, exports: { '.': './index.js', './locale/*.json': './locale/*.json' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }), { flag: 'wx' }),
    writeFile(join(directory, 'index.js'), 'export function apply() {}\n', { flag: 'wx' }),
    writeFile(join(directory, 'cordis.patch.yml'), `- insert:\n    - id: ${name}\n      name: ${name}\n`, { flag: 'wx' }),
    writeFile(join(directory, 'locale/zh.json'), JSON.stringify({ meta: { title, description: '截图回放使用的演示插件。' } }), { flag: 'wx' }),
    writeFile(join(directory, 'locale/en.json'), JSON.stringify({ meta: { title, description: 'Demo plugin for screenshots.' } }), { flag: 'wx' }),
  ])
}

export const pluginsButtonFor = (locale: ShotLocale = 'zh') => {
  const text = fixtureText(locale)
  const panel = locale === 'en' ? 'nav[aria-label="Global panels"]' : 'nav[aria-label="全局面板"]'
  return q(`${panel} button[aria-label=${JSON.stringify(text.plugins)}]`)
}
export const pluginsPanel = q('[data-plugin-panel]')
export const packageDetail = (name: string) => `[data-plugin-detail="${name}"]`
export const pluginTab = (id: string) => q(`[data-plugin-panel] [role="tab"][id$="-${id}"]`)

export async function clickControl(page: Page, finder: string, label: string) {
  await page.waitFor(`Boolean((${finder})?.getClientRects().length)`, 20_000)
  await page.eval(`(${finder}).scrollIntoView({block:'nearest', inline:'nearest', behavior:'instant'})`)
  // Panels keep moving while their content arrives, so the control must also hold still between two samples.
  await page.waitFor(`(async () => {
    const before = (${finder})?.getBoundingClientRect();
    await new Promise(done => setTimeout(done, 150));
    const el = (${finder});
    if (!before || !el || el.disabled) return false;
    const {x, y, width, height} = el.getBoundingClientRect();
    if (x !== before.x || y !== before.y) return false;
    const hit = document.elementFromPoint(x + width / 2, y + height / 2);
    return el.contains(hit);
  })()`)
  if (typeof await page.click(finder) !== 'object') throw new Error(`Could not click ${label}`)
}

export async function revealTarget(page: Page, finder: string) {
  await page.waitFor(`Boolean((${finder})?.getClientRects().length)`)
  await page.eval(`(${finder}).scrollIntoView({block:'center', behavior:'instant'})`)
  await pointerAway(page)
}

export async function openPlugins(page: Page, locale: ShotLocale = 'zh') {
  if (!(await page.eval(`Boolean(${pluginsPanel})`))) await clickControl(page, pluginsButtonFor(locale), 'Plugins sidebar entry')
  await page.waitFor(`Boolean(${pluginsPanel})`)
}

export async function openPackage(page: Page, name: string, locale: ShotLocale = 'zh') {
  await openPlugins(page, locale)
  // Narrow pages keep the details in the document while they show the list.
  const shown = `Boolean((${q(packageDetail(name))})?.checkVisibility())`
  if (await page.eval(shown)) return
  // The page can open on a tab another plugin contributes. Only the native tab lists the packages.
  const installed = pluginTab('installed')
  if (await page.eval(`(${installed})?.getAttribute('aria-selected') === 'false'`)) await clickControl(page, installed, 'native plugins tab')
  await clickControl(page, q(`[data-plugin-package="${name}"] button:not([role="switch"])`), `details for ${name}`)
  await page.waitFor(shown)
}

// --- Appearance & shortcut helpers ---

export async function clickDisplayed(page: Page, finder: string, label: string) {
  await page.waitFor(`(() => {
    const element = ${finder}
    if (!element || !element.checkVisibility()) return false
    const { x, y, width, height } = element.getBoundingClientRect()
    return element.contains(document.elementFromPoint(x + width / 2, y + height / 2))
  })()`)
  await click(page, finder, label)
}

export async function pressLetterShortcut(page: Page, shortcut: string, letter: 'B' | 'P') {
  const keys = shortcut.toLowerCase().split('+')
  const modifiers = (keys.includes('alt') ? 1 : 0) | (keys.includes('control') ? 2 : 0)
    | (keys.includes('meta') ? 4 : 0) | (keys.includes('shift') ? 8 : 0)
  for (const type of ['rawKeyDown', 'keyUp']) {
    await page.session.send('Input.dispatchKeyEvent', {
      type, key: letter, code: `Key${letter}`, windowsVirtualKeyCode: letter.charCodeAt(0), modifiers,
    })
  }
}

/** `openPackage` for a workspace plugin named by its short id, such as `sidebar-brand`. */
export const openPluginDetail = (page: Page, id: string, locale: ShotLocale = 'zh') =>
  openPackage(page, `@miorin/dsh-${id}`, locale)

export async function returnToConversation(page: Page, locale: ShotLocale = 'zh') {
  const text = fixtureText(locale)
  await click(page, byText(text.newSession, `[data-slot="sidebar"] button[aria-label=${JSON.stringify(text.newSessionAria)}]`), 'New conversation')
  await page.waitFor(`!(${bySel('[data-plugin-panel]')})`)
}

// --- Activity Hub demo fixture ---

export interface ActivityFixtureItem {
  readonly id: string
  readonly title: string
  readonly kindLabel: string
  readonly subtitle: string
  readonly meta: string
  readonly urgency: 'attention' | 'active'
  readonly tone: 'warn' | 'brand' | 'business'
  readonly ariaHasPopup?: 'dialog'
  readonly timestamp: number
}

export function activityFixtureItems(locale: ShotLocale): ActivityFixtureItem[] {
  const now = Date.now()
  if (locale === 'zh') {
    return ([
      { id: 'approval', title: '运行 npm run check', kindLabel: '审批', subtitle: '发布前检查', meta: '刚刚', urgency: 'attention', tone: 'warn', ariaHasPopup: 'dialog' },
      { id: 'question', title: '选择要发布的渠道', kindLabel: '待回答', subtitle: '发布前检查', meta: '1 分钟前', urgency: 'attention', tone: 'brand', ariaHasPopup: 'dialog' },
      { id: 'service', title: '启动预览服务', kindLabel: '服务', subtitle: '发布前检查', meta: '等待启动', urgency: 'attention', tone: 'warn', ariaHasPopup: 'dialog' },
      { id: 'job', title: '检查演示索引', kindLabel: '后台任务', subtitle: '更新演示索引', meta: '运行中', urgency: 'active', tone: 'business' },
    ] as const).map((item, index): ActivityFixtureItem => ({ ...item, timestamp: now - (index + 1) * 60_000 }))
  }
  return ([
    { id: 'approval', title: 'Run npm run check', kindLabel: 'Approval', subtitle: 'Release check', meta: 'just now', urgency: 'attention', tone: 'warn', ariaHasPopup: 'dialog' },
    { id: 'question', title: 'Choose release channel', kindLabel: 'Question', subtitle: 'Release check', meta: '1 min ago', urgency: 'attention', tone: 'brand', ariaHasPopup: 'dialog' },
    { id: 'service', title: 'Start the preview server', kindLabel: 'Service', subtitle: 'Release check', meta: 'Waiting to start', urgency: 'attention', tone: 'warn', ariaHasPopup: 'dialog' },
    { id: 'job', title: 'Check the demo index', kindLabel: 'Job', subtitle: 'Refresh the demo index', meta: 'Running', urgency: 'active', tone: 'business' },
  ] as const).map((item, index): ActivityFixtureItem => ({ ...item, timestamp: now - (index + 1) * 60_000 }))
}

export async function addActivityFixture(home: string, locale: ShotLocale) {
  const name = 'dsh-shot-activity-fixture'
  const directory = join(home, name)
  await mkdir(directory, { recursive: true })
  const items = activityFixtureItems(locale)
  const code = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(name)},
  factory() {
    var module = { exports: {} };
    var items = ${JSON.stringify(items)};
    var listeners = new Set();
    var itemsSource = {
      getSnapshot: function () { return items; },
      subscribe: function (listener) {
        listeners.add(listener);
        return function () { listeners.delete(listener); };
      }
    };
    function apply(ctx) {
      ctx.inject(['sidebarActivityHub'], function (scope) {
        var hub = scope.get('sidebarActivityHub');
        if (!hub || typeof hub.registerSource !== 'function') return;
        scope.effect(function () {
          return hub.registerSource({
            id: 'shot-fixture',
            order: 40,
            items: itemsSource,
            onActivate: function (itemId) {
              items = items.map(function (item) {
                return item.id === itemId ? Object.assign({}, item, { active: true }) : item;
              });
              listeners.forEach(function (listener) { listener(); });
            }
          });
        }, 'shot-activity-fixture');
      });
    }
    module.exports = { apply: apply, inject: [] };
    return module.exports;
  }
});
`
  await Promise.all([
    writeFile(join(directory, 'package.json'), JSON.stringify({
      name, version: '1.0.0', type: 'module', description: 'Disposable Activity Hub source for screenshots.',
      exports: { '.': './index.js', './client': './client.js' },
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
    }, null, 2) + '\n', { flag: 'wx' }),
    writeFile(join(directory, 'index.js'), 'export function apply() {}\n', { flag: 'wx' }),
    writeFile(join(directory, 'client.js'), code, { flag: 'wx' }),
    writeFile(join(directory, 'cordis.patch.yml'), `- insert:\n    - id: ${name}\n      name: ${name}\n`, { flag: 'wx' }),
  ])
  await addLocalPlugin(home, directory)
}
