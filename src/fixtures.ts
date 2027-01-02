/** Screenshot-specific DSH fixtures and full-window capture helpers. */

import { mkdir, appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { addLocalPlugin, type SeedFixture } from '@miorin/dsh-web-drive'
import type { Page, ShotSize, ShotViewport, Target } from '@miorin/vitrine-shots'
import type { ShotLocale } from './types.js'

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

// --- Agent preset demo fixtures ---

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

export type { SeedFixture }
