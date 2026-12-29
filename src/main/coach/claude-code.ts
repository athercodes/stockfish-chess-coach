// Backend A: the user's own `claude` CLI in headless mode (uses their Claude plan login).
// One process per message. The chess tools reach it through the bundled MCP server. Isolation from the
// user's personal Claude Code setup is enforced by flags AND verified at run time from the init event.
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'child_process'
import { randomUUID } from 'crypto'
import { promises as fs, rmSync, existsSync } from 'fs'
import { isAbsolute, join } from 'path'
import { LineSplitter } from '../../shared/chess/uci-parse'
import { MCP_SERVER_NAME, TOOL_NAMES, mcpToolId, toolSummary } from '../../shared/coach-tools'
import type { BridgeInfo } from './bridge'
import type { ClaudeLaunch } from './claude-path'
import { COACH_SYSTEM_PROMPT } from './system-prompt'
import type { CoachBackend, CoachRequest, CoachRun, CoachSink, InitSummary } from './types'
import { AiError } from '../ai/types'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** A model name or alias: must not be able to look like a flag. */
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._[\]:-]{0,79}$/

export function validateModel(m: string): string {
  if (!MODEL_RE.test(m))
    throw new Error('The model name is not valid. Use a name such as claude-sonnet-5-5 or sonnet.')
  return m
}
export function validateSessionId(id: string): string {
  if (!UUID_RE.test(id)) throw new Error('Invalid session id.')
  return id
}

/** Environment for the child: no API-account credentials, nothing from an outer Claude Code session. */
export function buildChildEnv(parent: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(parent)) {
    if (v === undefined) continue
    if (/^ANTHROPIC_/i.test(k)) continue // would bill an API account instead of the plan
    if (/^CLAUDECODE$/i.test(k)) continue
    if (/^CLAUDE_CODE_/i.test(k) && k.toUpperCase() !== 'CLAUDE_CODE_OAUTH_TOKEN') continue
    if (/^ELECTRON_RUN_AS_NODE$/i.test(k)) continue
    out[k] = v
  }
  out['CLAUDE_CODE_DISABLE_CLAUDE_MDS'] = '1'
  return out
}

export function buildClaudeArgs(o: {
  model: string
  sessionId: string
  resume: boolean
  mcpConfigPath: string
  systemPrompt: string
}): string[] {
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--model',
    validateModel(o.model),
    ...(o.resume
      ? ['--resume', validateSessionId(o.sessionId)]
      : ['--session-id', validateSessionId(o.sessionId)]),
    '--mcp-config',
    o.mcpConfigPath,
    '--strict-mcp-config',
    '--tools',
    '',
    '--allowedTools',
    TOOL_NAMES.map(mcpToolId).join(','),
    '--permission-mode',
    'dontAsk',
    '--setting-sources',
    'project',
    '--disable-slash-commands',
    '--system-prompt',
    o.systemPrompt
  ]
}

/** Returns a problem description if the init event shows anything but our chess tools. */
export function checkInit(init: InitSummary): string | null {
  const prefix = `mcp__${MCP_SERVER_NAME}__`
  // every tool must be one of OUR tools (not merely carry our prefix)
  const ours = new Set(TOOL_NAMES.map(mcpToolId))
  const extra = init.tools.filter((t) => !t.startsWith(prefix) || !ours.has(t))
  if (extra.length > 0) return `unexpected tools were available: ${extra.slice(0, 5).join(', ')}`
  const servers = init.mcpServers.filter((s) => s.name !== MCP_SERVER_NAME)
  if (servers.length > 0)
    return `unexpected MCP servers were loaded: ${servers.map((s) => s.name).join(', ')}`
  const chess = init.mcpServers.find((s) => s.name === MCP_SERVER_NAME)
  if (chess && chess.status !== 'connected' && chess.status !== 'pending') {
    return `the chess tools could not start (${chess.status})`
  }
  return null
}

const strings = (v: unknown): string[] =>
  Array.isArray(v)
    ? v
        .map((x) => (typeof x === 'string' ? x : ((x as { name?: string })?.name ?? '')))
        .filter(Boolean)
    : []

