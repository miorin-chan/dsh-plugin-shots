/** Local in-process OpenAI-compatible mock LLM server for disposable DSH profiles. */

import { createServer } from 'node:http'

export interface ModelMessage {
  role: string
  content: unknown
}

export interface ToolDirective {
  name: string
  arguments: string
}

export interface ScriptedTurn {
  /** Substring matched against the latest user message; omit to match any user message without `!tool` directives. */
  readonly match?: string
  /** Tool calls executed in order before the final assistant reply of this turn. */
  readonly toolCalls?: readonly ToolDirective[]
  /** Final assistant reply for this turn (falls back to `MockLlmOptions.reply`). */
  readonly reply?: string
}

export interface MockLlmOptions {
  reply?: string
  title?: string
  replyDelayMs?: number
  turns?: readonly ScriptedTurn[]
}

export interface MockLlmServer {
  readonly port: number
  readonly url: string
  close(): Promise<void>
}

type FinishReason = 'stop' | 'tool_calls'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part: unknown) => isRecord(part) && typeof part.text === 'string' ? part.text : '').join('')
}

const TOOL_DIRECTIVE_RE = /!tool\s+([A-Za-z0-9_]+)\s+(\{[^\n]*\})\s*$/gm

function lastUserMessage(messages: readonly ModelMessage[]): { readonly index: number; readonly text: string } | undefined {
  // DSH sends its trailing system reminders as separate user-role messages.
  const index = messages.findLastIndex(message => {
    if (message.role !== 'user') return false
    const text = textOf(message.content).trim()
    return !(text.startsWith('<system-reminder>') && text.endsWith('</system-reminder>'))
  })
  if (index === -1) return undefined
  return { index, text: textOf(messages[index].content) }
}

