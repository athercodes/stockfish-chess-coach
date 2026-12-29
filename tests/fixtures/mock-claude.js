// A stand-in for the `claude` CLI, for tests (no network, no Claude usage).
// It reads the REAL --mcp-config the app wrote, starts the REAL MCP server from it, talks MCP over stdio
// (newline-delimited JSON-RPC), and prints Claude-Code-style stream-json events.
// Scenario: MOCK_CLAUDE_MODE = normal | extra-tool | extra-server | not-logged-in | resume-missing | crash | hang | chunky | no-result
// MOCK_CLAUDE_RECORD = path of a JSON file that receives { argv, env, stdin, pid, mcpPid }
const { spawn } = require('child_process')
const fs = require('fs')

const argv = process.argv.slice(2)
const mode = process.env.MOCK_CLAUDE_MODE || 'normal'
const arg = (name) => {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}
const record = {
  argv,
  env: { ...process.env },
  stdin: '',
  pid: process.pid,
  mcpPid: null,
  cwd: process.cwd()
}
const save = () => {
  if (process.env.MOCK_CLAUDE_RECORD)
    fs.writeFileSync(process.env.MOCK_CLAUDE_RECORD, JSON.stringify(record))
}

const eol = mode === 'chunky' ? '\r\n' : '\n'
let outQueue = Promise.resolve()
function emit(obj) {
  const s = JSON.stringify(obj) + eol
  // writes are serialised so that split lines of different events can never interleave
  outQueue = outQueue.then(async () => {
    if (mode === 'chunky') {
      const mid = Math.floor(s.length / 2)
      process.stdout.write(s.slice(0, mid))
      await sleep(5)
      process.stdout.write(s.slice(mid))
    } else process.stdout.write(s)
  })
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (c) => (buf += c))
process.stdin.on('end', () => {
  record.stdin = buf
  save()
  run(buf).catch((e) => {
    process.stderr.write('mock-claude failed: ' + e.message + '\n')
    process.exit(1)
  })
})

async function run(prompt) {
  const sessionId = arg('--session-id') || arg('--resume')
  if (mode === 'crash') {
    process.stderr.write('Something went badly wrong inside claude\n')
    process.exit(1)
  }
  if (mode === 'resume-missing' && argv.includes('--resume')) {
    emit({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      result: 'No conversation found with session ID: ' + sessionId,
      session_id: sessionId
    })
    return
  }
  if (mode === 'not-logged-in') {
    emit({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'Invalid API key · Please run /login',
      session_id: sessionId
    })
    return
  }

  // --- a plain question (no tools allowed, empty MCP config): answer it as move descriptions
  if (!argv.includes('--allowedTools')) return plain(prompt, sessionId)

  // --- start the MCP server exactly as the config says
  const cfg = JSON.parse(fs.readFileSync(arg('--mcp-config'), 'utf8'))
  const srv = cfg.mcpServers.chess
  const child = spawn(srv.command, srv.args, {
    env: { ...srv.env, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    stdio: ['pipe', 'pipe', 'inherit']
  })
  record.mcpPid = child.pid
  save()
  let id = 0
  const pending = new Map()
  let sbuf = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (c) => {
    sbuf += c
    let i
    while ((i = sbuf.indexOf('\n')) >= 0) {
      const line = sbuf.slice(0, i)
      sbuf = sbuf.slice(i + 1)
      if (!line.trim()) continue
      const m = JSON.parse(line)
      if (m.id && pending.has(m.id)) {
        pending.get(m.id)(m)
        pending.delete(m.id)
      }
    }
  })
  const rpc = (method, params) =>
    new Promise((res) => {
      const myId = ++id
      pending.set(myId, res)
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: myId, method, params }) + '\n')
    })
  await rpc('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'mock-claude', version: '0' }
  })
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  const listed = (await rpc('tools/list', {})).result.tools.map((t) => t.name)
  const allowed = (arg('--allowedTools') || '').split(',').filter(Boolean)
  const tools = listed.map((n) => 'mcp__chess__' + n).filter((n) => allowed.includes(n))

  const initTools = mode === 'extra-tool' ? [...tools, 'Bash', 'Read'] : tools
  const servers = [{ name: 'chess', status: 'connected' }]
  if (mode === 'extra-server') servers.push({ name: 'user-server', status: 'connected' })
  if (mode !== 'no-init')
    emit({
      type: 'system',
      subtype: 'init',
      session_id: sessionId,
      model: arg('--model'),
      tools: initTools,
      mcp_servers: servers,
      plugins: [],
      agents: [],
      skills: [],
      slash_commands: []
    })

  if (mode === 'hang') {
    await sleep(600000)
    return
  }
  const delta = (text) =>
    emit({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }
    })

  const fenMatch = /Position \(FEN\)[^:]*: (.+)/.exec(prompt)
  const fen = fenMatch ? fenMatch[1].trim() : null
  delta('Let me check that with the engine. ')
  emit({
    type: 'assistant',
    message: { content: [{ type: 'text', text: 'Let me check that with the engine. ' }] }
  })

  let answer = 'I could not read the position.'
  if (fen) {
    emit({
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'tu_1',
            name: 'mcp__chess__analyze_position',
            input: { fen, depth: 12, multipv: 1 }
          }
        ]
      }
    })
    const r = await rpc('tools/call', {
      name: 'analyze_position',
      arguments: { fen, depth: 12, multipv: 1 }
    })
    emit({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tu_1',
            content: r.result.content,
            is_error: !!r.result.isError
          }
        ]
      }
    })
    const body = JSON.parse(r.result.content[0].text)
    emit({
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'tu_2',
            name: 'mcp__chess__show_arrows',
            input: { arrows: [{ from: 'h5', to: 'f7' }] }
          }
        ]
      }
    })
    const a = await rpc('tools/call', {
      name: 'show_arrows',
      arguments: {
        arrows: body.bestMove
          ? [{ from: body.bestMove.uci.slice(0, 2), to: body.bestMove.uci.slice(2, 4) }]
          : []
      }
    })
    emit({
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 'tu_2', content: a.result.content }]
      }
    })
    answer = `The engine prefers ${body.bestMove ? body.bestMove.san : 'nothing'} here. ${body.lines[0] ? body.lines[0].line : ''}`
  }
  if (mode === 'no-result') {
    await outQueue
    child.stdin.end()
    process.exit(0) // ends without a result event
  }
  const parts = answer.split(' ')
  for (const p of parts) {
    delta(p + ' ')
    await sleep(2)
  }
  emit({ type: 'assistant', message: { content: [{ type: 'text', text: answer }] } })
  emit({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: answer,
    session_id: sessionId,
    num_turns: 3,
    total_cost_usd: 0
  })
  child.stdin.end()
}

async function plain(prompt, sessionId) {
  if (mode !== 'no-init')
    emit({
      type: 'system',
      subtype: 'init',
      session_id: sessionId,
      model: arg('--model'),
      tools: mode === 'extra-tool' ? ['Bash'] : [],
      mcp_servers: mode === 'extra-server' ? [{ name: 'user-server', status: 'connected' }] : []
    })
  if (mode === 'hang') {
    await sleep(600000)
    return
  }
  const facts = JSON.parse(prompt.split('\n\n')[0])
  const answer = JSON.stringify({
    moves: facts.map((f) => ({ ply: f.ply, text: 'A move from the facts.' }))
  })
  emit({ type: 'assistant', message: { content: [{ type: 'text', text: answer }] } })
  emit({ type: 'result', subtype: 'success', is_error: false, result: answer })
}
