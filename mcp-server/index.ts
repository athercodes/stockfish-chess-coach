// Stdio MCP server that exposes the chess tools to Claude Code. It holds no chess logic: every call is
// forwarded to the app's localhost bridge. stdout carries ONLY protocol messages (never log to it).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  MCP_SERVER_NAME,
  TOOL_NAMES,
  toolDescriptions,
  toolInputs,
  type ToolName
} from '../src/shared/coach-tools'

const url = process.env['CHESS_BRIDGE_URL']
const token = process.env['CHESS_BRIDGE_TOKEN']
if (!url || !token || !/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) {
  process.stderr.write('chess-mcp: missing or invalid CHESS_BRIDGE_URL / CHESS_BRIDGE_TOKEN\n')
  process.exit(2)
}

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean }

async function callBridge(name: ToolName, args: unknown): Promise<ToolResult> {
  try {
    const res = await fetch(`${url}/tool/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(args ?? {}),
      signal: AbortSignal.timeout(75_000)
    })
    const body = (await res.json()) as { ok: boolean; result?: unknown; error?: string }
    if (!body.ok)
      return { isError: true, content: [{ type: 'text', text: body.error ?? 'The tool failed.' }] }
    return { content: [{ type: 'text', text: JSON.stringify(body.result) }] }
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e)
    return {
      isError: true,
      content: [{ type: 'text', text: `The chess app could not be reached (${why}).` }]
    }
  }
}

const server = new McpServer({ name: MCP_SERVER_NAME, version: '0.1.0' })
for (const name of TOOL_NAMES) {
  server.registerTool(
    name,
    { description: toolDescriptions[name], inputSchema: toolInputs[name].shape },
    async (args: unknown) => callBridge(name, args)
  )
}

async function main(): Promise<void> {
  await server.connect(new StdioServerTransport())
  // when claude exits (or is killed) its pipes close: do not linger as an orphan
  process.stdin.on('end', () => process.exit(0))
  process.stdin.on('close', () => process.exit(0))
}
main().catch((e) => {
  process.stderr.write(`chess-mcp: ${e instanceof Error ? e.message : String(e)}\n`)
  process.exit(1)
})
