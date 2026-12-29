// A fake provider on 127.0.0.1: a real HTTP server, so redirects, streaming and drops are real.
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'

export interface Seen {
  method: string
  url: string
  headers: IncomingHttpHeaders
  body: string
}

export interface Reply {
  status?: number
  headers?: Record<string, string>
  /** sent as JSON */
  json?: unknown
  /** sent as they are, one write per item, with a small pause between */
  chunks?: (string | Buffer)[]
  /** never answer */
  hang?: boolean
  /** send the chunks, then keep the connection open without ending the answer */
  stall?: boolean
}

export interface FakeServer {
  url: string
  seen: Seen[]
  handler: (r: Seen) => Reply
  close(): Promise<void>
}

async function write(res: ServerResponse, r: Reply): Promise<void> {
  if (r.hang) return
  const type = r.chunks ? 'text/event-stream' : 'application/json'
  res.writeHead(r.status ?? 200, { 'content-type': type, ...r.headers })
  if (!r.chunks) {
    res.end(r.json === undefined ? '' : JSON.stringify(r.json))
    return
  }
  for (const c of r.chunks) {
    res.write(c)
    await new Promise((done) => setTimeout(done, 5))
  }
  if (!r.stall) res.end()
}

export async function fakeServer(
  handler: (r: Seen) => Reply = () => ({ status: 404 }),
  port = 0
): Promise<FakeServer> {
  const seen: Seen[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      const s: Seen = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body }
      seen.push(s)
      void write(res, out.handler(s))
    })
  })
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done))
  const out: FakeServer = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    handler,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections()
        server.close(() => done())
      })
  }
  return out
}

/** An OpenAI-style streamed answer. */
export function sse(pieces: string[], finish: string | null = 'stop'): string[] {
  const data = (o: unknown): string => `data: ${JSON.stringify(o)}\n\n`
  return [
    ...pieces.map((content) => data({ choices: [{ delta: { content } }] })),
    ...(finish ? [data({ choices: [{ delta: {}, finish_reason: finish }] })] : []),
    'data: [DONE]\n\n'
  ]
}

export const answer = (content: string, finish_reason = 'stop'): Reply => ({
  json: { choices: [{ message: { content }, finish_reason }] }
})
