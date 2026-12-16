export type AiProvider = 'openai' | 'openrouter' | 'groq' | 'custom'

export type AiSettings = {
  provider: AiProvider
  apiKey: string
  model: string
  baseUrl: string
}

const STORAGE_KEY = 'pipdf.ai'

export const PROVIDER_DEFAULTS: Record<AiProvider, { baseUrl: string; models: string[] }> = {
  openai: { baseUrl: 'https://api.openai.com/v1', models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'] },
  openrouter: {
    baseUrl: 'https://openrouter.ai/api/v1',
    models: ['openai/gpt-4o-mini', 'anthropic/claude-3.5-sonnet', 'google/gemini-2.0-flash-001'],
  },
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768'],
  },
  custom: { baseUrl: '', models: [] },
}

export function defaultSettings(provider: AiProvider = 'openai'): AiSettings {
  return { provider, apiKey: '', model: PROVIDER_DEFAULTS[provider].models[0] ?? '', baseUrl: PROVIDER_DEFAULTS[provider].baseUrl }
}

/** Key lives in localStorage on this device only; it is never sent to PiPDF servers. */
export function loadSettings(): AiSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return defaultSettings()
    const parsed = JSON.parse(raw) as Partial<AiSettings>
    const provider = (parsed.provider as AiProvider) ?? 'openai'
    return { ...defaultSettings(provider), ...parsed, provider }
  } catch {
    return defaultSettings()
  }
}

export function saveSettings(settings: AiSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // Storage can be blocked (private mode); the key simply won't persist.
  }
}

export function clearSettings(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Ignore
  }
}

const SYSTEM_PROMPTS: Record<string, string> = {
  summary: 'You summarise documents precisely. Use short paragraphs and bullet points. Never invent facts that are not in the text. If the text is too short, say so.',
  cornell: 'You write Cornell notes. Output: a short "Cue questions" column as bullets, then "Notes" as concise bullets, then a "Summary" paragraph of 3-5 sentences. Never invent facts not in the text.',
  keypoints: 'You extract key points. Reply with a numbered list of the 5-10 most important points, each one sentence. No preamble.',
  questions: 'You write study questions. Create 5-10 exam-style questions with short answers, based only on the text. Format: Q: ... A: ...',
  actions: 'You extract action items. Reply with a bullet list of concrete tasks, owners or deadlines mentioned in the text. If none, say "No action items found."',
}

export type AiMode = keyof typeof SYSTEM_PROMPTS

export const AI_MODES: { value: AiMode; label: string; hint: string }[] = [
  { value: 'summary', label: 'Summarize', hint: 'Short summary of the document' },
  { value: 'keypoints', label: 'Key points', hint: 'Numbered list of the main points' },
  { value: 'questions', label: 'Study questions', hint: 'Q&A pairs for revision' },
  { value: 'cornell', label: 'Cornell notes', hint: 'Cue questions, notes, summary' },
  { value: 'actions', label: 'Action items', hint: 'Tasks and deadlines mentioned' },
]

export type AiResult = { text: string; model: string; truncated: boolean }

/**
 * Call an OpenAI-compatible chat-completions endpoint straight from the browser.
 * Nothing passes through a PiPDF server: the request goes from this tab to the
 * provider you configured.
 */
export async function runAi(
  input: { text: string; mode: AiMode; settings: AiSettings; extra?: string },
  onProgress?: (message: string) => void,
): Promise<AiResult> {
  const { settings, mode } = input
  if (!settings.apiKey.trim()) throw new Error('Add your API key first (click "AI settings").')
  const baseUrl = (settings.baseUrl || PROVIDER_DEFAULTS[settings.provider].baseUrl).replace(/\/+$/, '')
  if (!baseUrl) throw new Error('Set the API base URL for your custom provider.')
  if (!settings.model.trim()) throw new Error('Choose a model.')

  // Keep the request within typical context limits: about 4 characters per token.
  const MAX_CHARS = 60_000
  const truncated = input.text.length > MAX_CHARS
  const text = truncated ? input.text.slice(0, MAX_CHARS) : input.text

  onProgress?.('Sending text to the model...')
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.apiKey.trim()}`,
    },
    body: JSON.stringify({
      model: settings.model.trim(),
      temperature: 0.2,
      messages: [
        { role: 'system', content: SYSTEM_PROMPTS[mode] + (input.extra ? `\n\nExtra instruction: ${input.extra}` : '') },
        { role: 'user', content: text },
      ],
    }),
  })

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    let message = detail.slice(0, 300)
    try {
      const json = JSON.parse(detail)
      message = json.error?.message ?? json.message ?? message
    } catch {
      // keep the raw snippet
    }
    throw new Error(`Provider returned ${response.status}: ${message || response.statusText}`)
  }

  const json = await response.json()
  const content: string | undefined = json.choices?.[0]?.message?.content
  if (!content) throw new Error('The provider returned an empty response.')
  return { text: content.trim(), model: settings.model, truncated }
}
