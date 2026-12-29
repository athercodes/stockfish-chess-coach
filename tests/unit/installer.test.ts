import { describe, it, expect, beforeEach } from 'vitest'
import AdmZip from 'adm-zip'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  assertOfficialUrl,
  downloadFile,
  extractArchive,
  findEngineExe,
  pickRelease,
  rankAssets,
  sha256File,
  type Asset,
  type ReleaseInfo
} from '../../src/main/engines/stockfish-installer'
import { EngineManager } from '../../src/main/engines/manager'
import { parseOption } from '../../src/shared/chess/uci-parse'

const A = (name: string, size = 1000): Asset => ({
  name,
  size,
  digest: null,
  browser_download_url: `https://github.com/official-stockfish/Stockfish/releases/download/x/${name}`
})

const SF19 = [
  'stockfish-android-armv7.tar',
  'stockfish-android-arm64.tar',
  'stockfish-linux-arm64-universal.tar.gz',
  'stockfish-linux-riscv64-universal.tar.gz',
  'stockfish-linux-x86-64-universal.tar.gz',
  'stockfish-macos-universal.tar.gz',
  'stockfish-windows-arm64-universal.zip',
  'stockfish-windows-x86-64-universal.zip'
].map((n) => A(n))

const SF18 = [
  'stockfish-windows-x86-64.zip',
  'stockfish-windows-x86-64-sse41-popcnt.zip',
  'stockfish-windows-x86-64-avx2.zip',
  'stockfish-windows-x86-64-bmi2.zip',
  'stockfish-windows-x86-64-avxvnni.zip',
  'stockfish-windows-x86-64-avx512.zip',
  'stockfish-windows-x86-64-avx512icl.zip',
  'stockfish-windows-x86-64-vnni512.zip',
  'stockfish-ubuntu-x86-64-avx2.tar',
  'stockfish-ubuntu-x86-64-bmi2.tar',
  'stockfish-macos-m1-apple-silicon.tar',
  'stockfish-macos-x86-64-avx2.tar',
  'stockfish-android-armv8.tar'
].map((n) => A(n))

const names = (a: Asset[]): string[] => a.map((x) => x.name)

describe('rankAssets', () => {
  it('sf_19 universal builds: one pick per platform, never android/riscv', () => {
    expect(names(rankAssets(SF19, 'win32', 'x64'))).toEqual([
      'stockfish-windows-x86-64-universal.zip'
    ])
    expect(names(rankAssets(SF19, 'linux', 'x64'))).toEqual([
      'stockfish-linux-x86-64-universal.tar.gz'
    ])
    expect(names(rankAssets(SF19, 'darwin', 'arm64'))).toEqual(['stockfish-macos-universal.tar.gz'])
    expect(names(rankAssets(SF19, 'darwin', 'x64'))).toEqual(['stockfish-macos-universal.tar.gz'])
    expect(names(rankAssets(SF19, 'win32', 'arm64'))).toEqual([
      'stockfish-windows-arm64-universal.zip'
    ])
  })
  it('sf_18 per-CPU names: bmi2 first on Intel, avx2 first on AMD, with safe fallbacks', () => {
    const intel = names(rankAssets(SF18, 'win32', 'x64', 'Intel(R) Core(TM) i7-10610U'))
    expect(intel.slice(0, 4)).toEqual([
      'stockfish-windows-x86-64-bmi2.zip',
      'stockfish-windows-x86-64-avx2.zip',
      'stockfish-windows-x86-64-sse41-popcnt.zip',
      'stockfish-windows-x86-64.zip'
    ])
    const amd = names(rankAssets(SF18, 'win32', 'x64', 'AMD Ryzen 5 3600'))
    expect(amd[0]).toBe('stockfish-windows-x86-64-avx2.zip')
  })
  it('never picks avx512 / vnni builds automatically', () => {
    const all = names(rankAssets(SF18, 'win32', 'x64'))
    expect(all.some((n) => /avx512|vnni/.test(n))).toBe(false)
  })
  it('macOS arm64 prefers apple silicon and never x86 builds; linux uses ubuntu names', () => {
    expect(names(rankAssets(SF18, 'darwin', 'arm64'))).toEqual([
      'stockfish-macos-m1-apple-silicon.tar'
    ])
    expect(names(rankAssets(SF18, 'darwin', 'x64'))[0]).toBe('stockfish-macos-x86-64-avx2.tar')
    expect(names(rankAssets(SF18, 'linux', 'x64'))[0]).toMatch(/ubuntu-x86-64-(bmi2|avx2)\.tar/)
  })
  it('ignores checksum files and sources', () => {
    expect(
      rankAssets([A('stockfish-windows-x86-64-avx2.zip.sha256'), A('source.zip')], 'win32', 'x64')
    ).toEqual([])
  })
})

