import { readFile, rm, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { open, type Page } from './page.js'
import type { Pilot, Presentation, Target, Theme } from './types.js'

/** Frame padding and card corner radius in CSS px around the captured image. */
export const STAGE_PADDING = 0
export const STAGE_RADIUS = 14

const CARD_BORDER: Record<Theme, string> = { light: '#e4e6ea', dark: '#2c2c2f' }

export function stageRadius(size: { width: number, height: number }, preferred = STAGE_RADIUS): number {
  return Math.max(1, Math.min(preferred, Math.floor(Math.min(size.width, size.height) / 3)))
}

export function stageSize(clip: { width: number, height: number }, scale: number) {
  return { width: (clip.width + STAGE_PADDING * 2) * scale, height: (clip.height + STAGE_PADDING * 2) * scale }
}

export function stageHtml(options: { theme: Theme, width: number, height: number, image: string, radius?: number }) {
  const { theme, width, height, image } = options
  const outerWidth = width + STAGE_PADDING * 2
  const outerHeight = height + STAGE_PADDING * 2
  const radius = stageRadius({ width, height }, options.radius ?? STAGE_RADIUS)
  const clipRadius = Math.max(0, radius - 0.5)
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="${theme}">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${outerWidth}px; height: ${outerHeight}px; overflow: hidden; background: transparent; }
  #dsh-shot-stage { width: ${outerWidth}px; height: ${outerHeight}px; padding: ${STAGE_PADDING}px; background: transparent; }
  #dsh-shot-card { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; border-radius: ${radius}px; background: transparent; }
  #dsh-shot-card img { display: block; width: ${width}px; height: ${height}px; clip-path: inset(0.5px round ${clipRadius}px); }
  #dsh-shot-card::after { content: ''; position: absolute; inset: 0; border-radius: ${radius}px; border: 1px solid ${CARD_BORDER[theme]}; pointer-events: none; }
</style>
</head>
<body>
<div id="dsh-shot-stage"><div id="dsh-shot-card"><img src="${image}" alt=""></div></div>
</body>
</html>
`
}

/** Precedence: explicit CLI option, then the scene, then the pilot, then the global stage default. */
export function resolvePresentation(
  choice: Presentation | undefined,
  pilot: Pick<Pilot, 'presentation'>,
  target: Pick<Target, 'presentation'>,
): Presentation {
  return choice ?? target.presentation ?? pilot.presentation ?? 'stage'
}

/** Renders staged screenshots in one reusable headless Chrome page. */
export class StageComposer {
  #page: Promise<Page> | undefined

  async compose(source: string, target: string, options: { theme: Theme, width: number, height: number, scale: number, radius?: number }) {
    const page = await (this.#page ??= open('about:blank', {
      viewport: { width: 1, height: 1, deviceScaleFactor: options.scale },
    }))
    const image = `data:image/png;base64,${(await readFile(source)).toString('base64')}`
    const html = stageHtml({ theme: options.theme, width: options.width, height: options.height, image, radius: options.radius })
    const file = `${target}.stage.html`
    await writeFile(file, html)
    try {
      await page.session.send('Page.navigate', { url: pathToFileURL(file).href })
      await page.waitFor(`Boolean(document.getElementById('dsh-shot-stage'))
        && [...document.images].every(img => img.complete && img.naturalWidth > 0)`)
      await page.session.send('Emulation.setDeviceMetricsOverride', {
        width: options.width + STAGE_PADDING * 2,
        height: options.height + STAGE_PADDING * 2,
        deviceScaleFactor: options.scale,
        mobile: false,
      })
      await page.eval('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
      await page.shot(target, undefined, { omitBackground: true })
    } finally {
      await rm(file, { force: true })
    }
  }

  async close() {
    const page = this.#page
    this.#page = undefined
    if (page !== undefined) await (await page).close()
  }
}
