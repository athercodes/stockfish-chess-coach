// The providers behind the one "Your AI" setting. Display data only (labels, links, what is sent):
// shared by main and renderer. Hosts and behaviour live in main/ai.
import type { AiProviderId, AiSettings } from './types'

export type AiKeyProvider = 'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'custom'

export const AI_PROVIDERS = [
  'none',
  'gemini',
  'openai',
  'anthropic',
  'openrouter',
  'custom',
  'ollama',
  'claude-code'
] as const

export const KEY_PROVIDERS: readonly AiKeyProvider[] = [
  'gemini',
  'openai',
  'anthropic',
  'openrouter',
  'custom'
]

export const isKeyProvider = (p: AiProviderId): p is AiKeyProvider =>
  (KEY_PROVIDERS as readonly string[]).includes(p)

/** Providers that need the user's consent before anything is sent. */
export const needsConsent = (p: AiProviderId): boolean => isKeyProvider(p)

/** Raise it whenever the consent text lists something new: everybody is then asked once more. */
export const CONSENT_VERSION = '2'

export interface AiProviderInfo {
  label: string
  /** short name used in messages */
  name: string
  steps: string[]
  keyPage?: string
  keyPageLabel?: string
  /** what the user agrees to */
  consent?: string
}

const SENT =
  'my questions, my rating and goals, the moves and comments of the game and the engine results'

export const PROVIDER_INFO: Record<AiProviderId, AiProviderInfo> = {
  none: { label: 'None (engine only)', name: 'No AI', steps: [] },
  gemini: {
    label: 'Google Gemini (recommended, free key)',
    name: 'Gemini',
    steps: [
      'Open Google AI Studio and sign in (you must be 18 or over).',
      'Press “Create API key”, then use the copy icon next to the key.',
      'Paste it below, tick the box and press “Save and test”.'
    ],
    keyPage: 'https://aistudio.google.com/apikey',
    keyPageLabel: 'Get a free key from Google AI Studio',
    consent: `I am 18 or over and understand that ${SENT} go to Google. On the free tier Google may use them to improve its products and people may read them.`
  },
  openai: {
    label: 'OpenAI (paid)',
    name: 'OpenAI',
    steps: [
      'Create an API key on the OpenAI platform. The account needs credit.',
      'Paste it below, tick the box and press “Save and test”.'
    ],
    keyPage: 'https://platform.openai.com/api-keys',
    keyPageLabel: 'Open the OpenAI key page',
    consent: `I understand that ${SENT} go to OpenAI and are billed to my account.`
  },
  anthropic: {
    label: 'Anthropic API (paid)',
    name: 'Anthropic',
    steps: [
      'Create an API key in the Anthropic Console and set a spending limit there.',
      'Paste it below, tick the box and press “Save and test”.'
    ],
    keyPage: 'https://console.anthropic.com/settings/keys',
    keyPageLabel: 'Open the Anthropic key page',
    consent: `I understand that ${SENT} go to Anthropic and are billed per use to my API account.`
  },
  openrouter: {
    label: 'OpenRouter (free and paid models)',
    name: 'OpenRouter',
    steps: [
      'Create a key on OpenRouter.',
      'Paste it below, tick the box and press “Save and test”. Free models are marked in the list.'
    ],
    keyPage: 'https://openrouter.ai/settings/keys',
    keyPageLabel: 'Open the OpenRouter key page',
    consent: `I understand that ${SENT} go to OpenRouter and the company that runs the chosen model.`
  },
  custom: {
    label: 'Another OpenAI-compatible address',
    name: 'The server',
    steps: [
      'Enter the base address, usually ending in /v1. It must use https unless it is on this computer.',
      'Add a key if the server needs one, tick the box and press “Save and test”.'
    ],
    consent: `I understand that ${SENT} go to the address above.`
  },
  ollama: {
    label: 'Ollama on this computer (private, free)',
    name: 'Ollama',
    steps: [
      'Install Ollama, download a model and keep Ollama running.',
      'Press “Save and test”. Nothing leaves this computer. Small models can be slow.'
    ],
    keyPage: 'https://ollama.com/download',
    keyPageLabel: 'Open the Ollama download page'
  },
  'claude-code': {
    label: 'Claude Code (advanced, for Claude subscribers)',
    name: 'Claude Code',
    steps: [
      'Claude Code must be installed and signed in on this computer.',
      '“Save and test” checks that it starts. No question is sent to Claude by the test.'
    ]
  }
}

/** Free or local providers: games are described without asking. The others only after an explicit opt-in. */
export const autoByDefault = (p: AiProviderId): boolean => p === 'gemini' || p === 'ollama'

/** May a game be described by itself right now? Half-finished setups are left alone. */
export function autoDescribeAllowed(ai: AiSettings): boolean {
  const p = ai.provider
  if (p === 'none') return false
  if (!(ai.autoDescribe[p] ?? autoByDefault(p))) return false
  if (needsConsent(p) && ai.consent[p] !== CONSENT_VERSION) return false
  return p === 'claude-code' || !!ai.models[p]
}
