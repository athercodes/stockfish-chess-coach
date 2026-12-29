// A local model through Ollama's own API (only ever reached on this computer).
import { readLines, request, requestJson, type Call, type Fetch, type Timeouts } from './http'
import {
  AiError,
  finishAnswer,
  scrub,
  thinkFilter,
  type AiClient,
  type ChatRequest,
  type ChatResult,
  type ModelInfo
} from './types'

/** Loading a model on a laptop takes minutes, so the limits are long. */
const DEFAULT_TIMEOUTS: Timeouts = { first: 300_000, idle: 120_000 }

export class OllamaClient implements AiClient {
  constructor(private readonly o: { base: string; fetch?: Fetch; timeouts?: Timeouts }) {}

  private call(signal?: AbortSignal): Call {
    return {
      name: 'Ollama',
      fetch: this.o.fetch ?? fetch,
      signal,
      timeouts: this.o.timeouts ?? DEFAULT_TIMEOUTS
    }
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const j = await requestJson<{ models?: { name: string }[] }>(
      this.call(signal),
      `${this.o.base}/api/tags`,
      {}
    )
    return (j.models ?? [])
      .map((m) => m.name)
      .sort()
      .map((id) => ({ id }))
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const r = await request(this.call(req.signal), `${this.o.base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: req.model,
        messages: req.messages,
        stream: !!req.onDelta,
        think: false,
        options: { temperature: 0.2, num_predict: req.maxTokens, num_ctx: 8192 }
      })
    })
    const think = thinkFilter()
    let text = ''
    let reason = ''
    let complete = false
    const add = (piece: string): void => {
      const out = think.push(piece)
      if (!out) return
      text += out
      req.onDelta?.(out)
    }
    try {
      await readLines(r, (line) => {
        if (!line.trim()) return
        let j: {
          error?: string
          message?: { content?: string }
          done?: boolean
          done_reason?: string
        }
        try {
          j = JSON.parse(line)
        } catch {
          return
        }
        if (j.error) throw new AiError(`Ollama: ${scrub(j.error)}`)
        add(j.message?.content ?? '')
        if (j.done) {
          complete = true
          reason = j.done_reason ?? ''
        }
      })
    } catch (e) {
      throw r.fail(e)
    } finally {
      r.done()
    }
    const rest = think.end()
    if (rest) {
      text += rest
      req.onDelta?.(rest)
    }
    const finish = reason === 'length' || (!complete && !!text) ? 'length' : 'stop'
    return finishAnswer('Ollama', text, finish, req.onDelta)
  }
}