describe('pickRelease', () => {
  const rel = (tag: string, prerelease: boolean, assets: Asset[]): ReleaseInfo => ({
    tag,
    name: tag,
    date: '',
    prerelease,
    assets
  })
  it('skips prereleases and releases without a build for this machine', () => {
    const rels = [
      rel('dev', true, SF19),
      rel('sf_x', false, [A('stockfish-android-arm64.tar')]),
      rel('sf_19', false, SF19)
    ]
    expect(pickRelease(rels, undefined, 'win32', 'x64').tag).toBe('sf_19')
  })
  it('returns the requested tag or a clear error', () => {
    const rels = [rel('sf_18', false, SF18), rel('sf_19', false, SF19)]
    expect(pickRelease(rels, 'sf_18', 'win32', 'x64').tag).toBe('sf_18')
    expect(() => pickRelease(rels, 'sf_99', 'win32', 'x64')).toThrow(/not found/)
  })
})

describe('official URL rule', () => {
  it('only allows the official Stockfish releases', () => {
    expect(() =>
      assertOfficialUrl(
        'https://github.com/official-stockfish/Stockfish/releases/download/sf_19/a.zip'
      )
    ).not.toThrow()
    expect(() =>
      assertOfficialUrl('https://github.com/evil/Stockfish/releases/download/sf_19/a.zip')
    ).toThrow(/official/)
    expect(() =>
      assertOfficialUrl('http://github.com/official-stockfish/Stockfish/releases/download/a')
    ).toThrow()
    expect(() => assertOfficialUrl('https://example.com/stockfish.zip')).toThrow()
  })
})

