import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import type { Page } from './page.js'
import { STAGE_RADIUS, stageSize, type StageComposer } from './stage.js'
import type { Presentation, ShotViewport, Target, Theme } from './types.js'

/** The page area of a 1440×900 Chrome window, at which every desktop screenshot so far was taken. */
export const viewport: ShotViewport = { width: 1440, height: 813, deviceScaleFactor: 1 }
/** PNG pixels per CSS pixel. Independent of the emulated device scale, which only affects layout and media queries. */
const OUTPUT_SCALE = 2
/** Bounds desktop crops, padding included. Taller than `viewport` because some scenes resize the page up to 900 px. */
const cropLimit: Size = { width: 1440, height: 900 }
const canvas = { light: '#f2f3f5', dark: '#0d0d0f' }

interface Size { width: number, height: number }
interface Rect extends Size { x: number, y: number }
interface Measured extends Rect { radius: number }

export function clipFor(rect: Rect, padding: number, frame: Size = cropLimit) {
  if (![rect.x, rect.y, rect.width, rect.height, padding].every(Number.isFinite)
    || rect.width <= 0 || rect.height <= 0 || padding < 0
    || rect.x < 0 || rect.y < 0 || rect.x + rect.width > frame.width || rect.y + rect.height > frame.height) {
    throw new Error('Screenshot target must be visible and fully inside the viewport')
  }
  const x = Math.max(0, Math.floor(rect.x - padding))
  const y = Math.max(0, Math.floor(rect.y - padding))
  const right = Math.min(frame.width, Math.ceil(rect.x + rect.width + padding))
  const bottom = Math.min(frame.height, Math.ceil(rect.y + rect.height + padding))
  return { x, y, width: right - x, height: bottom - y, scale: OUTPUT_SCALE }
}

function isMeasured(value: unknown): value is Measured {
  return typeof value === 'object' && value !== null
    && 'x' in value && 'y' in value && 'width' in value && 'height' in value && 'radius' in value
    && [value.x, value.y, value.width, value.height, value.radius].every(v => typeof v === 'number')
}

const attr = 'data-dsh-plugin-shots-hidden'
const stylesheet = 'dsh-plugin-shots-canvas'

/** Wait until finite, advancing animations in a finder's subtree have finished. */
export const animationsSettled = (finder: string) => `(() => {
  const el = ${finder};
  if (!el) return false;
  return !el.getAnimations({ subtree: true }).some(animation => {
    if (animation.playState !== 'running' || animation.currentTime === null) return false;
    const timing = animation.effect?.getTiming();
    if (timing === undefined || timing.iterations === Infinity) return false;
    const duration = typeof timing.duration === 'number' ? timing.duration : Number(timing.duration);
    return Number.isFinite(duration);
  });
})()`

async function measure(page: Page, target: Target): Promise<Measured> {
  if (target.frame?.length === 0) throw new Error('Screenshot frame must contain at least one finder')
  const value = await page.eval(`(() => {
    const target = (${target.finder});
    if (!target || getComputedStyle(target).visibility !== 'visible') return null;
    const elements = ${target.frame === undefined ? '[target]' : `[${target.frame.map(finder => `(${finder})`).join(', ')}]`};
    if (elements.some(el => !el || getComputedStyle(el).visibility !== 'visible'
      || (${Boolean(target.isolate)} && !target.contains(el)))) return null;
    const rects = elements.map(el => el.getBoundingClientRect());
    if (rects.some(r => r.width <= 0 || r.height <= 0)) return null;
    const x = Math.min(...rects.map(r => r.left));
    const y = Math.min(...rects.map(r => r.top));
    const width = Math.max(...rects.map(r => r.right)) - x;
    const height = Math.max(...rects.map(r => r.bottom)) - y;
    const style = ${target.frame === undefined ? 'getComputedStyle(target)' : 'null'};
    const radius = style === null ? 0 : Math.min(
      parseFloat(style.borderTopLeftRadius) || 0,
      parseFloat(style.borderTopRightRadius) || 0,
      parseFloat(style.borderBottomRightRadius) || 0,
      parseFloat(style.borderBottomLeftRadius) || 0,
    );
    return { x, y, width, height, radius };
  })()`)
  if (!isMeasured(value)) throw new Error('Screenshot target/frame was not visible or was outside the isolated target')
  return value
}

export interface CaptureOptions {
  presentation?: Presentation
  stage?: StageComposer
}

export async function capture(page: Page, target: Target, theme: Theme, path: string, frame: Size = cropLimit,
  options: CaptureOptions = {}) {
  const presentation = options.presentation ?? 'plain'
  const temporary = presentation === 'stage'
  const raw = temporary ? `${path}.source.png` : path
  const witness = JSON.stringify(target.witness)
  if (witness === undefined) throw new Error('Screenshot witness must be JSON-serializable')
  await page.eval('document.fonts.ready.then(() => true)')
  await page.waitFor(animationsSettled(target.finder))
  const padding = target.padding ?? 20
  const measured = await measure(page, target)
  const clip = clipFor(measured, padding, frame)
  try {
    try {
      if (target.isolate) {
        await page.eval(`(() => {
          let node = (${target.finder});
          while (node && node !== document.body && node.parentElement) {
            for (const sibling of node.parentElement.children) if (sibling !== node) sibling.setAttribute('${attr}', '');
            node = node.parentElement;
          }
          const style = document.createElement('style');
          style.id = '${stylesheet}';
          style.textContent = 'html, body { background: ${canvas[theme]} !important } '
            + '[${attr}] { opacity: 0 !important }';
          document.head.append(style);
        })()`)
      }
      await page.shot(raw, clip)
    } finally {
      if (target.isolate) {
        await page.eval(`document.getElementById('${stylesheet}')?.remove(); document.querySelectorAll('[${attr}]').forEach(el => el.removeAttribute('${attr}'))`)
      }
    }
    const rawSize = pngSize(await readFile(raw))
    assert.deepEqual(rawSize, { width: clip.width * clip.scale, height: clip.height * clip.scale },
      'Chrome screenshot size must match the crop at the output scale')
    if (temporary) {
      if (options.stage === undefined) throw new Error('Stage presentation needs a StageComposer')
      const radius = padding === 0 && measured.radius > 0
        ? Math.max(STAGE_RADIUS, Math.round(measured.radius))
        : undefined
      await options.stage.compose(raw, path, {
        theme, width: clip.width, height: clip.height, scale: clip.scale, radius,
      })
    }
  } finally {
    if (temporary) await rm(raw, { force: true })
  }
  const buffer = await readFile(path)
  const size = pngSize(buffer)
  if (temporary) {
    assert.deepEqual(size, stageSize(clip, clip.scale),
      'Staged screenshot size must match the stage layout')
  }
  return { clip, size, witness: JSON.parse(witness) as unknown, sha256: createHash('sha256').update(buffer).digest('hex') }
}

export function pngSize(buffer: Buffer) {
  if (buffer.length < 24 || buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || buffer.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('Chrome did not write a PNG')
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

export function assertPair(light: { witness?: unknown, size: unknown, sha256: string }, dark: typeof light) {
  assert.deepEqual(dark.witness, light.witness, 'Light and dark showed different feature states')
  assert.deepEqual(dark.size, light.size, 'Light and dark crops differ in size')
  assert.notEqual(light.sha256, dark.sha256, 'Light and dark screenshots are identical')
}

/** Recommended Markdown display width in CSS px (0.4x physical pixels, capped at 800). */
export function displayWidth(physicalWidth: number): number {
  return Math.min(800, Math.round(physicalWidth * 0.4))
}
