// Finding the user's `claude` program. GUI apps do not inherit the shell PATH on macOS, and the name/location
// differs between installers, so the usual places are searched. Never spawn a .cmd shim without a shell:
// npm shims are resolved to the real binary or to cli.js instead.
import { delimiter, dirname, join } from 'path'
import { promises as fs } from 'fs'
import { homedir } from 'os'

export interface ClaudeLaunch {
  command: string
  /** arguments that go before ours (e.g. cli.js when run through node) */
  prefixArgs: string[]
  /** extra environment for the child (e.g. ELECTRON_RUN_AS_NODE for cli.js) */
  env: Record<string, string>
  source: string
}

export interface FsLike {
  isFile(p: string): Promise<boolean>
  listDir(p: string): Promise<string[]>
}

export const realFs: FsLike = {
  async isFile(p) {
    try {
      return (await fs.stat(p)).isFile()
    } catch {
      return false
    }
  },
  async listDir(p) {
    try {
      return await fs.readdir(p)
    } catch {
      return []
    }
  }
}

/** Compare dotted versions ("2.1.345" > "2.1.99"). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0)
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

interface Env {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  home: string
  execPath: string
}

const exeNames = (platform: NodeJS.Platform): string[] =>
  platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude']

/** Claude Desktop keeps a private copy: <root>/claude-code/<version>/<hash>/claude(.exe). Newest version first. */
async function desktopBundles(f: FsLike, root: string, exe: string): Promise<string[]> {
  const cc = join(root, 'claude-code')
  const versions = (await f.listDir(cc))
    .filter((v) => /^\d+(\.\d+)*$/.test(v))
    .sort((a, b) => compareVersions(b, a))
  const out: string[] = []
  for (const v of versions) {
    for (const h of await f.listDir(join(cc, v))) out.push(join(cc, v, h, exe))
    out.push(join(cc, v, exe))
  }
  return out
}

async function candidates(f: FsLike, e: Env): Promise<{ path: string; source: string }[]> {
  const out: { path: string; source: string }[] = []
  const names = exeNames(e.platform)
  const add = (p: string, source: string): void => void out.push({ path: p, source })
  for (const dir of (e.env['PATH'] ?? e.env['Path'] ?? '').split(delimiter).filter(Boolean)) {
    for (const n of names) add(join(dir, n), 'PATH')
  }
  if (e.platform === 'win32') {
    const local = e.env['LOCALAPPDATA'] ?? join(e.home, 'AppData', 'Local')
    const roaming = e.env['APPDATA'] ?? join(e.home, 'AppData', 'Roaming')
    add(join(e.home, '.local', 'bin', 'claude.exe'), 'known location')
    add(join(e.home, '.claude', 'local', 'claude.exe'), 'known location')
    add(join(local, 'Programs', 'claude', 'claude.exe'), 'known location')
    add(join(roaming, 'npm', 'claude.cmd'), 'npm global')
    for (const pkg of await f.listDir(join(local, 'Claude-Data'))) {
      for (const p of await desktopBundles(f, join(local, 'Claude-Data', pkg), 'claude.exe'))
        add(p, 'Claude desktop app')
    }
    for (const p of await desktopBundles(f, join(roaming, 'Claude'), 'claude.exe'))
      add(p, 'Claude desktop app')
  } else {
    for (const d of [
      '/usr/local/bin',
      '/opt/homebrew/bin',
      join(e.home, '.local', 'bin'),
      join(e.home, '.npm-global', 'bin'),
      join(e.home, '.claude', 'local'),
      '/usr/bin'
    ]) {
      add(join(d, 'claude'), 'known location')
    }
    if (e.platform === 'darwin') {
      for (const p of await desktopBundles(
        f,
        join(e.home, 'Library', 'Application Support', 'Claude'),
        'claude'
      ))
        add(p, 'Claude desktop app')
    }
  }
  return out
}

/** An npm shim (.cmd) is not run directly: find the real program next to it. */
async function fromShim(f: FsLike, shim: string, e: Env): Promise<ClaudeLaunch | null> {
  const pkg = join(dirname(shim), 'node_modules', '@anthropic-ai', 'claude-code')
  const native = join(pkg, 'bin', e.platform === 'win32' ? 'claude.exe' : 'claude')
  if (await f.isFile(native))
    return { command: native, prefixArgs: [], env: {}, source: 'npm global' }
  const cli = join(pkg, 'cli.js')
  if (await f.isFile(cli))
    return {
      command: e.execPath,
      prefixArgs: [cli],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      source: 'npm global (cli.js)'
    }
  return null
}

export async function resolveClaude(
  manual: string,
  f: FsLike = realFs,
  e: Env = {
    platform: process.platform,
    env: process.env,
    home: homedir(),
    execPath: process.execPath
  }
): Promise<ClaudeLaunch | null> {
  const m = manual.trim().replace(/^"(.*)"$/, '$1')
  if (m) {
    if (!(await f.isFile(m))) return null
    if (/\.(cmd|bat)$/i.test(m)) return fromShim(f, m, e)
    return { command: m, prefixArgs: [], env: {}, source: 'set in Settings' }
  }
  for (const c of await candidates(f, e)) {
    if (!(await f.isFile(c.path))) continue
    if (/\.(cmd|bat)$/i.test(c.path)) {
      const l = await fromShim(f, c.path, e)
      if (l) return l
      continue
    }
    return { command: c.path, prefixArgs: [], env: {}, source: c.source }
  }
  return null
}