describe('downloadFile', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cc-dl-'))
  })
  const URL = 'https://github.com/official-stockfish/Stockfish/releases/download/sf_19/a.bin'
  const payload = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251))

  function streamOf(buf: Buffer, failAfter?: number): ReadableStream<Uint8Array> {
    let sent = 0
    return new ReadableStream({
      pull(c) {
        if (failAfter !== undefined && sent >= failAfter) {
          c.error(new Error('connection reset'))
          return
        }
        const end = Math.min(buf.length, sent + 1000)
        c.enqueue(new Uint8Array(buf.subarray(sent, end)))
        sent = end
        if (sent >= buf.length) c.close()
      }
    })
  }

  it('follows redirects to GitHub CDN hosts and writes the file', async () => {
    const calls: string[] = []
    const fetchFn = (async (u: string) => {
      calls.push(u)
      if (u === URL)
        return new Response(null, {
          status: 302,
          headers: { location: 'https://objects.githubusercontent.com/x/y' }
        })
      return new Response(streamOf(payload), {
        status: 200,
        headers: { 'content-length': String(payload.length) }
      })
    }) as unknown as typeof fetch
    const progress: number[] = []
    await downloadFile({
      url: URL,
      dest: join(dir, 'a.bin'),
      expectedSize: payload.length,
      fetchFn,
      onProgress: (r) => progress.push(r)
    })
    expect(readFileSync(join(dir, 'a.bin')).equals(payload)).toBe(true)
    expect(progress[progress.length - 1]).toBe(payload.length)
    expect(calls).toHaveLength(2)
    expect(existsSync(join(dir, 'a.bin.part'))).toBe(false)
  })

  it('refuses to follow a redirect to another host', async () => {
    const fetchFn = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example.com/a' }
      })) as unknown as typeof fetch
    await expect(
      downloadFile({
        url: URL,
        dest: join(dir, 'a.bin'),
        expectedSize: 5000,
        fetchFn,
        maxAttempts: 1
      })
    ).rejects.toThrow(/incomplete|Blocked/)
    expect(existsSync(join(dir, 'a.bin'))).toBe(false)
  })

  it('resumes with a Range request after the connection drops', async () => {
    const ranges: (string | undefined)[] = []
    let n = 0
    const fetchFn = (async (_u: string, init: RequestInit) => {
      const h = init.headers as Record<string, string>
      ranges.push(h['Range'])
      n++
      if (n === 1) return new Response(streamOf(payload, 2000), { status: 200 })
      const from = Number(/bytes=(\d+)-/.exec(h['Range'] ?? '')?.[1] ?? 0)
      return new Response(streamOf(payload.subarray(from)), { status: 206 })
    }) as unknown as typeof fetch
    await downloadFile({
      url: URL,
      dest: join(dir, 'a.bin'),
      expectedSize: payload.length,
      fetchFn,
      retryDelayMs: 1
    })
    expect(readFileSync(join(dir, 'a.bin')).equals(payload)).toBe(true)
    expect(ranges[0]).toBeUndefined()
    expect(ranges[1]).toMatch(/^bytes=\d+-$/)
  })

  it('reports an incomplete download clearly and keeps the part file for the next try', async () => {
    const fetchFn = (async () =>
      new Response(streamOf(payload, 1000), { status: 200 })) as unknown as typeof fetch
    await expect(
      downloadFile({
        url: URL,
        dest: join(dir, 'a.bin'),
        expectedSize: payload.length,
        fetchFn,
        maxAttempts: 2,
        retryDelayMs: 1
      })
    ).rejects.toThrow(/incomplete/)
    expect(existsSync(join(dir, 'a.bin.part'))).toBe(true)
  })

  it('rejects non-official URLs before any request', async () => {
    let called = false
    const fetchFn = (async () => {
      called = true
      return new Response('x')
    }) as unknown as typeof fetch
    await expect(
      downloadFile({ url: 'https://example.com/a.zip', dest: join(dir, 'a'), fetchFn })
    ).rejects.toThrow(/official/)
    expect(called).toBe(false)
  })

  it('sha256File matches the known digest of a small file', async () => {
    writeFileSync(join(dir, 'h.txt'), 'abc')
    expect(await sha256File(join(dir, 'h.txt'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    )
  })
})

describe('extractArchive / findEngineExe', () => {
  it('extracts a zip and finds the engine executable (largest stockfish*.exe, not .nnue/.txt)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-zip-'))
    const z = new AdmZip()
    z.addFile('stockfish/stockfish-windows-x86-64-universal.exe', Buffer.alloc(5000, 1))
    z.addFile('stockfish/README.md', Buffer.from('hi'))
    z.addFile('src/stockfish-notes.txt', Buffer.alloc(9000, 2))
    z.addFile('stockfish/net.nnue', Buffer.alloc(9999, 3))
    z.writeZip(join(dir, 'sf.zip'))
    await extractArchive(join(dir, 'sf.zip'), join(dir, 'out'))
    const exe = await findEngineExe(join(dir, 'out'), 'win32')
    expect(exe).toMatch(/stockfish-windows-x86-64-universal\.exe$/)
  })

  it('rejects archives that try to write outside the target folder (zip-slip)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-slip-'))
    const z = new AdmZip()
    z.addFile('xx/evil.txt', Buffer.from('pwned'))
    z.writeZip(join(dir, 'evil.zip'))
    // AdmZip cleans names when writing, so patch the raw bytes: 'xx/evil.txt' -> '../evil.txt' (same length)
    const raw = readFileSync(join(dir, 'evil.zip'))
    let patched = 0
    for (let k = 0; k + 11 <= raw.length; k++) {
      if (raw.toString('latin1', k, k + 11) === 'xx/evil.txt') {
        raw.write('../evil.txt', k, 'latin1')
        patched++
      }
    }
    expect(patched).toBe(2) // local header + central directory
    writeFileSync(join(dir, 'evil.zip'), raw)
    mkdirSync(join(dir, 'out'))
    await expect(extractArchive(join(dir, 'evil.zip'), join(dir, 'out'))).rejects.toThrow(
      /unsafe path/
    )
    expect(existsSync(join(dir, 'evil.txt'))).toBe(false)
  })

  it('returns null when there is no engine in the folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-none-'))
    writeFileSync(join(dir, 'readme.txt'), 'x')
    expect(await findEngineExe(dir, 'win32')).toBeNull()
  })
})