export function summarizeInit(e: Record<string, unknown>): InitSummary {
  const servers = Array.isArray(e['mcp_servers'])
    ? (e['mcp_servers'] as { name?: string; status?: string }[])
    : []
  return {
    tools: strings(e['tools']),
    mcpServers: servers.map((s) => ({
      name: String(s.name ?? ''),
      status: String(s.status ?? '')
    })),
    plugins: strings(e['plugins']),
    agents: strings(e['agents']),
    skills: strings(e['skills']),
    slashCommands: strings(e['slash_commands']),
    model: typeof e['model'] === 'string' ? e['model'] : undefined,
    at: new Date().toISOString()
  }
}

export function friendlyFailure(text: string): string {
  const t = text.toLowerCase()
  if (
    /not logged in|please run \/login|invalid api key|authentication|oauth token has expired|credentials/.test(
      t
    )
  ) {
    return 'Claude Code is not signed in. Sign in once (open the Claude app, or run `claude` in a terminal and complete the sign-in), then ask again.'
  }
  if (/rate limit|usage limit|limit reached|overloaded/.test(t)) {
    return `Claude is rate-limiting this account right now (${text.slice(0, 160)}). Wait a little and try again.`
  }
  return text.slice(0, 600)
}

export interface ClaudeCodeDeps {
  userData: string
  resolve: () => Promise<ClaudeLaunch | null>
  bridge: () => BridgeInfo | null
  /** the program and script that run the MCP server (the app's own Electron binary + the bundle) */
  mcpCommand: () => { command: string; script: string }
  engineName: () => Promise<string | undefined>
  onInit?: (i: InitSummary) => void
  /** every raw chunk of the child's stdout (used by the live test to keep a replayable stream) */
  onRaw?: (chunk: string) => void
  parentEnv?: () => Record<string, string | undefined>
  timeoutMs?: number
}

/** Kill a process and its children (Windows does not do this on its own). */
export function killTree(child: ChildProcessWithoutNullStreams): void {
  const pid = child.pid
  if (!pid) return
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => undefined)
  } else {
    try {
      child.kill('SIGKILL')
    } catch {
      /* already gone */
    }
  }
}

export class ClaudeCodeBackend implements CoachBackend {
  readonly name = 'Claude Code'
  constructor(private readonly d: ClaudeCodeDeps) {}

  send(req: CoachRequest, sink: CoachSink): CoachRun {
    // Cancel must work at any moment, including before the process has been started.
    const ctl = { cancelled: false, kill: (): void => undefined }
    const finished = this.run(req, sink, ctl).catch((e) =>
      sink.error(e instanceof Error ? e.message : String(e))
    )
    return {
      cancel: () => {
        ctl.cancelled = true
        ctl.kill()
      },
      finished
    }
  }
  private async prepare(
    sessionId: string,
    resume: boolean,
    model: string
  ): Promise<{ args: string[]; cwd: string; cleanup: () => void }> {
    const bridge = this.d.bridge()
    if (!bridge) throw new Error('The coach bridge is not running.')
    const dir = join(this.d.userData, 'coach')
    const cwd = join(this.d.userData, 'coach-cwd')
    await fs.mkdir(dir, { recursive: true })
    await fs.mkdir(cwd, { recursive: true })
    const mcp = this.d.mcpCommand()
    const mcpConfigPath = join(dir, `mcp-${randomUUID()}.json`)
    // validates the model and session id; throws before the token file exists
    const args = buildClaudeArgs({
      model,
      sessionId,
      resume,
      mcpConfigPath,
      systemPrompt: COACH_SYSTEM_PROMPT
    })
    const cfg = {
      mcpServers: {
        [MCP_SERVER_NAME]: {
          command: mcp.command,
          args: [mcp.script],
          env: {
            ELECTRON_RUN_AS_NODE: '1',
            CHESS_BRIDGE_URL: bridge.url,
            CHESS_BRIDGE_TOKEN: bridge.token,
            ...(process.env['SystemRoot'] ? { SystemRoot: process.env['SystemRoot'] } : {})
          }
        }
      }
    }
    // the token is in this file: owner-only, and removed as soon as the turn ends
    await fs.writeFile(mcpConfigPath, JSON.stringify(cfg), { encoding: 'utf8', mode: 0o600 })
    return {
      args,
      cwd,
      cleanup: () => rmSync(mcpConfigPath, { force: true })
      // sync: the token file is gone before the turn is reported as finished
    }
  }