/** Validate scripted tool directives before binding the mock server. */
export function validateScriptedTurns(turns: readonly ScriptedTurn[] | undefined): void {
  if (turns === undefined) return
  for (const [turnIndex, turn] of turns.entries()) {
    for (const [callIndex, directive] of (turn.toolCalls ?? []).entries()) {
      if (directive.name.trim() === '' || !/^[A-Za-z0-9_]+$/u.test(directive.name)) {
        throw new Error(`Invalid scripted tool directive name at turn ${turnIndex} call ${callIndex}: ${JSON.stringify(directive.name)}`)
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(directive.arguments)
      } catch (error) {
        throw new Error(
          `Invalid scripted tool directive JSON at turn ${turnIndex} call ${callIndex} (${directive.name}): ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      if (!isRecord(parsed)) {
        throw new Error(`Invalid scripted tool directive arguments at turn ${turnIndex} call ${callIndex} (${directive.name}): expected a JSON object`)
      }
    }
  }
}

/** The next pending `!tool` directive of the latest user message. */
export function requestedCall(messages: readonly ModelMessage[]): ToolDirective | undefined {
  const user = lastUserMessage(messages)
  if (user === undefined) return undefined
  const directives: ToolDirective[] = []
  for (const match of user.text.matchAll(TOOL_DIRECTIVE_RE)) {
    try {
      JSON.parse(match[2])
      directives.push({ name: match[1], arguments: match[2] })
    } catch {}
  }
  const completed = messages.slice(user.index + 1).filter(message => message.role === 'tool').length
  return directives[completed]
}

/** Resolve the next tool call and final reply for the latest user message. */
export function resolveMockTurn(
  messages: readonly ModelMessage[],
  turns: readonly ScriptedTurn[] = [],
  fallbackReply = '',
): { readonly call?: ToolDirective; readonly reply: string } {
  const user = lastUserMessage(messages)
  if (user === undefined) return { reply: fallbackReply }
  if (/!tool\s+[A-Za-z0-9_]+\s+\{[^\n]*\}\s*$/mu.test(user.text)) {
    return { call: requestedCall(messages), reply: fallbackReply }
  }
  const turn = turns.find(candidate => candidate.match === undefined || user.text.includes(candidate.match))
  if (turn === undefined) return { reply: fallbackReply }
  const completed = messages.slice(user.index + 1).filter(message => message.role === 'tool').length
  return { call: turn.toolCalls?.[completed], reply: turn.reply ?? fallbackReply }
}

/** Start a loopback OpenAI-compatible mock server on an OS-assigned port. */
export async function startMockLlm(options: MockLlmOptions = {}): Promise<MockLlmServer> {
  const reply = options.reply ?? 'Fixture reply from the mock model.'
  const title = options.title ?? 'Mock generated title'
  const replyDelayMs = options.replyDelayMs ?? 0
  if (!Number.isSafeInteger(replyDelayMs) || replyDelayMs < 0 || replyDelayMs > 60_000) {
    throw new Error('replyDelayMs must be an integer from 0 to 60000')
  }
  validateScriptedTurns(options.turns)

  const server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      if (request.method === 'GET' && request.url === '/v1/models') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ object: 'list', data: [{ id: 'mock/fixture', object: 'model', owned_by: 'fixture' }] }))
        return
      }
      if (request.method !== 'POST' || !request.url?.startsWith('/v1/chat/completions')) {
        response.writeHead(404, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: `not found: ${request.method} ${request.url}` } }))
        return
      }
      const raw: unknown = JSON.parse(body || '{}')
      const input = isRecord(raw) ? raw : {}
      const messages = (Array.isArray(input.messages) ? input.messages : []).flatMap(message =>
        isRecord(message) && typeof message.role === 'string' ? [{ role: message.role, content: message.content }] : [])
      const tools = (Array.isArray(input.tools) ? input.tools : []).flatMap(tool => {
        const name = isRecord(tool) && isRecord(tool.function) ? tool.function.name : undefined
        return typeof name === 'string' && name !== '' ? [name] : []
      })
      const stream = input.stream === true
      const includeUsage = isRecord(input.stream_options) && input.stream_options.include_usage === true
      const wantsTitle = tools.length === 0 && messages.some(message =>
        ['system', 'developer'].includes(message.role) && /title/i.test(textOf(message.content)))
      const resolved = resolveMockTurn(messages, options.turns, reply)
      const text = wantsTitle ? title : resolved.reply
      const offered = new Set(tools)
      const call = resolved.call !== undefined && offered.has(resolved.call.name) ? resolved.call : undefined
      const model = typeof input.model === 'string' ? input.model : 'mock/fixture'
      const id = `chatcmpl-fixture-${Date.now().toString(36)}`
      const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      const chunk = (delta: Record<string, unknown>, finish: FinishReason | null = null) =>
        `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`

      if (!stream) {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({
          id, object: 'chat.completion', created: 1, model,
          choices: [{
            index: 0,
            message: call === undefined
              ? { role: 'assistant', content: text }
              : { role: 'assistant', content: null, tool_calls: [{ id: `${id}-0`, type: 'function', function: { name: call.name, arguments: call.arguments } }] },
            finish_reason: call === undefined ? 'stop' : 'tool_calls',
          }],
          usage,
        }))
        return
      }
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const finish = (reason: FinishReason) => {
        response.write(chunk({}, reason))
        if (includeUsage) {
          response.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model, choices: [], usage })}\n\n`)
        }
        response.end('data: [DONE]\n\n')
      }
      if (call === undefined) {
        response.write(chunk({ role: 'assistant', content: '' }))
        response.write(chunk({ content: text }))
        if (!wantsTitle && replyDelayMs > 0) {
          const timer = setTimeout(() => finish('stop'), replyDelayMs)
          response.once('close', () => clearTimeout(timer))
        } else {
          finish('stop')
        }
      } else {
        response.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `${id}-0`, type: 'function', function: { name: call.name, arguments: '' } }] }))
        response.write(chunk({ tool_calls: [{ index: 0, function: { arguments: call.arguments } }] }))
        finish('tool_calls')
      }
    })
  })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') {
    server.close()
    throw new Error('could not bind mock LLM server')
  }
  return {
    port: address.port,
    url: `http://127.0.0.1:${address.port}/v1`,
    close: () => new Promise<void>(resolve => {
      server.closeAllConnections?.()
      server.close(() => resolve())
    }),
  }
}
