import { useState } from 'react'
import { Unlock } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { decryptPdf } from '../lib/qpdf'
import { readBytes, loadPdfJs } from '../lib/pdf'

export default function UnlockTool() {
  const [file, setFile] = useState<File | null>(null)
  const [password, setPassword] = useState('')
  const { running, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      const bytes = new Uint8Array(await readBytes(file))
      const out = await decryptPdf(bytes, password)
      try {
        await loadPdfJs(out)
      } catch (e) {
        throw new Error(`Wrong password, or the file is damaged: ${(e as Error).message}`)
      }
      return { filename: 'unlocked.pdf', bytes: out, note: 'Password removed.' }
    })

  return (
    <ToolLayout title="Unlock PDF" description="Remove a password you already know.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              <Field label="Current password">
                <input
                  type="password"
                  className={inputCls}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                <Unlock className="h-4 w-4" /> Remove password
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
