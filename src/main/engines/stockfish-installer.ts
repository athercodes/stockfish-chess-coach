// Downloads and installs official Stockfish releases. Only github.com/official-stockfish/Stockfish is used.
import { createHash } from 'crypto'
import { createReadStream, createWriteStream, promises as fs } from 'fs'
import { basename, dirname, join, resolve, sep } from 'path'
import { spawn } from 'child_process'
import AdmZip from 'adm-zip'
import type { PoliteHttp } from '../importers/http'
import type { InstallProgress } from '../../shared/engine-types'
import { readJson, writeJsonAtomic } from '../storage/json-store'
import { verifyEngine } from './verify'
import type { EngineIdentity } from './uci'

export const RELEASES_API = 'https://api.github.com/repos/official-stockfish/Stockfish/releases'
const DOWNLOAD_PREFIX = 'https://github.com/official-stockfish/Stockfish/releases/download/'
/** Hosts a download may be redirected to (https only). */
const DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com'
])

export interface Asset {
  name: string
  size: number
  digest?: string | null
  browser_download_url: string
}

export interface ReleaseInfo {
  tag: string
  name: string
  date: string
  prerelease: boolean
  assets: Asset[]
}

interface ApiRelease {
  tag_name: string
  name: string | null
  published_at: string | null
  prerelease: boolean
  draft: boolean
  assets: Asset[]
}

/**
 * The official release list. The last good answer is saved to `cacheFile`; when GitHub cannot be reached or is
 * rate-limiting this network (anonymous API: 60 requests an hour), the saved list is used instead, so a
 * re-install from an already downloaded archive keeps working.
 */
export async function fetchReleases(http: PoliteHttp, cacheFile?: string): Promise<ReleaseInfo[]> {
  try {
    const raw = await http.getJson<ApiRelease[]>(`${RELEASES_API}?per_page=30`)
    const releases = raw
      .filter((r) => !r.draft)
      .map((r) => ({
        tag: r.tag_name,
        name: r.name ?? r.tag_name,
        date: r.published_at ?? '',
        prerelease: r.prerelease,
        assets: r.assets ?? []
      }))
    if (cacheFile) await writeJsonAtomic(cacheFile, releases).catch(() => undefined)
    return releases
  } catch (e) {
    if (cacheFile) {
      const saved = await readJson<ReleaseInfo[] | null>(cacheFile, null)
      if (saved && saved.length > 0) return saved
    }
    throw e
  }
}
/** `tag` given: that release. Otherwise the newest non-prerelease that has a build for this machine. */
export function pickRelease(
  releases: ReleaseInfo[],
  tag: string | undefined,
  platform: NodeJS.Platform,
  arch: string,
  cpuModel = ''
): ReleaseInfo {
  if (tag) {
    const r = releases.find((x) => x.tag === tag)
    if (!r) throw new Error(`Release ${tag} was not found on the official Stockfish releases page.`)
    return r
  }
  const r = releases.find(
    (x) => !x.prerelease && rankAssets(x.assets, platform, arch, cpuModel).length > 0
  )
  if (!r) throw new Error('No Stockfish release with a build for this computer was found.')
  return r
}

/** Rank the release's assets for this machine, best first. Handles the old per-CPU names and the new universal builds. */
export function rankAssets(
  assets: Asset[],
  platform: NodeJS.Platform,
  arch: string,
  cpuModel = ''
): Asset[] {
  const amd = /amd/i.test(cpuModel)
  const scored: { a: Asset; score: number }[] = []
  for (const a of assets) {
    const n = a.name.toLowerCase()
    if (!/\.(zip|tar|tar\.gz|tgz)$/.test(n)) continue
    if (/android|riscv|armv7|source|\.sha|\.txt/.test(n)) continue
    const osOk =
      platform === 'win32'
        ? n.includes('windows')
        : platform === 'darwin'
          ? n.includes('macos')
          : /linux|ubuntu/.test(n)
    if (!osOk) continue
    const universal = n.includes('universal')
    const isArm = /arm64|apple-silicon|m1|armv8/.test(n)
    const isX64 = n.includes('x86-64')
    let score = 0
    if (arch === 'x64') {
      if (isArm) continue
      if (universal) score = n.includes('x86-64') || platform === 'darwin' ? 100 : 0
      else if (isX64) {
        if (/avx512|vnni512|avxvnni/.test(n))
          score = 0 // fast but rarely supported: never chosen automatically
        else if (n.includes('bmi2')) score = amd ? 70 : 80
        else if (n.includes('avx2')) score = amd ? 80 : 75
        else if (n.includes('sse41-popcnt')) score = 40
        else if (n.includes('ssse3')) score = 35
        else score = 20 // plain x86-64
      }
    } else if (arch === 'arm64') {
      if (isX64 && !universal) continue
      if (universal) score = n.includes('arm64') || platform === 'darwin' ? 100 : 0
      else if (n.includes('apple-silicon') || n.includes('m1')) score = 90
      else if (n.includes('dotprod')) score = 80
      else if (isArm) score = 60
    }
    if (score > 0) scored.push({ a, score })
  }
  return scored.sort((x, y) => y.score - x.score).map((s) => s.a)
}