  private async run(
    req: CoachRequest,
    sink: CoachSink,
    ctl: { cancelled: boolean; kill: () => void }
  ): Promise<void> {
    sink.status('thinking…')
    let launch = await this.d.resolve()
    // the install may have moved (the Claude desktop app updates into a new folder): look again once
    if (launch && isAbsolute(launch.command) && !existsSync(launch.command)) {
      launch = await this.d.resolve()
      if (launch && isAbsolute(launch.command) && !existsSync(launch.command)) launch = null
    }
    if (!launch) {
      sink.error(
        'Claude Code was not found on this computer. Install it from claude.ai/download (the desktop app includes it), sign in once, or set the path to `claude` in Settings.'
      )
      return
    }
    const resume = !!req.claudeSessionId
    const sessionId = req.claudeSessionId ? validateSessionId(req.claudeSessionId) : randomUUID()
    const prep = await this.prepare(sessionId, resume, req.model)
    try {
      if (ctl.cancelled) {
        sink.error('Cancelled.')
        return
      }
      const env = {
        ...buildChildEnv(this.d.parentEnv ? this.d.parentEnv() : process.env),
        ...launch.env
      }
      const child = spawn(launch.command, [...launch.prefixArgs, ...prep.args], {
        cwd: prep.cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false
      })
      await this.watch(child, req, sink, sessionId, ctl, prep.cleanup)
    } finally {
      prep.cleanup()
    }
  }
  private watch(
    child: ChildProcessWithoutNullStreams,
    req: CoachRequest,
    sink: CoachSink,
    sessionId: string,
    ctl: { cancelled: boolean; kill: () => void },
    cleanup: () => void
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      const split = new LineSplitter()
      let stderr = ''
      let text = ''
      let streamed = false
      let needSeparator = false
      let finished = false
      let cancelled = false
      let refused = false
      let sawInit = false
      let sessionOut = sessionId
      const toolNames = new Map<string, string>()
      const seenTools = new Set<string>()

      const end = (fn: () => void): void => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        cleanup() // remove the token file before reporting the end of the turn
        fn()
        resolve()
      }
      const timer = setTimeout(() => {
        killTree(child)
        end(() =>
          sink.error('The coach took too long to answer and was stopped. Try a simpler question.')
        )
      }, this.d.timeoutMs ?? 300_000)
      ctl.kill = (): void => {
        cancelled = true
        killTree(child)
        end(() => sink.error('Cancelled.'))
      }
      if (ctl.cancelled) ctl.kill()

      const addText = (t: string): void => {
        if (!t) return
        let piece = t
        if (needSeparator && text && !/\n$/.test(text)) piece = `\n\n${t}`
        needSeparator = false
        text += piece
        sink.delta(piece)
      }

      const onEvent = async (e: Record<string, unknown>): Promise<void> => {
        const type = e['type']
        if (type === 'system' && e['subtype'] === 'init') {
          sawInit = true
          if (typeof e['session_id'] === 'string' && UUID_RE.test(e['session_id']))
            sessionOut = e['session_id']
          const init = summarizeInit(e)
          this.d.onInit?.(init)
          const problem = checkInit(init)
          if (problem) {
            refused = true
            killTree(child)
            end(() =>
              sink.error(
                `For safety this chat was stopped: ${problem}. The coach is only allowed to use the chess tools. Check your Claude Code setup (see Settings).`
              )
            )
          }
          return
        }
        if (type === 'stream_event') {
          const ev = e['event'] as
            { type?: string; delta?: { type?: string; text?: string } } | undefined
          if (
            ev?.type === 'content_block_delta' &&
            ev.delta?.type === 'text_delta' &&
            ev.delta.text
          ) {
            streamed = true
            addText(ev.delta.text)
          }
          return
        }
        if (type === 'assistant') {
          const content = ((e['message'] as { content?: unknown[] } | undefined)?.content ??
            []) as {
            type?: string
            id?: string
            name?: string
            input?: unknown
            text?: string
          }[]
          for (const c of content) {
            if (c.type === 'tool_use' && c.id && !seenTools.has(c.id)) {
              seenTools.add(c.id)
              toolNames.set(c.id, c.name ?? '')
              sink.tool(
                c.name ?? 'tool',
                toolSummary(c.name ?? '', c.input, await this.d.engineName()),
                'start'
              )
            } else if (c.type === 'text' && c.text && !streamed) {
              addText(c.text)
            }
          }
          streamed = false // the next assistant turn streams (or not) on its own
          return
        }
        if (type === 'user') {
          const content = ((e['message'] as { content?: unknown[] } | undefined)?.content ??
            []) as {
            type?: string
            tool_use_id?: string
          }[]
          for (const c of content) {
            if (c.type === 'tool_result' && c.tool_use_id) {
              const name = toolNames.get(c.tool_use_id) ?? 'tool'
              sink.tool(name, '', 'end')
              needSeparator = true
            }
          }
          return
        }
        if (type === 'result') {
          if (!sawInit && e['is_error'] !== true) {
            // without the init event the isolation cannot be verified: fail closed
            refused = true
            end(() =>
              sink.error(
                'For safety this chat was stopped: Claude Code did not report what it loaded, so the coach cannot be checked. Update Claude Code and try again.'
              )
            )
            return
          }
          const body = typeof e['result'] === 'string' ? (e['result'] as string) : ''
          if (e['is_error'] === true) {
            end(() => sink.error(friendlyFailure(body || 'Claude Code reported an error.')))
          } else {
            end(() => sink.done(text || body, sessionOut))
          }
        }
      }