describe('option validation', () => {
  const o = (line: string): NonNullable<ReturnType<typeof parseOption>> => parseOption(line)!
  it('validates against the engine own option line', () => {
    expect(
      EngineManager.validateOption(o('option name Threads type spin default 1 min 1 max 8'), '4')
    ).toBe('4')
    expect(() =>
      EngineManager.validateOption(o('option name Threads type spin default 1 min 1 max 8'), '99')
    ).toThrow(/at most 8/)
    expect(() =>
      EngineManager.validateOption(o('option name Threads type spin default 1 min 1 max 8'), 'x')
    ).toThrow(/whole number/)
    expect(() =>
      EngineManager.validateOption(o('option name Ponder type check default false'), 'maybe')
    ).toThrow(/true or false/)
    expect(() =>
      EngineManager.validateOption(o('option name Mode type combo default A var A var B'), 'C')
    ).toThrow(/one of/)
    expect(
      EngineManager.validateOption(
        o('option name WeightsFile type string default <empty>'),
        'C:\\nets\\a b.pb.gz'
      )
    ).toBe('C:\\nets\\a b.pb.gz')
    expect(() =>
      EngineManager.validateOption(
        o('option name WeightsFile type string default <empty>'),
        'a\nquit'
      )
    ).toThrow(/line breaks/)
  })
})

describe('fetchReleases with a saved copy', () => {
  const api = [
    {
      tag_name: 'sf_19',
      name: 'Stockfish 19',
      published_at: '2026-09-05T00:00:00Z',
      prerelease: false,
      draft: false,
      assets: []
    }
  ]
  const http = (ok: boolean): { getJson: () => Promise<unknown> } => ({
    getJson: async () => {
      if (!ok) throw new Error('GitHub is limiting requests')
      return api
    }
  })

  it('saves the last good list and uses it when GitHub is unreachable or rate-limiting', async () => {
    const { fetchReleases } = await import('../../src/main/engines/stockfish-installer')
    const dir = mkdtempSync(join(tmpdir(), 'cc-rel-'))
    const file = join(dir, 'releases.json')
    const fresh = await fetchReleases(http(true) as never, file)
    expect(fresh.map((r) => r.tag)).toEqual(['sf_19'])
    expect(existsSync(file)).toBe(true)
    const fallback = await fetchReleases(http(false) as never, file)
    expect(fallback.map((r) => r.tag)).toEqual(['sf_19']) // served from the saved copy
  })

  it('still fails clearly when there is nothing saved', async () => {
    const { fetchReleases } = await import('../../src/main/engines/stockfish-installer')
    const dir = mkdtempSync(join(tmpdir(), 'cc-rel2-'))
    await expect(fetchReleases(http(false) as never, join(dir, 'releases.json'))).rejects.toThrow(
      /limiting/
    )
  })

  it('a 403 from the GitHub API is explained as a rate limit', async () => {
    const { PoliteHttp } = await import('../../src/main/importers/http')
    const h = new PoliteHttp({
      allowedHosts: ['api.github.com'],
      fetchFn: (async () => new Response('', { status: 403 })) as unknown as typeof fetch
    })
    await expect(h.get('https://api.github.com/x')).rejects.toThrow(
      /limiting requests from this network/
    )
  })
})
