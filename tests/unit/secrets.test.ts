import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'dpapi',
    encryptString: (s: string) => Buffer.from(`enc:${[...s].reverse().join('')}`),
    decryptString: (b: Buffer) => [...b.toString().replace(/^enc:/, '')].reverse().join('')
  }
}))

import { SecretStore } from '../../src/main/secrets'

const ANT = 'https://api.anthropic.com'
const GEM = 'https://generativelanguage.googleapis.com'
const ant = 'sk-ant-' + 'a1'.repeat(15)
const gem = 'AIza' + 'b2'.repeat(17)
const dir = (): string => mkdtempSync(join(tmpdir(), 'cc-secrets-'))

describe('SecretStore: one key per provider, bound to its origin', () => {
  it('saving or clearing one key never touches another, and nothing is stored in plain text', async () => {
    const d = dir()
    const s = new SecretStore(d)
    await s.set('gemini', gem, GEM)
    await s.set('anthropic', ant, ANT)
    expect(await s.get('gemini', GEM)).toBe(gem)
    expect(await s.get('anthropic', ANT)).toBe(ant)
    await s.clear('anthropic')
    expect(await s.has('anthropic')).toBe(false)
    expect(await s.get('gemini', GEM)).toBe(gem)
    await s.set('anthropic', ant, ANT)
    await s.clear('gemini')
    expect(await s.has('gemini')).toBe(false)
    expect(await s.get('anthropic', ANT)).toBe(ant)
    const raw = readFileSync(join(d, 'secrets.json'), 'utf8')
    expect(raw).not.toContain(gem)
    expect(raw).not.toContain(ant)
  })

  it('never gives a key to another origin', async () => {
    const s = new SecretStore(dir())
    await s.set('custom', 'my-key', 'https://one.example')
    expect(await s.get('custom', 'https://two.example')).toBeNull()
    expect(await s.get('custom', 'http://one.example')).toBeNull()
    expect(await s.get('custom', 'https://one.example:8443')).toBeNull()
    expect(await s.has('custom', 'https://two.example')).toBe(false)
    expect(await s.get('custom', 'https://one.example')).toBe('my-key')
  })

  it('reads the 0.2.x entries as Anthropic and Gemini keys for the official hosts only', async () => {
    const d = dir()
    const enc = (k: string): string =>
      Buffer.from(`enc:${[...k].reverse().join('')}`).toString('base64')
    writeFileSync(
      join(d, 'secrets.json'),
      JSON.stringify({ apiKey: enc(ant), geminiKey: enc(gem) })
    )
    const s = new SecretStore(d)
    expect(await s.get('anthropic', ANT)).toBe(ant)
    expect(await s.get('gemini', GEM)).toBe(gem)
    // a test server or any other host never receives a migrated key
    expect(await s.get('gemini', 'http://127.0.0.1:9999')).toBeNull()
    // removing a migrated key really removes it
    await s.clear('gemini')
    expect(await s.has('gemini')).toBe(false)
    expect(await new SecretStore(d).has('gemini')).toBe(false)
    expect(await s.get('anthropic', ANT)).toBe(ant)
    const raw = JSON.parse(readFileSync(join(d, 'secrets.json'), 'utf8'))
    expect(raw.apiKey).toBeUndefined()
    expect(raw.geminiKey).toBeUndefined()
  })
})
