import { describe, it, expect } from 'vitest'
import {
  AnthropicApiBackend,
  MAX_TOOL_ROUNDS,
  friendlyApiError,
  normalizeHistory,
  type ApiClient,
  type ApiMessage,
  type ApiStream
} from '../../src/main/coach/anthropic-api'
import { ToolError } from '../../src/main/coach/tools'
import { COACH_SYSTEM_PROMPT } from '../../src/main/coach/system-prompt'
import { TOOL_NAMES } from '../../src/shared/coach-tools'
import type { CoachRequest, CoachSink } from '../../src/main/coach/types'

const KEY = 'sk-' + 'ant-api03-SECRETSECRETSECRETSECRET0123456789'

interface Script {
  /** one entry per API call */
  steps: (ApiMessage & { text?: string[]; throws?: Error })[]
}

function fakeClient(script: Script, calls: Record<string, unknown>[]): ApiClient {
  let i = 0
  return {
    messages: {
      stream(params: Record<string, unknown>, opts?: { signal?: AbortSignal }): ApiStream {
        calls.push(JSON.parse(JSON.stringify(params)))
        const step = script.steps[Math.min(i++, script.steps.length - 1)]
        const listeners: ((d: string) => void)[] = []
        const stream: ApiStream = {
          on(_e, cb) {
            listeners.push(cb)
            return stream
          },
          async finalMessage() {
            if (step.throws) throw step.throws
            await new Promise((r) => setTimeout(r, 2))
            if (opts?.signal?.aborted) throw new Error('aborted')
            for (const t of step.text ?? []) listeners.forEach((l) => l(t))
            return { stop_reason: step.stop_reason, content: step.content }
          },
          abort() {
            /* nothing to cancel in the fake */
          }
        }
        return stream
      }
    }
  }
}

interface Out {
  events: string[]
  deltas: string
  done: string | null
  error: string | null
}
function sink(): { s: CoachSink; out: Out; finished: Promise<void> } {
  const out: Out = { events: [], deltas: '', done: null, error: null }
  let resolve!: () => void
  const finished = new Promise<void>((r) => (resolve = r))
  const s: CoachSink = {
    status: (t) => out.events.push(`status:${t}`),
    delta: (t) => (out.deltas += t),
    tool: (n, summary, st) => out.events.push(`tool:${st}:${n}:${summary}`),
    done: (t) => {
      out.done = t
      out.events.push('done')
      resolve()
    },
    error: (t) => {
      out.error = t
      out.events.push('error')
      resolve()
    }
  }
  return { s, out, finished }
}

const req = (over: Partial<CoachRequest> = {}): CoachRequest => ({
  prompt: "<app_context>x</app_context>\n\nStudent's question: why?",
  question: 'why?',
  model: 'claude-sonnet-5-5',
  recent: [],
  ...over
})

function backend(
  script: Script,
  calls: Record<string, unknown>[],
  run = async (): Promise<unknown> => ({ ok: true }),
  key: string | null = KEY
): AnthropicApiBackend {
  return new AnthropicApiBackend({
    getKey: async () => key,
    tools: { run } as never,
    engineName: async () => 'Stockfish 19',
    clientFactory: () => fakeClient(script, calls)
  })
}

describe('normalizeHistory', () => {
  it('alternates roles, drops a leading assistant message and appends the prompt to a final user message', () => {
    const m = normalizeHistory(
      [
        { role: 'assistant', text: 'orphan' },
        { role: 'user', text: 'q1' },
        { role: 'user', text: 'q1b' },
        { role: 'assistant', text: 'a1' },
        { role: 'assistant', text: '' },
        { role: 'user', text: 'q2' }
      ],
      'PROMPT'
    )
    expect(m.map((x) => x.role)).toEqual(['user', 'assistant', 'user'])
    expect(m[0].content).toBe('q1\n\nq1b')
    expect(m[2].content).toBe('q2\n\nPROMPT') // never two user messages in a row
  })
  it('works with no history', () => {
    expect(normalizeHistory([], 'P')).toEqual([{ role: 'user', content: 'P' }])
  })
})

