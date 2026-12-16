import { useState } from 'react'
import { Sparkles, Settings, Download, Copy, Check } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented, inputCls } from '../components/ui'
import { ToolLayout, useToolRun } from '../components/ToolShell'
import { extractPdfText } from '../lib/textExtract'
import {
  AI_MODES,
  PROVIDER_DEFAULTS,
  defaultSettings,
  loadSettings,
  runAi,
  saveSettings,
  type AiMode,
  type AiProvider,
  type AiSettings,
} from '../lib/ai'

export default function AiSummaryTool() {
  const [file, setFile] = useState<File | null>(null)
  const [mode, setMode] = useState<AiMode>('summary')
  const [settings, setSettings] = useState<AiSettings>(() => loadSettings())
  const [showSettings, setShowSettings] = useState(false)
  const [extra, setExtra] = useState('')
  const [output, setOutput] = useState('')
  const [note, setNote] = useState('')
  const [copied, setCopied] = useState(false)
  const { running, progress, error, run } = useToolRun()

  const update = (patch: Partial<AiSettings>) => {
    const next = { ...settings, ...patch }
    setSettings(next)
    saveSettings(next)
  }

  const changeProvider = (provider: AiProvider) => {
    const defaults = PROVIDER_DEFAULTS[provider]
    update({ provider, baseUrl: defaults.baseUrl, model: defaults.models[0] ?? '' })
  }

  const doRun = () =>
    run(async (setProgress) => {
      if (!file) throw new Error('Choose a PDF first.')
      setProgress('Extracting text...')
      const text = await extractPdfText(file)
      if (!text.hasText) {
        throw new Error('This PDF has no text layer. Run OCR first, then summarise the searchable PDF.')
      }
      const fullText = text.pages
        .map((p) => p.lines.map((l) => l.text).join(' '))
        .join('\n\n')
      const result = await runAi({ text: fullText, mode, settings, extra }, setProgress)
      setOutput(result.text)
      setNote(
        result.truncated
          ? `Text was longer than 60,000 characters; the model saw the first part only (${result.model}).`
          : `Model: ${result.model}`,
      )
      return { filename: 'summary.txt', bytes: null, blob: new Blob([result.text], { type: 'text/plain' }) }
    })

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(output)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // clipboard can be blocked; the download button still works
    }
  }

  return (
    <ToolLayout
      title="AI Summarize PDF"
      description="Summarize, extract key points or make study notes using your own API key."
    >
      <div className="space-y-5">
        {!file ? (
          <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
        ) : (
          <FileChips files={[file]} onClear={() => setFile(null)} />
        )}

        <Field label="Task">
          <Segmented value={mode} onChange={setMode} options={AI_MODES.map((m) => ({ value: m.value, label: m.label }))} />
        </Field>
        <p className="-mt-3 text-sm text-ink-400">{AI_MODES.find((m) => m.value === mode)?.hint}</p>

        <Field label="Extra instruction (optional)">
          <input
            className={inputCls}
            placeholder="e.g. Focus on the financial numbers"
            value={extra}
            onChange={(e) => setExtra(e.target.value)}
          />
        </Field>

        <div className="flex items-center justify-between">
          <p className="text-sm text-ink-400">
            Using <span className="text-ink-300">{settings.provider}</span>
            {settings.model ? ` · ${settings.model}` : ''}
          </p>
          <Button variant="ghost" onClick={() => setShowSettings((s) => !s)}>
            <Settings className="h-4 w-4" /> AI settings
          </Button>
        </div>

        {showSettings && (
          <div className="space-y-3 rounded-2xl border border-ink-700 bg-ink-900 p-4">
            <Field label="Provider">
              <Segmented
                value={settings.provider}
                onChange={changeProvider}
                options={[
                  { value: 'openai', label: 'OpenAI' },
                  { value: 'openrouter', label: 'OpenRouter' },
                  { value: 'groq', label: 'Groq' },
                  { value: 'custom', label: 'Custom' },
                ]}
              />
            </Field>
            <Field label="API key (stored only in this browser)">
              <input
                type="password"
                className={inputCls}
                placeholder="sk-..."
                value={settings.apiKey}
                onChange={(e) => update({ apiKey: e.target.value })}
              />
            </Field>
            <Field label="Model">
              <input
                className={inputCls}
                list="pipdf-models"
                value={settings.model}
                onChange={(e) => update({ model: e.target.value })}
              />
            </Field>
            <datalist id="pipdf-models">
              {PROVIDER_DEFAULTS[settings.provider].models.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            <Field label="API base URL">
              <input
                className={inputCls}
                placeholder="https://api.openai.com/v1"
                value={settings.baseUrl}
                onChange={(e) => update({ baseUrl: e.target.value })}
              />
            </Field>
            <p className="text-xs text-ink-400">
              Your key is saved in this browser's localStorage and sent only to the provider above, straight
              from this tab. No PiPDF server sees it. Use a key with a spending limit.
            </p>
            <button
              className="text-xs text-ink-400 hover:text-white"
              onClick={() => {
                const fresh = defaultSettings(settings.provider)
                setSettings(fresh)
                saveSettings(fresh)
              }}
            >
              Clear stored key
            </button>
          </div>
        )}

        {progress && <p className="animate-pulse-soft text-sm text-accent">{progress}</p>}
        {error && <ErrorNote message={error} />}

        <Button onClick={doRun} loading={running} disabled={!file}>
          <Sparkles className="h-4 w-4" /> Run {AI_MODES.find((m) => m.value === mode)?.label}
        </Button>

        {output && (
          <div className="space-y-3">
            <div className="rounded-2xl border border-ink-700 bg-ink-900 p-4">
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-100">{output}</p>
            </div>
            <p className="text-xs text-ink-400">{note}</p>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={copy}>
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copied ? 'Copied' : 'Copy'}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  const blob = new Blob([output], { type: 'text/plain;charset=utf-8' })
                  const url = URL.createObjectURL(blob)
                  const a = document.createElement('a')
                  a.href = url
                  a.download = 'summary.txt'
                  a.click()
                  setTimeout(() => URL.revokeObjectURL(url), 4000)
                }}
              >
                <Download className="h-4 w-4" /> Download .txt
              </Button>
            </div>
          </div>
        )}
      </div>
    </ToolLayout>
  )
}
