// API keys are stored encrypted with Electron safeStorage (OS keychain / DPAPI), one per provider, each
// bound to the origin it was saved for. They never go to the renderer.
import { safeStorage } from 'electron'
import { join } from 'path'
import { promises as fs } from 'fs'
import { readJson, writeJsonAtomic } from './storage/json-store'
import type { AiKeyProvider } from '../shared/ai-providers'

interface Entry {
  enc: string
  origin: string
}

interface Stored {
  keys?: Partial<Record<AiKeyProvider, Entry>>
  /** 0.2.x: Anthropic and Gemini */
  apiKey?: string
  geminiKey?: string
}

export class SecretStore {
  constructor(private readonly userData: string) {}
  private get file(): string {
    return join(this.userData, 'secrets.json')
  }

  /** false when the OS offers no secure store (some Linux setups): then keys are refused, never stored in plain text. */
  get encryptionAvailable(): boolean {
    try {
      if (!safeStorage.isEncryptionAvailable()) return false
      const backend = (
        safeStorage as unknown as { getSelectedStorageBackend?: () => string }
      ).getSelectedStorageBackend?.()
      return backend !== 'basic_text'
    } catch {
      return false
    }
  }

  /** All entries, with the two 0.2.x fields read as keys for the official hosts. */
  private async read(): Promise<Partial<Record<AiKeyProvider, Entry>>> {
    const s = await readJson<Stored>(this.file, {})
    const keys = { ...(s.keys ?? {}) }
    if (s.apiKey) keys.anthropic ??= { enc: s.apiKey, origin: 'https://api.anthropic.com' }
    if (s.geminiKey)
      keys.gemini ??= { enc: s.geminiKey, origin: 'https://generativelanguage.googleapis.com' }
    return keys
  }

  /** Writes drop the old fields, so a removed key cannot come back. */
  private async write(keys: Partial<Record<AiKeyProvider, Entry>>): Promise<void> {
    await writeJsonAtomic(this.file, { keys } satisfies Stored)
    await fs.chmod(this.file, 0o600).catch(() => undefined)
  }

  async set(provider: AiKeyProvider, key: string, origin: string): Promise<void> {
    if (!this.encryptionAvailable)
      throw new Error(
        'Secure storage is not available on this system, so the key cannot be saved safely.'
      )
    const keys = await this.read()
    keys[provider] = { enc: safeStorage.encryptString(key).toString('base64'), origin }
    await this.write(keys)
  }

  /** Is a key stored (for this origin, when one is given)? */
  async has(provider: AiKeyProvider, origin?: string): Promise<boolean> {
    const e = (await this.read())[provider]
    return !!e && (origin === undefined || e.origin === origin)
  }

  /** For the main process only. null unless the key was saved for exactly this origin. */
  async get(provider: AiKeyProvider, origin: string): Promise<string | null> {
    const e = (await this.read())[provider]
    if (!e || e.origin !== origin || !this.encryptionAvailable) return null
    try {
      return safeStorage.decryptString(Buffer.from(e.enc, 'base64'))
    } catch {
      return null
    }
  }

  async clear(provider: AiKeyProvider): Promise<void> {
    const keys = await this.read()
    delete keys[provider]
    await this.write(keys)
  }
}