describe('AnthropicApiBackend', () => {
  it('sends model, system prompt, all 7 tools and the history; streams text and finishes', async () => {
    const calls: Record<string, unknown>[] = []
    const { s, out, finished } = sink()
    const b = backend(
      {
        steps: [
          {
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: 'Hello there' }],
            text: ['Hello ', 'there']
          }
        ]
      },
      calls
    )
    b.send(
      req({
        recent: [
          { role: 'user', text: 'earlier' },
          { role: 'assistant', text: 'reply' }
        ]
      }),
      s
    )
    await finished
    expect(out.done).toBe('Hello there')
    expect(out.deltas).toBe('Hello there')
    const p = calls[0] as {
      model: string
      system: string
      tools: { name: string }[]
      messages: { role: string; content: string }[]
      max_tokens: number
    }
    expect(p.model).toBe('claude-sonnet-5-5')
    expect(p.system).toBe(COACH_SYSTEM_PROMPT)
    expect(p.tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort())
    expect(p.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(p.max_tokens).toBeGreaterThan(0)
    expect(JSON.stringify(calls)).not.toContain(KEY) // the key is never part of the request body
  })

  it('runs the tool loop: tool_use -> tool_result -> final answer, in the right message order', async () => {
    const calls: Record<string, unknown>[] = []
    const ran: [string, unknown][] = []
    const { s, out, finished } = sink()
    const b = backend(
      {
        steps: [
          {
            stop_reason: 'tool_use',
            text: ['Let me check. '],
            content: [
              { type: 'text', text: 'Let me check. ' },
              {
                type: 'tool_use',
                id: 'tu_1',
                name: 'analyze_position',
                input: { fen: 'f', depth: 12 }
              }
            ]
          },
          {
            stop_reason: 'end_turn',
            text: ['The engine says Qxf7#.'],
            content: [{ type: 'text', text: 'The engine says Qxf7#.' }]
          }
        ]
      },
      calls,
      async () => {
        ran.push(['analyze_position', { fen: 'f', depth: 12 }])
        return { bestMove: { san: 'Qxf7#' } }
      }
    )
    b.send(req(), s)
    await finished
    expect(ran).toHaveLength(1)
    expect(out.events).toContain(
      'tool:start:analyze_position:analysing a position with Stockfish 19 (depth 12)…'
    )
    expect(out.events).toContain('tool:end:analyze_position:')
    expect(out.done).toBe('Let me check. \n\nThe engine says Qxf7#.')
    const second = calls[1] as { messages: { role: string; content: unknown }[] }
    expect(second.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    const toolResult = (
      second.messages[2].content as {
        type: string
        tool_use_id: string
        content: string
        is_error: boolean
      }[]
    )[0]
    expect(toolResult).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_1', is_error: false })
    expect(JSON.parse(toolResult.content)).toEqual({ bestMove: { san: 'Qxf7#' } })
  })

  it('a failing tool is reported to the model as an error result, and the answer continues', async () => {
    const calls: Record<string, unknown>[] = []
    const { s, out, finished } = sink()
    const b = backend(
      {
        steps: [
          {
            stop_reason: 'tool_use',
            content: [
              { type: 'tool_use', id: 'tu_9', name: 'analyze_position', input: { fen: 'bad' } }
            ]
          },
          {
            stop_reason: 'end_turn',
            text: ['Sorry, that position was invalid.'],
            content: [{ type: 'text', text: 'Sorry, that position was invalid.' }]
          }
        ]
      },
      calls,
      async () => {
        throw new ToolError('That FEN is not a valid chess position.')
      }
    )
    b.send(req(), s)
    await finished
    const res = (
      (calls[1] as { messages: { content: unknown }[] }).messages[2].content as {
        is_error: boolean
        content: string
      }[]
    )[0]
    expect(res.is_error).toBe(true)
    expect(res.content).toBe('That FEN is not a valid chess position.')
    expect(out.done).toContain('invalid')
  })

  it('stops after the maximum number of tool rounds with a clear message', async () => {
    const calls: Record<string, unknown>[] = []
    const { s, out, finished } = sink()
    const b = backend(
      {
        steps: [
          {
            stop_reason: 'tool_use',
            content: [{ type: 'tool_use', id: 'x', name: 'list_engines', input: {} }]
          }
        ]
      },
      calls
    )
    b.send(req(), s)
    await finished
    expect(calls).toHaveLength(MAX_TOOL_ROUNDS)
    expect(out.error).toMatch(/rounds of tools without finishing/)
  })

  it('no key stored: tells the user where to enter it, without calling the API', async () => {
    const calls: Record<string, unknown>[] = []
    const { s, out, finished } = sink()
    backend({ steps: [] }, calls, undefined, null).send(req(), s)
    await finished
    expect(out.error).toMatch(/Enter your Anthropic API key in Settings/)
    expect(calls).toHaveLength(0)
  })

  it('rejects a model name that is not a plain name', async () => {
    const { s, out, finished } = sink()
    backend({ steps: [] }, []).send(req({ model: '--x; calc' }), s)
    await finished
    expect(out.error).toMatch(/model name is not valid/)
  })

  it('maps API failures to friendly messages that never contain the key', async () => {
    const mk = (status: number | undefined, msg: string): Error =>
      Object.assign(new Error(msg), { status })
    expect(friendlyApiError(mk(401, `invalid x-api-key ${KEY}`), KEY)).toMatch(/key was rejected/)
    expect(friendlyApiError(mk(404, 'model: nope'), KEY)).toMatch(/model was not found/)
    expect(friendlyApiError(mk(429, 'slow down'), KEY)).toMatch(/rate-limiting/)
    expect(friendlyApiError(mk(400, 'Your credit balance is too low'), KEY)).toMatch(/no credit/)
    expect(friendlyApiError(mk(529, 'overloaded'), KEY)).toMatch(/had a problem/)
    expect(friendlyApiError(new Error('fetch failed'), KEY)).toMatch(/Could not reach/)
    const leak = friendlyApiError(new Error(`weird failure with ${KEY} inside`), KEY)
    expect(leak).not.toContain(KEY)
    expect(leak).toContain('[key]')

    const { s, out, finished } = sink()
    backend(
      { steps: [{ stop_reason: null, content: [], throws: mk(401, `bad ${KEY}`) }] },
      []
    ).send(req(), s)
    await finished
    expect(out.error).not.toContain(KEY)
  })

  it('cancel stops the run and reports Cancelled', async () => {
    const calls: Record<string, unknown>[] = []
    const { s, out, finished } = sink()
    const b = backend(
      {
        steps: [
          { stop_reason: 'end_turn', text: ['late'], content: [{ type: 'text', text: 'late' }] }
        ]
      },
      calls
    )
    const run = b.send(req(), s)
    run.cancel()
    await finished
    expect(out.error).toBe('Cancelled.')
    expect(out.done).toBeNull()
    await run.finished
    expect(out.events.filter((e) => e === 'error')).toHaveLength(1)
  })
})
