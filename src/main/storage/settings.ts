import { join } from 'path'
import { OLD_DEFAULT_THRESHOLDS } from '../../shared/chess/winning'
import { readJson, writeJsonAtomic } from './json-store'
import {
  DEFAULT_SETTINGS,
  mergeSettings,
  type DeepPartial,
  type Settings
} from '../../shared/types'

/** The AI settings of 0.2.x: an explainer model plus a separate coach backend. */
interface OldSettings {
  coach?: { backend?: string; apiModel?: string }
  ai?: {
    models?: unknown
    provider?: string
    ollamaModel?: string
    geminiModel?: string
    geminiNoticeAccepted?: boolean
  }
}

/**
 * 0.3.0: one "Your AI" setting. A chosen explainer (Ollama, Gemini) is kept; otherwise the coach backend
 * 'api' or 'gemini' carries over. The old default 'claude-code' becomes none. Consent is
 * asked again: the old Gemini notice named less than is sent now. The old fields are dropped so that this runs once.
 */
function migrateAi(s: Settings, raw: OldSettings): void {
  const coach = s.coach as unknown as Record<string, unknown>
  const ai = s.ai as unknown as Record<string, unknown>
  const old = raw.ai?.models ? undefined : raw.ai
  const backend = raw.coach?.backend
  if (old) {
    if (old.geminiModel) s.ai.models.gemini = old.geminiModel
    if (old.ollamaModel) s.ai.models.ollama = old.ollamaModel
  }
  if (backend === 'api' && raw.coach?.apiModel) s.ai.models.anthropic ??= raw.coach.apiModel
  if (!raw.ai?.models && (s.ai.provider === 'none' || !old?.provider)) {
    if (backend === 'api') s.ai.provider = 'anthropic'
    else if (backend === 'gemini') s.ai.provider = 'gemini'
  }
  delete coach['backend']
  delete coach['apiModel']
  delete ai['ollamaModel']
  delete ai['geminiModel']
  delete ai['geminiNoticeAccepted']
}

export class SettingsStore {
  private cache: Settings | null = null
  constructor(private readonly root: string) {}

  private get file(): string {
    return join(this.root, 'settings.json')
  }

  async get(): Promise<Settings> {
    if (!this.cache) {
      const raw = await readJson<DeepPartial<Settings>>(this.file, {})
      this.cache = mergeSettings(DEFAULT_SETTINGS, raw)
      // 0.3.0 reviews by node budget. A file without `nodes` is from before: its old default (depth 16)
      // moves to the new one, any other choice is kept.
      const rr = raw.review
      if (rr && rr.nodes === undefined) {
        const mode = rr.mode ?? 'depth'
        this.cache.review.mode = mode === 'depth' && (rr.depth ?? 16) === 16 ? 'nodes' : mode
      }
      // before 0.3.0 the rating was always a number: the old default means "nobody chose it"
      const profile = raw.profile
      if (profile?.rating !== undefined && profile.ratingMode === undefined)
        this.cache.profile.ratingMode = profile.rating === 1200 ? 'auto' : 'manual'
      // 0.2.0 stored 'circles' for the quality marks; arrows are back, so that now means "both"
      if ((this.cache.analysis.lineStyle as string) === 'circles')
        this.cache.analysis.lineStyle = 'both'
      // 0.2.2 raised the blunder limit; a saved copy of the old defaults is not a choice the user made
      const t = this.cache.thresholds
      const o = OLD_DEFAULT_THRESHOLDS
      if (t.inaccuracy === o.inaccuracy && t.mistake === o.mistake && t.blunder === o.blunder)
        this.cache.thresholds = { ...DEFAULT_SETTINGS.thresholds }
      migrateAi(this.cache, raw as unknown as OldSettings)
    }
    return this.cache
  }

  async set(patch: DeepPartial<Settings>): Promise<Settings> {
    const cur = await this.get()
    this.cache = mergeSettings(cur, patch)
    await writeJsonAtomic(this.file, this.cache)
    return this.cache
  }
}
