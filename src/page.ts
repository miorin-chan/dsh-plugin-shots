/** Scripted CDP page driver for headless Chrome. */

import type { PathLike } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { freePort, launchChrome, openTarget, resolveChrome, Session, sleep } from './cdp.js'

export { sleep }

interface Viewport {
  width: number
  height: number
  /** Emulate a phone: touch input and a phone's user agent. Defaults to `false`. */
  mobile?: boolean
  /** Defaults to 2. */
  deviceScaleFactor?: number
}

/** Parameters of `Emulation.setDeviceMetricsOverride`. Chrome rejects the whole override when one is missing. */
interface DeviceMetrics {
  width: number
  height: number
  mobile: boolean
  deviceScaleFactor: number
}

export interface OpenOptions {
  scheme?: 'light' | 'dark' | 'no-preference'
  viewport?: Viewport
}

interface Point {
  x: number
  y: number
}

type ClickOutcome = Point | 'not-found' | 'hidden'

interface ScreenshotClip extends Point {
  width: number
  height: number
  /** PNG pixels per CSS pixel, whatever device scale the page emulates. Defaults to 2. */
  scale?: number
}

export interface ShotOptions {
  readonly omitBackground?: boolean
}

interface PageErrors {
  consoleErrors: string[]
  exceptions: string[]
  logErrors: string[]
}

export interface Page {
  session: Session
  center(finder: string): Promise<Point | null>
  click(finder: string): Promise<ClickOutcome>
  rightClick(finder: string): Promise<ClickOutcome>
  hover(finder: string): Promise<Point | 'not-found'>
  eval(expression: string): Promise<unknown>
  waitFor(expression: string, timeout?: number): Promise<unknown>
  typeInto(selector: string, value: string): Promise<string | undefined>
  key(key: string): Promise<void>
  reload(): Promise<void>
  shot<File extends PathLike | FileHandle>(file: File, clip?: ScreenshotClip, options?: ShotOptions): Promise<File>
  errors(): PageErrors
  close(): Promise<void>
}

/** The first visible control whose trimmed text starts with `text`. */
export const byText = (text: string, selector = 'button, [role="menuitem"], [role="menuitemradio"]') =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length > 0 && e.textContent.trim().startsWith(${JSON.stringify(text)})) ?? null`

/** The first control inside the viewport whose aria-label starts with `label`. */
export const byLabel = (label: string, selector = 'button, [role="menuitem"]') =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.x >= 0 && r.right <= innerWidth && r.y >= 0 && (e.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(label)}) }) ?? null`

