import { readFile, rm, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { open, type Page } from './page.js'
import type { Pilot, Presentation, Target, Theme } from './types.js'

/** Frame padding and card corner radius in CSS px around the captured image. */
export const STAGE_PADDING = 32
export const STAGE_RADIUS = 12

const CARD_BG: Record<Theme, string> = { light: '#ffffff', dark: '#151517' }
const BACKDROP: Record<Theme, string> = {
  light: `radial-gradient(560px 380px at 6% 0%, rgba(65,118,230,.10), transparent 70%),
          radial-gradient(560px 400px at 96% 100%, rgba(65,210,172,.11), transparent 70%), #f2f4f7`,
  dark: `radial-gradient(560px 380px at 6% 0%, rgba(65,118,230,.18), transparent 70%),
         radial-gradient(560px 400px at 96% 100%, rgba(65,210,172,.10), transparent 70%), #0d0d0f`,
}
const SHADOW: Record<Theme, string> = {
  light: '0 0 0 .5px rgba(17,24,39,.12), 0 14px 30px -14px rgba(30,41,80,.28), 0 4px 10px -6px rgba(30,41,80,.12)',
  dark: '0 0 0 .5px rgba(255,255,255,.10), 0 16px 34px -14px rgba(0,0,0,.55), 0 4px 10px -6px rgba(0,0,0,.35)',
}

export function stageSize(clip: { width: number, height: number }, scale: number) {
  return { width: (clip.width + STAGE_PADDING * 2) * scale, height: (clip.height + STAGE_PADDING * 2) * scale }
}

export function stageHtml(options: { theme: Theme, width: number, height: number, image: string }) {
  const { theme, width, height, image } = options
  const outerWidth = width + STAGE_PADDING * 2
  const outerHeight = height + STAGE_PADDING * 2
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="${theme}">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${outerWidth}px; height: ${outerHeight}px; overflow: hidden; background: transparent; }
  #dsh-shot-stage { width: ${outerWidth}px; height: ${outerHeight}px; padding: ${STAGE_PADDING}px; background: ${BACKDROP[theme]}; }
  #dsh-shot-card { width: ${width}px; height: ${height}px; overflow: hidden; border-radius: ${STAGE_RADIUS}px; background: ${CARD_BG[theme]}; box-shadow: ${SHADOW[theme]}; }
  #dsh-shot-card img { display: block; width: ${width}px; height: ${height}px; }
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

  async compose(source: string, target: string, options: { theme: Theme, width: number, height: number, scale: number }) {
    const page = await (this.#page ??= open('about:blank', {
      viewport: { width: 1, height: 1, deviceScaleFactor: options.scale },
    }))
    const image = `data:image/png;base64,${(await readFile(source)).toString('base64')}`
    const html = stageHtml({ theme: options.theme, width: options.width, height: options.height, image })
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
      await page.shot(target)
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
