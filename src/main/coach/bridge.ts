// Localhost bridge between the bundled MCP server (spawned by `claude`) and the app.
// Hardening: 127.0.0.1 only, random port, random bearer token, no browser requests (Origin), exact Host,
// small bodies, one JSON shape, timeouts, no stack traces in answers.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { randomBytes, timingSafeEqual } from 'crypto'
import { ToolError, type ChessTools } from './tools'

const MAX_BODY = 64 * 1024
const TOOL_TIMEOUT_MS = 60_000

export interface BridgeInfo {
  url: string
  token: string
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export class McpBridge {
  private server: Server | null = null
  private info: BridgeInfo | null = null

  constructor(
    private readonly tools: Pick<ChessTools, 'run'>,
    private readonly toolTimeoutMs = TOOL_TIMEOUT_MS
  ) {}

  get connection(): BridgeInfo | null {
    return this.info
  }

  async start(): Promise<BridgeInfo> {
    if (this.info) return this.info
    const token = randomBytes(32).toString('hex')
    const server = createServer((req, res) => void this.handle(req, res, token))
    server.requestTimeout = 30_000
    server.headersTimeout = 10_000
    server.keepAliveTimeout = 2_000
    server.maxHeadersCount = 40
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const port = (server.address() as AddressInfo).port
    this.server = server
    this.info = { url: `http://127.0.0.1:${port}`, token }
    return this.info
  }

  async stop(): Promise<void> {
    const s = this.server
    this.server = null
    this.info = null
    if (!s) return
    await new Promise<void>((resolve) => {
      s.close(() => resolve())
      s.closeAllConnections?.()
    })
  }

  private send(res: ServerResponse, status: number, body: unknown): void {
    const text = JSON.stringify(body)
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store'
    })
    res.end(text)
  }

  private async handle(req: IncomingMessage, res: ServerResponse, token: string): Promise<void> {
    try {
      const port = (this.server?.address() as AddressInfo | null)?.port
      if (req.headers.origin !== undefined)
        return this.send(res, 403, { ok: false, error: 'Browser requests are not allowed.' })
      if (req.headers.host !== `127.0.0.1:${port}`)
        return this.send(res, 403, { ok: false, error: 'Bad host.' })
      const m = /^\/tool\/([a-z_]{1,40})$/.exec(req.url ?? '')
      if (req.method !== 'POST' || !m)
        return this.send(res, 404, { ok: false, error: 'Not found.' })
      const auth = req.headers.authorization ?? ''
      if (!auth.startsWith('Bearer ') || !safeEqual(auth.slice(7), token)) {
        return this.send(res, 401, { ok: false, error: 'Unauthorized.' })
      }
      if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
        return this.send(res, 415, { ok: false, error: 'Expected application/json.' })
      }
      const chunks: Buffer[] = []
      let size = 0
      for await (const c of req) {
        size += (c as Buffer).length
        if (size > MAX_BODY) {
          req.destroy()
          return this.send(res, 413, { ok: false, error: 'Request too large.' })
        }
        chunks.push(c as Buffer)
      }
      let args: unknown = {}
      const raw = Buffer.concat(chunks).toString('utf8')
      if (raw.trim()) {
        try {
          args = JSON.parse(raw)
        } catch {
          return this.send(res, 400, { ok: false, error: 'Bad JSON.' })
        }
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new ToolError('The tool took too long.')), this.toolTimeoutMs)
      })
      try {
        const result = await Promise.race([this.tools.run(m[1], args), timeout])
        return this.send(res, 200, { ok: true, result })
      } catch (e) {
        if (e instanceof ToolError) return this.send(res, 200, { ok: false, error: e.message })
        return this.send(res, 500, { ok: false, error: 'The tool failed.' })
      } finally {
        if (timer) clearTimeout(timer)
      }
    } catch {
      if (!res.headersSent) this.send(res, 500, { ok: false, error: 'Bridge error.' })
    }
  }
}
