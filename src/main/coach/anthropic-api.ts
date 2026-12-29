// Backend B: the Anthropic Messages API with tool use. The same chess tools, called from the main process.
// The API key is read from safeStorage here and nowhere else; it is never logged and never reaches the renderer.
import { anthropicError, anthropicSdk } from '../ai/anthropic'
import { CUT_OFF_NOTE, REMOTE_MAX_TOKENS } from '../ai/types'
import { anthropicToolDefs, toolSummary } from '../../shared/coach-tools'
import { COACH_SYSTEM_PROMPT } from './system-prompt'
import { ToolError, type ChessTools } from './tools'
import type { CoachBackend, CoachRequest, CoachRun, CoachSink, RecentMessage } from './types'

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._[\]:-]{0,79}$/
export const MAX_TOOL_ROUNDS = 8

/** The small part of the SDK this backend uses, so tests can supply a fake. */
export interface ApiStream {
  on(event: 'text', cb: (delta: string) => void): ApiStream
  finalMessage(): Promise<ApiMessage>
  abort(): void
}
export interface ApiMessage {
  stop_reason: string | null
  content: ApiBlock[]
}
export type ApiBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: string; [k: string]: unknown }
export interface ApiClient {
  messages: {
    stream(params: Record<string, unknown>, opts?: { signal?: AbortSignal }): ApiStream
  }
}

export interface AnthropicApiDeps {
  getKey: () => Promise<string | null>
  /** why nothing may be sent yet (consent, model), or null */
  blocked?: () => Promise<string | null>
  /** the API address the stored key belongs to */
  baseUrl?: () => string
  tools: Pick<ChessTools, 'run'>
  engineName?: () => Promise<string | undefined>
  /** tests inject a fake client */
  clientFactory?: (apiKey: string) => ApiClient
}

type ApiMsg = { role: 'user' | 'assistant'; content: string | unknown[] }

/** The API needs alternating roles starting with 'user': merge repeats and drop a leading assistant message. */
export function normalizeHistory(recent: RecentMessage[], prompt: string): ApiMsg[] {
  const out: ApiMsg[] = []
  for (const m of recent) {
    const text = m.text.trim()
    if (!text) continue
    const last = out[out.length - 1]
    if (last && last.role === m.role) last.content = `${last.content as string}\n\n${text}`
    else out.push({ role: m.role, content: text })
  }
  while (out.length > 0 && out[0].role === 'assistant') out.shift()
  const last = out[out.length - 1]
  if (last && last.role === 'user') last.content = `${last.content as string}\n\n${prompt}`
  else out.push({ role: 'user', content: prompt })
  return out
}

export function friendlyApiError(e: unknown, key: string): string {
  return anthropicError(e, key).message
}

export class AnthropicApiBackend implements CoachBackend {
  readonly name = 'Anthropic API'
  constructor(private readonly d: AnthropicApiDeps) {}

  send(req: CoachRequest, sink: CoachSink): CoachRun {
    const ctl = new AbortController()
    let cancelled = false
    const finished = this.run(req, sink, ctl, () => cancelled).catch((e) => {
      // anything unexpected: a generic message (raw errors could contain request details)
      void e
      if (!cancelled) sink.error('The coach hit an unexpected problem. Please try again.')
    })
    return {
      cancel: () => {
        if (cancelled) return
        cancelled = true
        ctl.abort()
        sink.error('Cancelled.')
      },
      finished
    }
  }

  private async run(
    req: CoachRequest,
    sink: CoachSink,
    ctl: AbortController,
    isCancelled: () => boolean
  ): Promise<void> {
    sink.status('thinking…')
    const why = await this.d.blocked?.()
    if (why) {
      sink.error(why)
      return
    }
    if (!MODEL_RE.test(req.model)) {
      sink.error('The model name is not valid. Use a name such as claude-sonnet-5-5.')
      return
    }
    const key = await this.d.getKey()
    if (!key) {
      sink.error(
        'No API key is stored. Enter your Anthropic API key in Settings to use this backend.'
      )
      return
    }
    const client: ApiClient = this.d.clientFactory
      ? this.d.clientFactory(key)
      : (anthropicSdk(
          key,
          this.d.baseUrl?.() ?? 'https://api.anthropic.com'
        ) as unknown as ApiClient)
    const messages = normalizeHistory(req.recent, req.prompt)
    const toolDefs = anthropicToolDefs()
    let text = ''

    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        if (isCancelled()) return
        const stream = client.messages.stream(
          {
            model: req.model,
            max_tokens: REMOTE_MAX_TOKENS,
            system: COACH_SYSTEM_PROMPT,
            tools: toolDefs,
            messages
          },
          { signal: ctl.signal }
        )
        let roundText = ''
        stream.on('text', (delta) => {
          if (isCancelled()) return
          // a blank line separates what was said before and after tool calls
          const piece =
            roundText === '' && text !== '' && !/\n$/.test(text) ? `\n\n${delta}` : delta
          roundText += delta
          text += piece
          sink.delta(piece)
        })
        const msg = await stream.finalMessage()
        if (isCancelled()) return
        // if no text events arrived (or a client does not emit them), take the text from the final message
        if (roundText === '') {
          const full = msg.content
            .filter(
              (b): b is { type: 'text'; text: string } =>
                b.type === 'text' && typeof b['text'] === 'string'
            )
            .map((b) => b.text)
            .join('')
          if (full) {
            const piece = text !== '' && !/\n$/.test(text) ? `\n\n${full}` : full
            roundText = full
            text += piece
            sink.delta(piece)
          }
        }
        const uses = msg.content.filter(
          (b): b is { type: 'tool_use'; id: string; name: string; input: unknown } =>
            b.type === 'tool_use'
        )
        if (msg.stop_reason !== 'tool_use' || uses.length === 0) {
          if (!text.trim()) {
            sink.error('Anthropic returned an empty answer. Try again, or pick another model.')
            return
          }
          if (msg.stop_reason === 'max_tokens') {
            text += CUT_OFF_NOTE
            sink.delta(CUT_OFF_NOTE)
          }
          sink.done(text)
          return
        }
        messages.push({ role: 'assistant', content: msg.content })
        const results: unknown[] = []
        for (const u of uses) {
          if (isCancelled()) return
          sink.tool(u.name, toolSummary(u.name, u.input, await this.d.engineName?.()), 'start')
          let content: string
          let isError = false
          try {
            content = JSON.stringify(await this.d.tools.run(u.name, u.input))
          } catch (e) {
            isError = true
            content = e instanceof ToolError ? e.message : 'The tool failed.'
          }
          sink.tool(u.name, '', 'end')
          results.push({ type: 'tool_result', tool_use_id: u.id, content, is_error: isError })
        }
        messages.push({ role: 'user', content: results })
      }
      sink.error(
        `The coach used ${MAX_TOOL_ROUNDS} rounds of tools without finishing. Try a more specific question.`
      )
    } catch (e) {
      if (isCancelled()) return
      sink.error(friendlyApiError(e, key))
    }
  }
}