/** The first element inside the viewport that matches `selector`. */
export const bySel = (selector: string) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.x >= 0 && r.right <= innerWidth }) ?? null`

/** The first sidebar row whose `data-row-key` starts with `prefix`. */
export const rowOf = (prefix: string) =>
  `[...document.querySelectorAll('[data-row-key]')].find(r => r.getAttribute('data-row-key').startsWith(${JSON.stringify(prefix)})) ?? null`

/** Pages that look for a phone read the browser's identity, not the size of its window. */
async function identifyAsPhone(session: Session): Promise<void> {
  const userAgent = String(await session.evaluate('navigator.userAgent'))
    .replace(/\([^)]*\)/u, '(Linux; Android 10; K)').replace(' Safari/', ' Mobile Safari/')
  await session.send('Emulation.setUserAgentOverride', {
    userAgent, platform: 'Linux armv81',
    userAgentMetadata: { platform: 'Android', platformVersion: '10', architecture: '', model: 'K', mobile: true },
  })
}

/** Open `url` in a fresh headless Chrome instance and return one page driver. */
export async function open(url: string, { scheme, viewport }: OpenOptions = {}): Promise<Page> {
  const chrome = resolveChrome()
  const port = await freePort()
  const launched = await launchChrome({ chrome, port, timeout: 60_000 })
  async function connect() {
    const session = await Session.open(await openTarget(launched.endpoint, 'about:blank'))
    try {
      for (const domain of ['Runtime', 'Log', 'Page']) await session.send(`${domain}.enable`)
      if (scheme !== undefined) {
        await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
      }
      if (viewport !== undefined) {
        const { width, height, mobile = false, deviceScaleFactor = 2 } = viewport
        const metrics: DeviceMetrics = { width, height, mobile, deviceScaleFactor }
        const { error } = await session.send('Emulation.setDeviceMetricsOverride', { ...metrics })
        if (error !== undefined) throw new Error(`Chrome rejected the viewport: ${JSON.stringify(error)}`)
        if (mobile) {
          await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
          await identifyAsPhone(session)
        }
      }
      await session.send('Page.navigate', { url })
      return session
    } catch (error) {
      session.close()
      throw error
    }
  }
  const session = await connect().catch(async error => {
    await launched.close()
    throw error
  })
  const center = async (finder: string): Promise<Point | null> => {
    const point = await session.evaluate(`(() => {
      const el = ${finder}
      if (el == null) return null
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })()`)
    if (point === null) return null
    if (typeof point === 'object' && 'x' in point && 'y' in point
      && typeof point.x === 'number' && typeof point.y === 'number') {
      return { x: point.x, y: point.y }
    }
    throw new Error('Chrome did not return the element center')
  }
  const mouse = async (point: Point, button: 'left' | 'right'): Promise<void> => {
    await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y })
    await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button, clickCount: 1 })
    await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button, clickCount: 1 })
  }
  return {
    session,
    center,
    async click(finder) {
      const point = await center(finder)
      if (point === null) return 'not-found'
      if (point.x === 0 && point.y === 0) return 'hidden'
      await mouse(point, 'left')
      return point
    },
    async rightClick(finder) {
      const point = await center(finder)
      if (point === null) return 'not-found'
      if (point.x === 0 && point.y === 0) return 'hidden'
      await mouse(point, 'right')
      return point
    },
    async hover(finder) {
      const point = await center(finder)
      if (point === null) return 'not-found'
      await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y })
      return point
    },
    eval: expression => session.evaluate(expression),
    async waitFor(expression, timeout = 15_000) {
      const deadline = Date.now() + timeout
      while (Date.now() < deadline) {
        const value = await session.evaluate(expression)
        if (value) return value
        await sleep(150)
      }
      throw new Error(`timed out waiting for: ${expression.slice(0, 160)}`)
    },
    async typeInto(selector, value) {
      const focused = await session.evaluate(`(() => {
        const field = [...document.querySelectorAll(${JSON.stringify(selector)})]
          .find(element => element.getClientRects().length > 0)
        if (field === undefined) return 'not-found'
        field.focus()
        field.select?.()
        return field.tagName.toLowerCase()
      })()`)
      if (focused === 'not-found') return 'not-found'
      await session.send('Input.insertText', { text: value })
      return typeof focused === 'string' ? focused : undefined
    },
    async key(key) {
      const codes: Partial<Record<string, number>> = { Escape: 27, Tab: 9, Enter: 13, End: 35 }
      await session.send('Input.dispatchKeyEvent', {
        type: 'keyDown', key, code: key, windowsVirtualKeyCode: codes[key] ?? 0,
        ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}),
      })
      await session.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: codes[key] ?? 0 })
    },
    async reload() {
      await session.send('Page.reload', { ignoreCache: true })
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline) {
        if (await session.evaluate('document.readyState') === 'complete') return
        await sleep(200)
      }
    },
    async shot(file, clip, options) {
      const omitBackground = options?.omitBackground === true
      if (omitBackground) {
        await session.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
      }
      try {
        const params: Record<string, unknown> = { format: 'png' }
        if (clip !== undefined) {
          // Chrome multiplies the clip scale by the device scale the page is emulating at this moment.
          const deviceScale = Number(await session.evaluate('devicePixelRatio'))
          params.clip = { ...clip, scale: (clip.scale ?? 2) / deviceScale }
        }
        if (omitBackground) params.omitBackground = true
        const { result } = await session.send('Page.captureScreenshot', params)
        if (typeof result !== 'object' || result === null || !('data' in result) || typeof result.data !== 'string') {
          throw new Error('Chrome did not return screenshot data')
        }
        await writeFile(file, Buffer.from(result.data, 'base64'))
        return file
      } finally {
        if (omitBackground) {
          await session.send('Emulation.setDefaultBackgroundColorOverride', {})
        }
      }
    },
    errors: () => ({ consoleErrors: session.consoleMessages(), exceptions: session.exceptions(), logErrors: session.logErrors() }),
    async close() {
      session.close()
      await launched.close()
    },
  }
}