// ---------- download ----------
export interface DownloadOptions {
  url: string
  dest: string
  expectedSize?: number
  onProgress?: (received: number, total: number) => void
  fetchFn?: typeof fetch
  idleTimeoutMs?: number
  maxAttempts?: number
  retryDelayMs?: number
}

export function assertOfficialUrl(url: string): void {
  if (!url.startsWith(DOWNLOAD_PREFIX)) {
    throw new Error('Refusing to download from anywhere but the official Stockfish releases page.')
  }
}

async function openWithRedirects(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<Response> {
  let current = url
  for (let i = 0; i < 6; i++) {
    const u = new URL(current)
    if (u.protocol !== 'https:' || !DOWNLOAD_HOSTS.has(u.hostname)) {
      throw new Error(`Blocked download redirect to ${u.hostname}`)
    }
    const res = await fetchFn(current, { headers, redirect: 'manual', signal })
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location')
      if (!loc) throw new Error('Bad redirect from the download server.')
      current = new URL(loc, current).toString()
      continue
    }
    return res
  }
  throw new Error('Too many redirects while downloading.')
}

/** Resumable download to `dest` (via dest + '.part'). Survives stalls and dropped connections. */
export async function downloadFile(o: DownloadOptions): Promise<void> {
  assertOfficialUrl(o.url)
  const fetchFn = o.fetchFn ?? fetch
  const part = `${o.dest}.part`
  await fs.mkdir(dirname(o.dest), { recursive: true })
  const attempts = o.maxAttempts ?? 8
  let lastErr: unknown = null
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const have = await fs.stat(part).then(
      (s) => s.size,
      () => 0
    )
    if (o.expectedSize && have === o.expectedSize) break
    const ctl = new AbortController()
    let idle: ReturnType<typeof setTimeout> | undefined
    const arm = (): void => {
      if (idle) clearTimeout(idle)
      idle = setTimeout(() => ctl.abort(), o.idleTimeoutMs ?? 60_000)
    }
    try {
      arm()
      const headers: Record<string, string> = {
        'User-Agent': 'ChessCoach/0.1',
        Accept: 'application/octet-stream'
      }
      if (have > 0) headers['Range'] = `bytes=${have}-`
      const res = await openWithRedirects(fetchFn, o.url, headers, ctl.signal)
      if (res.status === 416) {
        // our partial file is already the whole file (or longer): let the size check below decide
        break
      }
      if (res.status !== 200 && res.status !== 206)
        throw new Error(`The download server answered ${res.status}.`)
      const resumed = res.status === 206 && have > 0
      const lenHeader = Number(res.headers.get('content-length') ?? 0)
      const total = o.expectedSize ?? (lenHeader ? lenHeader + (resumed ? have : 0) : 0)
      let received = resumed ? have : 0
      const out = createWriteStream(part, { flags: resumed ? 'a' : 'w' })
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          arm()
          if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r()))
          received += chunk.byteLength
          o.onProgress?.(received, total)
        }
      } finally {
        await new Promise<void>((r) => out.end(() => r()))
      }
      break
    } catch (e) {
      lastErr = e
      if (attempt < attempts)
        await new Promise((r) => setTimeout(r, (o.retryDelayMs ?? 2000) * attempt))
    } finally {
      if (idle) clearTimeout(idle)
    }
  }
  const size = await fs.stat(part).then(
    (s) => s.size,
    () => 0
  )
  if (o.expectedSize && size !== o.expectedSize) {
    const why = lastErr instanceof Error ? ` (${lastErr.message})` : ''
    throw new Error(
      `The download is incomplete (${size} of ${o.expectedSize} bytes)${why}. Try again: it will resume where it stopped.`
    )
  }
  await fs.rename(part, o.dest)
}

export async function sha256File(file: string): Promise<string> {
  const h = createHash('sha256')
  await new Promise<void>((resolveP, reject) => {
    createReadStream(file)
      .on('data', (c) => h.update(c))
      .on('end', () => resolveP())
      .on('error', reject)
  })
  return h.digest('hex')
}

// ---------- extraction ----------
const MAX_UNPACKED = 1024 * 1024 * 1024

export async function extractArchive(file: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true })
  const root = resolve(dest)
  if (file.toLowerCase().endsWith('.zip')) {
    const zip = new AdmZip(file)
    let total = 0
    for (const e of zip.getEntries()) {
      const target = resolve(root, e.entryName)
      if (target !== root && !target.startsWith(root + sep))
        throw new Error('The archive contains an unsafe path.')
      if (e.isDirectory) {
        await fs.mkdir(target, { recursive: true })
        continue
      }
      total += e.header.size
      if (total > MAX_UNPACKED) throw new Error('The archive is unexpectedly large.')
      await fs.mkdir(dirname(target), { recursive: true })
      await fs.writeFile(target, e.getData())
    }
  } else {
    const tar = await import('tar')
    await tar.x({ file, cwd: root })
  }
}