      let chain: Promise<void> = Promise.resolve()
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        this.d.onRaw?.(chunk)
        for (const line of split.push(chunk)) {
          let ev: Record<string, unknown> | null = null
          try {
            ev = JSON.parse(line) as Record<string, unknown>
          } catch {
            continue // not an event line
          }
          chain = chain.then(() => onEvent(ev as Record<string, unknown>)).catch(() => undefined)
        }
      })
      child.stderr.on('data', (c: Buffer | string) => {
        stderr = (stderr + c.toString()).slice(-2000)
      })
      child.stdin.on('error', () => undefined)
      child.on('error', (err) => {
        end(() =>
          sink.error(
            (err as NodeJS.ErrnoException).code === 'ENOENT'
              ? 'Claude Code could not be started (the program was not found). Set its path in Settings.'
              : `Claude Code could not be started: ${err.message}`
          )
        )
      })
      child.on('close', (code) => {
        void chain.then(() => {
          if (cancelled || refused) return
          const tail = stderr.trim()
          end(() =>
            sink.error(
              friendlyFailure(
                tail
                  ? tail
                  : `Claude Code stopped before answering (exit code ${code ?? 'unknown'}). Make sure you are signed in.`
              )
            )
          )
        })
      })
      // the message goes through stdin, never through the command line
      child.stdin.write(req.prompt)
      child.stdin.end()
    })
  }
}

/** One question without any tool or MCP server, with the same isolation as the coach. */
export function buildPlainArgs(o: {
  model: string
  sessionId: string
  mcpConfigPath: string
  systemPrompt: string
}): string[] {
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    validateModel(o.model),
    '--session-id',
    validateSessionId(o.sessionId),
    '--mcp-config',
    o.mcpConfigPath,
    '--strict-mcp-config',
    '--tools',
    '',
    '--permission-mode',
    'dontAsk',
    '--setting-sources',
    'project',
    '--disable-slash-commands',
    '--system-prompt',
    o.systemPrompt
  ]
}

/** A plain question may have no tools and no MCP servers at all. */
export function checkPlainInit(init: InitSummary): string | null {
  if (init.tools.length) return `tools were available: ${init.tools.slice(0, 5).join(', ')}`
  if (init.mcpServers.length)
    return `MCP servers were loaded: ${init.mcpServers.map((s) => s.name).join(', ')}`
  return null
}

