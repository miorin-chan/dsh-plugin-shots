/** Minimal Chrome DevTools Protocol session over built-in WebSocket. */

import { spawn } from 'node:child_process'
import { accessSync, constants, mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CANDIDATES = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter((candidate): candidate is string => candidate !== undefined && candidate !== '')

export interface CdpResponse {
  id: number
  result?: unknown
  error?: unknown
}

export interface CdpEvent {
  method: string
  params?: unknown
}

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** The first executable Chrome among `CANDIDATES`. */
export function resolveChrome(explicit?: string): string {
  const paths = explicit === undefined ? CANDIDATES : [explicit]
  for (const path of paths) {
    try {
      accessSync(path, constants.X_OK)
      return path
    } catch {}
  }
  throw new Error(`no Chrome executable found; set CHROME_BIN (tried ${paths.join(', ')})`)
}

/** A port the OS currently assigns to nobody. */
export async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await new Promise<void>(resolve => server.close(() => resolve()))
  if (address === null || typeof address === 'string') throw new Error('could not determine a free port')
  return address.port
}

/** Start headless Chrome with a throwaway profile. */
export async function launchChrome({ chrome, port, timeout }: { chrome: string, port: number, timeout: number }) {
  const profile = mkdtempSync(join(tmpdir(), 'dsh-plugin-shots-chrome-'))
  const child = spawn(chrome, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-sandbox',
    '--disable-gpu',
    '--no-first-run',
    '--use-mock-keychain',
    '--disable-background-networking',
    '--force-color-profile=srgb',
    '--window-size=1440,900',
    'about:blank',
  ], { stdio: 'ignore' })

  let failure: Error | undefined
  const finished = new Promise<void>(resolve => {
    child.once('close', () => resolve())
    child.once('error', error => { failure = error })
  })
  const running = () => child.exitCode === null && child.signalCode === null && failure === undefined
  let cleanup: Promise<void> | undefined
  const close = () => cleanup ??= (async () => {
    if (running()) child.kill('SIGTERM')
    await Promise.race([finished, sleep(300)])
    if (running()) child.kill('SIGKILL')
    await finished
    await rm(profile, { recursive: true, force: true, maxRetries: 4 })
  })()
  const endpoint = `http://127.0.0.1:${port}`
  const deadline = Date.now() + timeout
  try {
    while (running() && Date.now() < deadline) {
      const response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(750) }).catch(() => null)
      if (response?.ok) return { close, endpoint }
      await sleep(200)
    }
    throw failure ?? new Error(`Chrome did not expose the debugging endpoint within ${timeout} ms`)
  } catch (error) {
    await close()
    throw error
  }
}

/** Open `url` in a new tab and return its debugger WebSocket URL. */
export async function openTarget(endpoint: string, url: string): Promise<string> {
  const response = await fetch(`${endpoint}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
  if (!response.ok) throw new Error(`Chrome refused the new tab (${response.status})`)
  const target: unknown = await response.json()
  if (!isRecord(target) || typeof target.webSocketDebuggerUrl !== 'string') {
    throw new Error('Chrome did not return a debugger WebSocket URL')
  }
  return target.webSocketDebuggerUrl
}

/** One CDP session: request/response plus the events Chrome pushes. */
export class Session {
  socket: WebSocket
  nextId = 0
  pending = new Map<number, (answer: CdpResponse | Error) => void>()
  events: CdpEvent[] = []

  constructor(socket: WebSocket) {
    this.socket = socket
    socket.addEventListener('message', event => {
      const data: unknown = event.data
      if (typeof data !== 'string') return
      const message: unknown = JSON.parse(data)
      if (isCdpResponse(message)) {
        this.pending.get(message.id)?.(message)
        this.pending.delete(message.id)
      } else if (isCdpEvent(message)) {
        this.events.push(message)
      }
    })
    socket.addEventListener('close', () => {
      for (const settle of this.pending.values()) settle(connectionClosed())
      this.pending.clear()
    })
  }

  static async open(wsUrl: string): Promise<Session> {
    const socket = new WebSocket(wsUrl)
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true })
      socket.addEventListener('error', () => reject(new Error('CDP WebSocket failed to open')), { once: true })
    })
    return new Session(socket)
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<CdpResponse> {
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(connectionClosed())
    const id = ++this.nextId
    this.socket.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => {
      this.pending.set(id, answer => { answer instanceof Error ? reject(answer) : resolve(answer) })
    })
  }

  async evaluate(expression: string): Promise<unknown> {
    const { result } = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (!isRecord(result)) return undefined
    const exception = result.exceptionDetails
    if (exception !== undefined) {
      const detail = isRecord(exception) && isRecord(exception.exception) && typeof exception.exception.description === 'string'
        ? exception.exception.description
        : isRecord(exception) ? exception.text : undefined
      throw new Error(`page evaluation threw: ${detail}`)
    }
    return isRecord(result.result) ? result.result.value : undefined
  }

  consoleMessages(): string[] {
    return this.events.flatMap(({ method, params }) => {
      if (method !== 'Runtime.consoleAPICalled' || !isRecord(params)) return []
      const { type, args } = params
      if (type !== 'error' && type !== 'warning') return []
      return `${type}: ${Array.isArray(args) ? args.map(argText).join(' ') : ''}`
    })
  }

  exceptions(): string[] {
    return this.events
      .filter(event => event.method === 'Runtime.exceptionThrown')
      .map(({ params }) => {
        const details = isRecord(params) ? params.exceptionDetails : undefined
        if (!isRecord(details)) return 'unknown exception'
        const description = isRecord(details.exception) ? details.exception.description : undefined
        if (typeof description === 'string') return description
        return typeof details.text === 'string' ? details.text : 'unknown exception'
      })
  }

  logErrors(): string[] {
    return this.events.flatMap(({ method, params }) => {
      if (method !== 'Log.entryAdded' || !isRecord(params) || !isRecord(params.entry) || params.entry.level !== 'error') return []
      return `${params.entry.source}: ${params.entry.text}`
    })
  }

  close(): void {
    this.socket.close()
  }
}

const connectionClosed = () => new Error('the connection to Chrome closed: the tab is gone, or an answer was over 4 MiB')

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isCdpResponse(value: unknown): value is CdpResponse {
  return isRecord(value) && typeof value.id === 'number'
}

function isCdpEvent(value: unknown): value is CdpEvent {
  return isRecord(value) && value.id === undefined && typeof value.method === 'string'
}

function argText(arg: unknown): string | undefined {
  if (!isRecord(arg)) return undefined
  if (arg.value !== undefined) return String(arg.value)
  if (typeof arg.description === 'string') return arg.description
  return typeof arg.type === 'string' ? arg.type : undefined
}