/** Find the engine executable inside an extracted folder (largest stockfish* executable). */
export async function findEngineExe(
  dir: string,
  platform: NodeJS.Platform = process.platform
): Promise<string | null> {
  let best: { p: string; size: number } | null = null
  const walk = async (d: string): Promise<void> => {
    for (const ent of await fs.readdir(d, { withFileTypes: true })) {
      const p = join(d, ent.name)
      if (ent.isDirectory()) await walk(p)
      else if (ent.isFile()) {
        const n = ent.name.toLowerCase()
        if (!n.startsWith('stockfish')) continue
        if (/\.(nnue|txt|md|zip|tar|gz|sha256|json|py|sh)$/.test(n)) continue
        if (platform === 'win32' && !n.endsWith('.exe')) continue
        const size = (await fs.stat(p)).size
        if (!best || size > best.size) best = { p, size }
      }
    }
  }
  await walk(dir)
  return best ? (best as { p: string }).p : null
}

async function clearQuarantine(file: string): Promise<void> {
  if (process.platform !== 'darwin') return
  await new Promise<void>((r) => {
    const c = spawn('xattr', ['-d', 'com.apple.quarantine', file], { stdio: 'ignore' })
    c.on('error', () => r())
    c.on('exit', () => r())
  })
}

// ---------- orchestration ----------
export interface InstallOptions {
  http: PoliteHttp
  /** engines root: userData/engines */
  enginesRoot: string
  /** where downloaded archives are kept (re-used on re-install) */
  cacheDir: string
  /** folder / record id, or a function of the resolved release tag */
  engineId: string | ((tag: string) => string)
  tag?: string
  platform?: NodeJS.Platform
  arch?: string
  cpuModel?: string
  onProgress?: (p: InstallProgress) => void
  downloadFn?: typeof downloadFile
}

export interface InstallResult {
  engineId: string
  exePath: string
  folder: string
  tag: string
  assetName: string
  identity: EngineIdentity
}

export async function installStockfish(o: InstallOptions): Promise<InstallResult> {
  const platform = o.platform ?? process.platform
  const arch = o.arch ?? process.arch
  const say = (p: InstallProgress): void => o.onProgress?.(p)
  say({ phase: 'query', message: 'Looking up official Stockfish releases…' })
  const releases = await fetchReleases(o.http, join(o.cacheDir, 'releases.json'))
  const rel = pickRelease(releases, o.tag, platform, arch, o.cpuModel)
  const candidates = rankAssets(rel.assets, platform, arch, o.cpuModel)
  if (candidates.length === 0)
    throw new Error(`Release ${rel.tag} has no build for ${platform}/${arch}.`)

  const engineId = typeof o.engineId === 'function' ? o.engineId(rel.tag) : o.engineId
  const folder = join(o.enginesRoot, engineId)
  const failures: string[] = []
  for (const asset of candidates) {
    try {
      const archive = join(o.cacheDir, asset.name)
      const expected = asset.digest?.startsWith('sha256:')
        ? asset.digest.slice(7).toLowerCase()
        : null
      // re-use a cached archive when its hash matches
      let have = false
      if (
        expected &&
        (await fs.stat(archive).then(
          () => true,
          () => false
        ))
      ) {
        have = (await sha256File(archive)) === expected
      }
      if (!have) {
        say({
          phase: 'download',
          received: 0,
          total: asset.size,
          message: `Downloading ${asset.name}…`
        })
        await (o.downloadFn ?? downloadFile)({
          url: asset.browser_download_url,
          dest: archive,
          expectedSize: asset.size,
          onProgress: (received, total) =>
            say({ phase: 'download', received, total, message: `Downloading ${asset.name}…` })
        })
      }
      say({ phase: 'verify', message: 'Checking the download…' })
      if (!expected) {
        say({
          phase: 'verify',
          message: 'GitHub published no checksum for this file; only its size was checked.'
        })
      }
      if (expected) {
        const actual = await sha256File(archive)
        if (actual !== expected) {
          await fs.rename(archive, `${archive}.bad-${Date.now()}`).catch(() => undefined)
          throw new Error('The downloaded file does not match the checksum published by GitHub.')
        }
      }
      say({ phase: 'extract', message: 'Unpacking…' })
      await fs.rm(folder, { recursive: true, force: true }) // our own folder from a failed attempt
      await extractArchive(archive, folder)
      const exe = await findEngineExe(folder, platform)
      if (!exe) throw new Error('No Stockfish program was found inside the archive.')
      if (platform !== 'win32') await fs.chmod(exe, 0o755)
      await clearQuarantine(exe)
      say({ phase: 'handshake', message: 'Testing the engine…' })
      const identity = await verifyEngine(exe)
      say({ phase: 'done', message: `Installed ${identity.idName}.` })
      return { engineId, exePath: exe, folder, tag: rel.tag, assetName: asset.name, identity }
    } catch (e) {
      failures.push(`${basename(asset.name)}: ${e instanceof Error ? e.message : String(e)}`)
      await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined)
    }
  }
  const msg = `Could not install Stockfish ${rel.tag}.\n${failures.join('\n')}`
  say({ phase: 'error', message: msg })
  throw new Error(msg)
}