export async function runPlainClaude(
  d: Pick<ClaudeCodeDeps, 'userData' | 'resolve' | 'parentEnv' | 'timeoutMs'>,
  q: { system: string; prompt: string; model: string; signal: AbortSignal }
): Promise<string> {
  const launch = await d.resolve()
  if (!launch)
    throw new AiError(
      'Claude Code was not found on this computer. Install it, or set the path to `claude` in Settings.',
      'config'
    )
  const dir = join(d.userData, 'coach')
  const cwd = join(d.userData, 'coach-cwd')
  await fs.mkdir(dir, { recursive: true })
  await fs.mkdir(cwd, { recursive: true })
  const mcpConfigPath = join(dir, `mcp-${randomUUID()}.json`)
  const args = buildPlainArgs({
    model: q.model,
    sessionId: randomUUID(),
    mcpConfigPath,
    systemPrompt: q.system
  })
  await fs.writeFile(mcpConfigPath, JSON.stringify({ mcpServers: {} }), 'utf8')
  try {
    if (q.signal.aborted) throw new AiError('Cancelled.', 'config')
    const child = spawn(launch.command, [...launch.prefixArgs, ...args], {
      cwd,
      env: { ...buildChildEnv(d.parentEnv ? d.parentEnv() : process.env), ...launch.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false
    })
    return await new Promise<string>((resolve, reject) => {
      const split = new LineSplitter()
      let stderr = ''
      let text = ''
      let sawInit = false
      let finished = false
      const end = (error: string | null, answer = ''): void => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        q.signal.removeEventListener('abort', abort)
        if (error === null) return resolve(answer)
        killTree(child)
        reject(new AiError(error, /rate.?limit|usage limit/i.test(error) ? 'rate' : 'server'))
      }
      const abort = (): void => end('Cancelled.')
      const timer = setTimeout(
        () => end('Claude Code took too long to answer and was stopped.'),
        d.timeoutMs ?? 300_000
      )
      q.signal.addEventListener('abort', abort)

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        for (const line of split.push(chunk)) {
          let e: Record<string, unknown>
          try {
            e = JSON.parse(line) as Record<string, unknown>
          } catch {
            continue
          }
          if (e['type'] === 'system' && e['subtype'] === 'init') {
            sawInit = true
            const problem = checkPlainInit(summarizeInit(e))
            if (problem) return end(`For safety Claude Code was stopped: ${problem}.`)
          } else if (e['type'] === 'assistant') {
            const content = (e['message'] as { content?: { type?: string; text?: string }[] })
              ?.content
            for (const c of content ?? []) if (c.type === 'text') text += c.text ?? ''
          } else if (e['type'] === 'result') {
            const body = typeof e['result'] === 'string' ? e['result'] : ''
            if (e['is_error'] === true)
              return end(friendlyFailure(body || 'Claude Code reported an error.'))
            if (!sawInit)
              return end(
                'For safety Claude Code was stopped: it did not report what it loaded. Update Claude Code and try again.'
              )
            return end(null, body || text)
          }
        }
      })
      child.stderr.on('data', (c: Buffer | string) => {
        stderr = (stderr + c.toString()).slice(-2000)
      })
      child.stdin.on('error', () => undefined)
      child.on('error', (err) => end(`Claude Code could not be started: ${err.message}`))
      child.on('close', (code) =>
        end(
          friendlyFailure(
            stderr.trim() || `Claude Code stopped before answering (exit code ${code ?? '?'}).`
          )
        )
      )
      // the message goes through stdin, never through the command line
      child.stdin.write(q.prompt)
      child.stdin.end()
    })
  } finally {
    rmSync(mcpConfigPath, { force: true })
  }
}

/** `claude --version` + `claude auth status`, for the Settings page. Never sends anything to the API. */
export async function probeClaude(
  launch: ClaudeLaunch | null,
  env: Record<string, string | undefined> = process.env
): Promise<{ ok: boolean; detail: string; path?: string }> {
  if (!launch) {
    return {
      ok: false,
      detail:
        'Claude Code was not found. Install it from claude.ai/download (the desktop app includes it), or set its path below.'
    }
  }
  const run = (args: string[]): Promise<{ out: string; code: number | null }> =>
    new Promise((res) => {
      execFile(
        launch.command,
        [...launch.prefixArgs, ...args],
        { env: { ...buildChildEnv(env), ...launch.env }, timeout: 15_000, windowsHide: true },
        (err, stdout) =>
          res({ out: String(stdout ?? ''), code: err ? ((err as { code?: number }).code ?? 1) : 0 })
      )
    })
  const v = await run(['--version'])
  if (v.code !== 0)
    return { ok: false, detail: 'Found Claude Code but it would not start.', path: launch.command }
  const a = await run(['auth', 'status'])
  let loggedIn: boolean
  try {
    loggedIn = (JSON.parse(a.out) as { loggedIn?: boolean }).loggedIn === true
  } catch {
    loggedIn = /logged in/i.test(a.out) && !/not logged in/i.test(a.out)
  }
  const version = v.out.trim().split('\n')[0]
  return loggedIn
    ? { ok: true, detail: `Claude Code ${version} is ready and signed in.`, path: launch.command }
    : {
        ok: false,
        detail: `Claude Code ${version} was found but is not signed in. Open the Claude app or run \`claude\` once and sign in.`,
        path: launch.command
      }
}
